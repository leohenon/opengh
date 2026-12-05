import {
  BoxRenderable,
  ImageRenderable,
  NativeImage,
  imageInfo,
  resolveImageRenderProtocol,
  type BoxOptions,
  type CliRenderer,
  type Renderable,
} from "@opentui/core"
import { previewRasterSize } from "../markdown-images"
import { createTmuxPreview, hasTmuxImageSession } from "../tmux-images"
import { fetchMarkdownImage } from "../markdown-image-source"

const active = new WeakMap<CliRenderer, number>()
const MAX_CONCURRENT = 3
const MAX_PIXELS = 8 * 1024 * 1024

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

export class MarkdownImagePanel extends BoxRenderable {
  #request?: AbortController

  constructor(renderer: CliRenderer, options: BoxOptions, url: URL, onDisplay: () => void) {
    super(renderer, options)
    this.renderBefore = () => {
      const pending = active.get(renderer) ?? 0
      if (pending >= MAX_CONCURRENT || !isOnScreen(this, renderer)) return
      this.renderBefore = undefined
      const request = new AbortController()
      this.#request = request
      active.set(renderer, pending + 1)
      void this.loadPreview(renderer, url, request, onDisplay)
    }
  }

  private async loadPreview(renderer: CliRenderer, url: URL, request: AbortController, onDisplay: () => void) {
    try {
      const data = await fetchMarkdownImage(url, request.signal)
      if (request.signal.aborted || this.isDestroyed) return
      const owner = renderer.nativeScene.resourceContext
      const info = imageInfo(data, { owner })
      if (info.sourceWidth * info.sourceHeight > MAX_PIXELS) return
      let raster = NativeImage.decode(data, { owner })
      try {
        const aspect = raster.width / raster.height
        const size = () => {
          const resolution = renderer.resolution
          const cellHeight = resolution && renderer.terminalHeight > 0 ? resolution.height / renderer.terminalHeight || 16 : 16
          const cellWidth = resolution && renderer.terminalWidth > 0 ? resolution.width / renderer.terminalWidth || 8 : 8
          const cellAspect = (aspect * cellHeight) / cellWidth
          const rows = Math.min(Math.max(1, this.width - 2) / cellAspect, 24, Math.max(1, info.height / cellHeight))
          return { width: Math.max(1, Math.round(rows * cellAspect)), height: Math.max(1, Math.round(rows)), cellWidth, cellHeight }
        }
        const initial = size()
        const protocol =
          renderer.capabilities?.multiplexer === "tmux" && renderer.capabilities.image_protocol === "kitty" ? "blocks" : "auto"
        const pixels =
          hasTmuxImageSession(renderer) || resolveImageRenderProtocol(protocol, renderer.capabilities, !!renderer.resolution) !== "blocks"
        const target = previewRasterSize(
          raster.width,
          raster.height,
          pixels
            ? {
                width: initial.width * initial.cellWidth,
                height: initial.height * initial.cellHeight,
              }
            : undefined,
        )
        if (target.width !== raster.width || target.height !== raster.height) {
          const scaled = raster.resize({ ...target, kernel: pixels ? "catmull-rom" : "area" })
          raster.dispose()
          raster = scaled
        }
        const placement = createTmuxPreview(renderer, raster, initial.width, initial.height)
        if (placement) {
          this.on("resize", () => {
            const { width, height } = size()
            placement.fit(width, height)
          })
          this.add(placement, 1)
          onDisplay()
          return
        }
        const image = new ImageRenderable(renderer, {
          source: raster,
          onLoad: onDisplay,
          width: initial.width,
          height: initial.height,
          // Cursor-addressed Kitty placements are not pane-relative in tmux.
          protocol,
          flexShrink: 0,
          alignSelf: "flex-start",
        })
        this.on("resize", () => {
          const { width, height } = size()
          if (image.width !== width) image.width = width
          if (image.height !== height) image.height = height
        })
        this.add(image, 1) // Below the label, above the clickable caption.
      } finally {
        // ImageRenderable retains its own reference synchronously.
        raster.dispose()
      }
    } catch {
      // Unavailable, blocked, unsupported, or oversized: keep the text link.
    } finally {
      this.#request = undefined
      active.set(renderer, (active.get(renderer) ?? 1) - 1)
      // Give any visible previews waiting for a download slot another frame.
      if (!renderer.isDestroyed) renderer.requestRender()
    }
  }

  protected override destroySelf() {
    this.#request?.abort()
    super.destroySelf()
  }
}
