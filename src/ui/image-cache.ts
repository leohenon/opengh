import type { CliRenderer } from "@opentui/core"

type Entry = { bytes: number; visible: () => boolean; evict: () => void }
// Per-renderer budgets. Only resident previews and compressed originals live
// here; decoding uses at most one additional, preflight-limited source raster
// synchronously. Outstanding HTTP bodies are bounded separately (3 x 8 MiB).
export class ImageCache {
  private entries = new Map<object, Entry>()
  private originals = new Map<string, Uint8Array>()
  private rasterBytes = 0
  private sourceBytes = 0
  active = 0
  constructor(
    private rasterLimit = 48 * 1024 * 1024,
    private sourceLimit = 16 * 1024 * 1024,
  ) {}

  touch(key: object) {
    const entry = this.entries.get(key)
    if (entry && this.entries.size > 1) {
      this.entries.delete(key)
      this.entries.set(key, entry)
    }
  }
  canFit(bytes: number) {
    let available = this.rasterLimit - this.rasterBytes
    if (available >= bytes) return true
    for (const entry of this.entries.values()) {
      if (!entry.visible()) available += entry.bytes
      if (available >= bytes) return true
    }
    return false
  }
  reserve(key: object, entry: Entry) {
    if (!this.canFit(entry.bytes)) return false
    for (const [victim, old] of this.entries) {
      if (this.rasterBytes + entry.bytes <= this.rasterLimit) break
      if (old.visible()) continue
      this.release(victim)
      old.evict()
    }
    this.entries.set(key, entry)
    this.rasterBytes += entry.bytes
    return true
  }
  release(key: object) {
    const entry = this.entries.get(key)
    if (entry) {
      this.entries.delete(key)
      this.rasterBytes -= entry.bytes
    }
  }
  source(url: string) {
    const data = this.originals.get(url)
    if (data) {
      this.originals.delete(url)
      this.originals.set(url, data)
    }
    return data
  }
  remember(url: string, data: Uint8Array) {
    this.sourceBytes -= this.originals.get(url)?.byteLength ?? 0
    this.originals.delete(url)
    if (data.byteLength > this.sourceLimit) return
    this.sourceBytes += data.byteLength
    this.originals.set(url, data)
    for (const [key, old] of this.originals) {
      if (this.sourceBytes <= this.sourceLimit) break
      this.sourceBytes -= old.byteLength
      this.originals.delete(key)
    }
  }
}
const caches = new WeakMap<CliRenderer, ImageCache>()
export function rendererImageCache(renderer: CliRenderer) {
  let cache = caches.get(renderer)
  if (!cache) caches.set(renderer, (cache = new ImageCache()))
  return cache
}
