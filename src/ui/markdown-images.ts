const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

// Image destinations may be relative to a repository document. Ignore query
// strings/fragments and decode names without allowing line breaks in captions.
export function imageFilename(source: string): string {
  try {
    const path = new URL(source, "https://github.com/").pathname
    const name = path.slice(path.lastIndexOf("/") + 1)
    let decoded = name
    try {
      decoded = decodeURIComponent(name)
    } catch {
      /* Keep malformed escapes readable. */
    }
    return decoded.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim()
  } catch {
    return ""
  }
}

export function fitImageFilename(name: string, width: number, measure: (text: string) => number = Bun.stringWidth): string {
  width = Math.max(0, Math.floor(width))
  if (!width) return ""
  if (measure(name) <= width) return name
  const available = width - 1 // Reserve one column for the ellipsis.
  const dot = name.lastIndexOf(".")
  const extensionWidth = dot > 0 ? measure(name.slice(dot)) : 0
  const suffixBudget = Math.min(available, Math.max(Math.ceil(available / 2), extensionWidth))
  const segments = [...graphemes.segment(name)].map(({ segment }) => ({ text: segment, width: measure(segment) }))
  let suffix = ""
  let suffixWidth = 0
  for (let index = segments.length - 1; index >= 0; index--) {
    const segment = segments[index]!
    if (suffixWidth + segment.width > suffixBudget) break
    suffix = segment.text + suffix
    suffixWidth += segment.width
  }
  let prefix = ""
  let prefixWidth = 0
  for (const segment of segments) {
    if (prefixWidth + segment.width > available - suffixWidth) break
    prefix += segment.text
    prefixWidth += segment.width
  }
  return `${prefix}…${suffix}`
}

// Leave room in the 8 MiB native output queue for base64 and tmux framing,
// even when a noisy RGBA image doesn't compress. Limit applies per preview.
const MAX_PREVIEW_PIXELS = 1_440_000

export function previewRasterSize(width: number, height: number, pixelBox?: { width: number; height: number }) {
  // Keep the previous detail level for block rendering and as a floor when
  // loading in a narrow pane. Headroom lets a preview resize without another upload.
  const baseline = Math.min(960 / width, 640 / height)
  const display = pixelBox ? Math.min((2 * pixelBox.width) / width, (2 * pixelBox.height) / height) : 0
  const scale = Math.min(1, Math.max(baseline, display), Math.sqrt(MAX_PREVIEW_PIXELS / (width * height)))
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) }
}
