import { MAX_SVG_BYTES } from "./svg-preview"

const IMAGE_HOSTS = new Set([
  "raw.githubusercontent.com",
  "user-images.githubusercontent.com",
  "private-user-images.githubusercontent.com",
  "repository-images.githubusercontent.com",
  "objects.githubusercontent.com",
  "github-production-user-asset-6210df.s3.amazonaws.com",
  "camo.githubusercontent.com",
])
const MAX_BYTES = 8 * 1024 * 1024

export function isGitHubAttachmentPath(path: string): boolean {
  return /^\/(?:user-attachments\/assets\/[^/?#]+|[^/?#]+\/[^/?#]+\/assets\/\d+\/[a-f\d-]+)\/?$/i.test(path)
}

// Raw Markdown can name arbitrary hosts or local resources. Automatically load
// only GitHub content; third-party images are eligible via GitHub's Camo URLs.
export function markdownImageURL(source: string): URL | undefined {
  if (!URL.canParse(source)) return
  const url = new URL(source)
  if (url.protocol !== "https:" || url.username || url.password || url.port) return
  url.hash = ""
  if (IMAGE_HOSTS.has(url.hostname)) return url
  if (url.hostname !== "github.com") return
  if (isGitHubAttachmentPath(url.pathname)) return url
  // Workflow status badges are served by GitHub itself, not through Camo.
  if (/^\/[^/]+\/[^/]+\/(?:actions\/)?workflows\/[^/]+\/badge\.svg$/.test(url.pathname)) return url
  const raw = /^\/([^/]+\/[^/]+)\/(?:blob|raw)\/(.+)$/.exec(url.pathname)
  if (raw) return new URL(`https://raw.githubusercontent.com/${raw[1]}/${raw[2]}`)
}

export class ImageRequestError extends Error {
  constructor(readonly status?: number) {
    super(status ? `Image request failed (HTTP ${status})` : "Image download interrupted")
  }
  get retryable() {
    return this.status === undefined || [408, 500, 502, 503, 504].includes(this.status)
  }
}

function downloadInterrupted(): never {
  throw new ImageRequestError()
}

export async function fetchMarkdownImage(url: URL, signal: AbortSignal): Promise<Uint8Array> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  for (let redirects = 0; redirects <= 3; redirects++) {
    const response = await fetch(url, { signal: requestSignal, redirect: "manual", credentials: "omit" }).catch(downloadInterrupted)
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      const location = response.headers.get("location")
      const next = location && URL.canParse(location, url) ? markdownImageURL(new URL(location, url).href) : undefined
      if (!next) throw new Error("Unsupported image redirect")
      url = next
      continue
    }
    const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase()
    const limit = type === "image/svg+xml" || /\.svg$/i.test(url.pathname) ? MAX_SVG_BYTES : MAX_BYTES
    if (!response.ok) {
      await response.body?.cancel()
      throw new ImageRequestError(response.status)
    }
    if (
      !response.body ||
      (type && !["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "application/octet-stream"].includes(type)) ||
      Number(response.headers.get("content-length")) > limit
    ) {
      await response.body?.cancel()
      throw new Error("Unsupported image response")
    }
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      while (true) {
        const { done, value } = await reader.read().catch(downloadInterrupted)
        if (done) break
        length += value.byteLength
        if (length > limit) throw new Error("Image exceeds the viewing limit")
        chunks.push(value)
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    const bytes = new Uint8Array(length)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return bytes
  }
  throw new Error("Too many image redirects")
}
