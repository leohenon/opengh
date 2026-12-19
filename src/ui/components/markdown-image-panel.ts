import {
  BoxRenderable,
  ImageRenderable,
  NativeImage,
  resolveImageRenderProtocol,
  type BoxOptions,
  type CliRenderer,
  type Renderable,
} from "@opentui/core"
import { previewRasterSize, type ImageWidth } from "../markdown-images"
import { rendererImageCache } from "../image-cache"
import { looksLikeSvg, rasterizeSvg } from "../svg-preview"
import { imageHeader } from "../image-header"
import { createTmuxPreview, hasTmuxImageSession, TMUX_IMAGE_GRID_LIMIT, tmuxGeneration, watchTmuxImages } from "../tmux-images"
import { fetchMarkdownImage, ImageRequestError } from "../markdown-image-source"

const MAX_CONCURRENT = 3
const UPGRADE_DELAY = 180
const LOGO_SCALE = 1.4
const BADGE_SCALE = 0.8

function isOnScreen(node: Renderable, renderer: CliRenderer) {
  let left = Math.max(0, node.x)
  let top = Math.max(0, node.y)
  let right = Math.min(renderer.width, node.x + node.width)
  let bottom = Math.min(renderer.height, node.y + node.height)
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (!parent.visible) return false
    if (parent.overflow === "visible") continue
    // ScrollBox viewports are clipping ancestors, including nested viewports.
    left = Math.max(left, parent.x)
    top = Math.max(top, parent.y)
    right = Math.min(right, parent.x + parent.width)
    bottom = Math.min(bottom, parent.y + parent.height)
  }
  return left < right && top < bottom
}

type Size = { width: number; height: number }
type Preview = ImageRenderable | NonNullable<ReturnType<typeof createTmuxPreview>>

export class MarkdownImagePanel extends BoxRenderable {
  #request?: AbortController
  #stopWatching?: () => void
  #upgrade?: Timer
  #retry?: Timer
  #failures = 0
  #blocked = 0
  #original?: Size
  #slot?: BoxRenderable
  #display?: { node: Preview; key: object; raster: Size; generation: number }
  #cache
  #centered: boolean

  constructor(
    private renderer: CliRenderer,
    options: BoxOptions,
    private source: URL | ((signal: AbortSignal) => Promise<URL | undefined>),
    private onDisplay: (shown: boolean) => void,
    cache = rendererImageCache(renderer),
    private colorScheme: "dark" | "light" = "dark",
    private kind: "image" | "logo" | "badge" | "inline" = "image",
    private widthHint?: ImageWidth,
    private authorize?: (url: URL, signal: AbortSignal) => Promise<URL | undefined>,
  ) {
    super(renderer, options)
    this.#centered = options.alignItems === "center"
    this.#cache = cache
    this.on("resize", () => {
      this.#blocked = 0
      this.layout()
      this.cancelUpgrade()
    })
    this.renderBefore = () => this.consider()
  }

  private previewMode() {
    const r = this.renderer
    if (r.capabilities?.image_protocol === "blocks") return "blocks"
    if (hasTmuxImageSession(r)) return "tmux"
    // Kitty cursor placements cannot be positioned directly inside a tmux pane.
    if (r.capabilities?.multiplexer === "tmux" && r.capabilities.image_protocol === "kitty") return
    const mode = resolveImageRenderProtocol("auto", r.capabilities, !!r.resolution)
    // Blocks are an explicit protocol override, never the automatic fallback.
    return mode === "blocks" ? undefined : mode
  }

  private get inline() {
    return this.kind === "badge" || this.kind === "inline"
  }

  private geometry(source: Size) {
    const r = this.renderer
    const cellHeight = (r.resolution && r.resolution.height / Math.max(1, r.terminalHeight)) || 16
    const cellWidth = (r.resolution && r.resolution.width / Math.max(1, r.terminalWidth)) || 8
    const mode = this.previewMode()
    const gridLimit = mode === "tmux" ? TMUX_IMAGE_GRID_LIMIT : Infinity
    const available = this.inline ? (this.parent?.width ?? 0) : this.width
    const authoredWidth =
      this.widthHint?.unit === "%" ? (Math.max(1, available) * cellWidth * this.widthHint.value) / 100 : this.widthHint?.value
    const preferred = Math.min((authoredWidth ?? Infinity) / source.width, this.inline ? cellHeight / source.height : 1)
    const scale = Math.min(
      preferred * (this.kind === "logo" ? LOGO_SCALE : this.kind === "badge" ? BADGE_SCALE : 1),
      (Math.min(gridLimit, Math.max(1, available)) * cellWidth) / source.width,
      (gridLimit * cellHeight) / source.height,
    )
    const width = Math.max(1, Math.round((source.width * scale) / cellWidth))
    const height = Math.max(1, Math.round((source.height * scale) / cellHeight))
    const pixels = mode !== "blocks"
    const box = { width: width * cellWidth, height: height * cellHeight }
    return { width, height, box, pixels, target: previewRasterSize(source.width, source.height, pixels ? box : undefined) }
  }

  private layout() {
    if (!this.#original || !this.#slot) return
    const { width, height } = this.geometry(this.#original)
    this.#slot.height = height
    if (this.inline) this.#slot.width = width
    const node = this.#display?.node
    if (node instanceof ImageRenderable) {
      node.width = width
      node.height = height
    } else node?.fit(width, height)
  }

  private cancelUpgrade() {
    clearTimeout(this.#upgrade)
    this.#upgrade = undefined
  }

  private inViewport() {
    return !this.isDestroyed && isOnScreen(this, this.renderer)
  }

  private needsUpgrade() {
    const display = this.#display
    if (!display || !this.#original) return false
    const { box, target, pixels } = this.geometry(this.#original)
    return (
      pixels &&
      (box.width > display.raster.width + 1 || box.height > display.raster.height + 1) &&
      (target.width > display.raster.width || target.height > display.raster.height)
    )
  }

  private consider() {
    if (this.#failures > 2 || !this.inViewport()) return
    this.#stopWatching ??= watchTmuxImages(this.renderer)
    const generation = tmuxGeneration(this.renderer)
    if (generation === undefined) return
    if (!this.previewMode()) {
      this.#request?.abort()
      this.cancelUpgrade()
      if (this.#slot)
        queueMicrotask(() => {
          if (this.isDestroyed || this.previewMode()) return
          if (this.#display) this.evict(this.#display.key)
          this.#slot?.destroy()
          this.#slot = undefined
          this.onDisplay(false)
        })
      return
    }
    if (this.#request || this.#retry) return
    if (this.#display) this.#cache.touch(this.#display.key)
    if (this.#cache.active >= MAX_CONCURRENT || (this.#blocked && !this.#cache.canFit(this.#blocked))) return
    if (!this.#display || this.#display.generation !== generation) this.start(generation)
    else if (this.needsUpgrade() && !this.#upgrade) {
      this.#upgrade = setTimeout(() => {
        this.#upgrade = undefined
        if (!this.inViewport() || !this.needsUpgrade() || tmuxGeneration(this.renderer) !== generation || this.#request) return
        if (this.#cache.active < MAX_CONCURRENT) this.start(generation)
      }, UPGRADE_DELAY)
    }
  }

  private start(generation: number) {
    this.cancelUpgrade()
    const request = (this.#request = new AbortController())
    this.#cache.active++
    // Defer any tree mutation until outside the paint hook, even on a cache hit.
    void Promise.resolve()
      .then(() => this.load(generation, request.signal))
      .catch((error) => {
        if (request.signal.aborted) return
        if (!(error instanceof ImageRequestError && error.retryable) || ++this.#failures > 2) {
          this.#failures = 3
          this.#stopWatching?.()
          this.#stopWatching = undefined
        } else
          this.#retry = setTimeout(
            () => {
              this.#retry = undefined
              this.requestRender()
            },
            1000 * this.#failures ** 2,
          )
      })
      .finally(() => {
        this.#cache.active--
        this.#request = undefined
        if (!this.renderer.isDestroyed) this.renderer.requestRender()
      })
  }

  private async load(generation: number, signal: AbortSignal) {
    const mode = this.previewMode()
    if (!mode) return
    const current = () =>
      !signal.aborted && this.inViewport() && tmuxGeneration(this.renderer) === generation && this.previewMode() === mode
    if (!current()) return
    const display = this.#display
    if (display && display.generation !== generation && !(display.node instanceof ImageRenderable) && hasTmuxImageSession(this.renderer)) {
      if (display.node.restore()) display.generation = generation
      else
        this.#retry = setTimeout(() => {
          this.#retry = undefined
          this.requestRender()
        }, 250)
      return
    }
    const url = typeof this.source === "function" ? await this.source(signal) : this.source
    if (!url) throw Error("No GitHub image proxy for this source")
    if (!current()) return
    let data = this.#cache.source(url.href)
    if (!data) {
      try {
        data = await fetchMarkdownImage(url, signal)
        if (!signal.aborted) this.#cache.remember(url.href, data)
      } catch (error) {
        const signed =
          error instanceof ImageRequestError && error.status === 404 && !signal.aborted ? await this.authorize?.(url, signal) : undefined
        if (!signed) throw error
        // Keep private bytes out of the shared cache.
        data = await fetchMarkdownImage(signed, signal)
      }
    }
    if (!current() || (display && display.generation === generation && !this.needsUpgrade())) return
    const svg = looksLikeSvg(data) ? await rasterizeSvg(data, this.colorScheme, signal) : undefined
    if (!current()) return
    const encoded = svg?.png ?? data
    const header = imageHeader(encoded)
    let raster = NativeImage.decode(encoded, { owner: this.renderer.nativeScene.resourceContext })
    const key = {}
    let installed = false
    let node: Preview | undefined
    try {
      const original = { width: svg?.width ?? raster.width, height: svg?.height ?? raster.height }
      if (raster.width * raster.height !== header.width * header.height) throw Error("Image header dimensions disagree")
      const { width, height, box, pixels, target: fitted } = this.geometry(original)
      // An SVG is rasterized above its nominal size. Shrinking it back would leave the terminal to enlarge it.
      const target = svg ? previewRasterSize(raster.width, raster.height, pixels ? box : undefined) : fitted
      const padding = this.kind === "badge" ? Math.round(target.height * (1 / BADGE_SCALE - 1)) : 0
      const rgbaBytes = target.width * (target.height + padding) * 4
      // Include the retained tmux replay packet: worst-case deflate, base64,
      // and a DCS wrapper per 4 KiB. Most screenshots compress much smaller.
      const bytes = rgbaBytes + (hasTmuxImageSession(this.renderer) ? Math.ceil(rgbaBytes * 1.4) + 1024 : 0)
      // Keep the old lease until the replacement is actually displayable.
      if (!this.#cache.reserve(key, { bytes, visible: () => !!this.#request || this.inViewport(), evict: () => this.evict(key) })) {
        this.#blocked = bytes
        return
      }
      this.#blocked = 0
      if (target.width !== raster.width || target.height !== raster.height) {
        const scaled = raster.resize({ ...target, kernel: pixels ? "catmull-rom" : "area" })
        raster.dispose()
        raster = scaled
      }
      if (padding) {
        const top = Math.floor(padding / 2)
        const padded = raster.extend({ top, bottom: padding - top })
        raster.dispose()
        raster = padded
      }
      if (mode === "tmux") {
        node = createTmuxPreview(this.renderer, raster, width, height)
        if (!node) {
          // Queue pressure: keep the caption (or previous preview) and retry later.
          this.#retry = setTimeout(() => {
            this.#retry = undefined
            this.requestRender()
          }, 500)
          return
        }
      } else {
        node = new ImageRenderable(this.renderer, {
          source: raster,
          width,
          height,
          protocol: mode,
          alignSelf: this.#centered ? "center" : "flex-start",
          flexShrink: 0,
        })
        await node.loadPromise
        if (!current()) return
        if (!node.image) throw Error("Image could not be displayed")
      }
      this.#original = original
      if (!this.#slot) {
        this.#slot = new BoxRenderable(this.renderer, {
          width: this.inline ? width : "100%",
          height,
          alignItems: this.#centered ? "center" : "flex-start",
          flexShrink: 0,
        })
        this.add(this.#slot, 1)
      }
      if (this.#display) this.evict(this.#display.key)
      this.#slot.add(node)
      this.#display = { node, key, raster: target, generation }
      installed = true
      this.#failures = 0
      this.layout()
      this.onDisplay(true)
    } finally {
      raster.dispose()
      if (!installed) {
        node?.destroy()
        this.#cache.release(key)
      }
    }
  }

  private evict(key: object) {
    if (this.#display?.key !== key) return
    this.#display.node.destroy()
    this.#display = undefined
    this.#cache.release(key)
    // The slot stays in the document at its fitted height; scrolling back to
    // it restores from the compressed cache or refetches on a cache miss.
  }

  protected override destroySelf() {
    this.#request?.abort()
    this.cancelUpgrade()
    clearTimeout(this.#retry)
    this.#stopWatching?.()
    if (this.#display) this.#cache.release(this.#display.key)
    super.destroySelf()
  }
}
