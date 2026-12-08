import { initWasm, Resvg } from "@resvg/resvg-wasm"
import wasmPath from "@resvg/resvg-wasm/index_bg.wasm" with { type: "file" }
import fontPath from "./fonts/Abel-Regular.ttf" with { type: "file" }
import { MAX_SVG_BYTES, MAX_SVG_PIXELS } from "./svg-preview"

// The pinned module defines (rather than imports) one unbounded memory with
// 23 initial pages. Set its maximum to 1024 pages (64 MiB) before instantiation.
// Fail closed if an update changes this declaration.
function boundedModule(bytes: Uint8Array<ArrayBuffer>) {
  let at = 8
  while (at < bytes.length) {
    const start = at,
      section = bytes[at++]!
    let length = 0,
      shift = 0,
      byte: number
    do {
      byte = bytes[at++]!
      length += (byte & 127) * 2 ** shift
      shift += 7
    } while (byte & 128)
    if (section === 5) {
      if (length !== 3 || bytes[at] !== 1 || bytes[at + 1] !== 0 || bytes[at + 2] !== 23) break
      return new WebAssembly.Module(
        Buffer.concat([bytes.subarray(0, start), Buffer.from([5, 5, 1, 1, 23, 128, 8]), bytes.subarray(at + length)]),
      )
    }
    at += length
  }
  throw Error("Unexpected resvg memory declaration")
}

const unsupportedSvg = /<!\s*(?:DOCTYPE|ENTITY)|<\s*(?:[^<>\s/:]+:)?(?:script|foreignObject|image|feImage)\b|@import\b/i
// shortcut: allow the self-closing SVG logo markup Shields emits; use an XML parser if more image syntax is needed.
const inlineLogo =
  /<image(?:\s+(?:x|y|width|height)="[-\d.%]+")*\s+href="data:image\/svg\+xml;base64,([A-Za-z0-9+/]+={0,2})"(?:\s+(?:x|y|width|height)="[-\d.%]+")*\s*\/>/g

export async function runSvgWorker(scheme: string) {
  if (scheme !== "dark" && scheme !== "light") throw Error("Invalid SVG theme")
  const chunks: Uint8Array[] = []
  let count = 0
  for await (const chunk of Bun.stdin.stream()) {
    count += chunk.length
    if (count > MAX_SVG_BYTES) throw Error("SVG too large")
    chunks.push(chunk)
  }
  const utf8 = new TextDecoder("utf-8", { fatal: true })
  let svg = utf8.decode(Buffer.concat(chunks))
  // Allow one layer of inline SVG, without allowing external images or nested resources.
  const outer = svg.replace(inlineLogo, (_, encoded: string) => {
    const logo = utf8.decode(Buffer.from(encoded, "base64"))
    if (!/^\s*</.test(logo) || unsupportedSvg.test(logo)) throw Error("Unsupported SVG logo")
    return ""
  })
  if (unsupportedSvg.test(outer)) throw Error("Unsupported SVG content")
  // resvg supports static CSS but has no terminal color-scheme media context.
  // Handle simple grouped style rules like the ones in OpenTUI's two-tone logo.
  svg = svg.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, (style) =>
    style.replace(/@media\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/gi, (_, mode, rules) =>
      mode.toLowerCase() === scheme ? rules : "",
    ),
  )
  const asset = (path: string) => Bun.file(new URL(path, import.meta.url)).bytes()
  await initWasm(boundedModule(await asset(wasmPath)))
  const font = {
    fontBuffers: [await asset(fontPath)],
    defaultFontFamily: "Abel",
    sansSerifFamily: "Abel",
    serifFamily: "Abel",
    monospaceFamily: "Abel",
  }
  let tree = new Resvg(svg, { font })
  try {
    const { width, height } = tree
    if (!width || !height || width > 16384 || height > 16384 || width * height > 8 * 1024 * 1024) throw Error("SVG dimensions exceed limit")
    const zoom = Math.min(2, Math.sqrt(MAX_SVG_PIXELS / (width * height)), 4096 / Math.max(width, height))
    if (zoom !== 1) {
      const resized = new Resvg(svg, { font, fitTo: { mode: "zoom", value: zoom } })
      tree.free()
      tree = resized
    }
    if (tree.width * tree.height > MAX_SVG_PIXELS + 4096) throw Error("SVG raster exceeds limit")
    const result = tree.render()
    try {
      const header = Buffer.alloc(8)
      header.writeUInt32BE(width)
      header.writeUInt32BE(height, 4)
      await Bun.write(Bun.stdout, Buffer.concat([header, result.asPng()]))
    } finally {
      result.free()
    }
  } finally {
    tree.free()
  }
}
if (import.meta.main) await runSvgWorker(process.argv[2] ?? "")
