import {
  BoxRenderable,
  ImageRenderable,
  NativeImage,
  resolveImageRenderProtocol,
  type BoxOptions,
  type CliRenderer,
  type Renderable,
} from "@opentui/core"
import { previewRasterSize } from "../markdown-images"
import { rendererImageCache } from "../image-cache"
import { imageHeader } from "../image-header"
import { createTmuxPreview, hasTmuxImageSession, tmuxGeneration, watchTmuxImages } from "../tmux-images"
import { fetchMarkdownImage } from "../markdown-image-source"

const MAX_CONCURRENT = 3
const UPGRADE_DELAY = 180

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
  #failed = false
  #blocked = 0
  #original?: Size
  #slot?: BoxRenderable
  #display?: { node: Preview; key: object; raster: Size; generation: number }
  #cache

  constructor(
    private renderer: CliRenderer,
    options: BoxOptions,
    private url: URL,
    private onDisplay: (shown: boolean) => void,
    cache = rendererImageCache(renderer),
  ) {
    super(renderer, options)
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

  private geometry(source: Size) {
    const r = this.renderer
    const cellHeight = (r.resolution && r.resolution.height / Math.max(1, r.terminalHeight)) || 16
    const cellWidth = (r.resolution && r.resolution.width / Math.max(1, r.terminalWidth)) || 8
    const aspect = ((source.width / source.height) * cellHeight) / cellWidth
    const rows = Math.min(Math.max(1, this.width - 2) / aspect, 24, Math.max(1, source.height / cellHeight))
    const width = Math.max(1, Math.round(rows * aspect)),
      height = Math.max(1, Math.round(rows))
    const pixels = this.previewMode() !== "blocks"
    const box = { width: width * cellWidth, height: height * cellHeight }
    return { width, height, box, pixels, target: previewRasterSize(source.width, source.height, pixels ? box : undefined) }
  }

  private layout() {
    if (!this.#original || !this.#slot) return
    const { width, height } = this.geometry(this.#original)
    this.#slot.height = height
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
    if (this.#failed || !this.inViewport()) return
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
      .catch(() => {
        if (!request.signal.aborted) {
          this.#failed = true
          this.#stopWatching?.()
          this.#stopWatching = undefined
        }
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
    const data = this.#cache.source(this.url.href) ?? (await fetchMarkdownImage(this.url, signal))
    if (signal.aborted) return
    const header = imageHeader(data)
    this.#cache.remember(this.url.href, data)
    if (!current() || (display && display.generation === generation && !this.needsUpgrade())) return
    // Preflight bounds the single temporary decode. Use decoded orientation for
    // layout (JPEG EXIF can swap the two header dimensions).
    let raster = NativeImage.decode(data, { owner: this.renderer.nativeScene.resourceContext })
    const key = {}
    let installed = false
    let node: Preview | undefined
    try {
      const original = { width: raster.width, height: raster.height }
      if (original.width * original.height !== header.width * header.height) throw Error("Image header dimensions disagree")
      const { width, height, pixels, target } = this.geometry(original)
      const rgbaBytes = target.width * target.height * 4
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
        node = new ImageRenderable(this.renderer, { source: raster, width, height, protocol: mode, alignSelf: "flex-start", flexShrink: 0 })
        await node.loadPromise
        if (!current()) return
        if (!node.image) throw Error("Image could not be displayed")
      }
      this.#original = original
      if (!this.#slot) {
        this.#slot = new BoxRenderable(this.renderer, { width: "100%", height, flexShrink: 0 })
        this.add(this.#slot, 1)
      }
      if (this.#display) this.evict(this.#display.key)
      this.#slot.add(node)
      this.#display = { node, key, raster: target, generation }
      installed = true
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
