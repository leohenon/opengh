import { fileURLToPath } from "node:url"

export const MAX_SVG_BYTES = 512 * 1024
export const MAX_SVG_PIXELS = 1_440_000
export function looksLikeSvg(data: Uint8Array) {
  // The raster formats all have binary signatures. Only send XML-shaped input
  // to the isolated worker; resvg validates the document itself.
  return /^\s*</.test(new TextDecoder().decode(data.subarray(0, 256)))
}

declare const OPENGH_BUILD_TARGET: string
export async function rasterizeSvg(data: Uint8Array, scheme: "dark" | "light", signal: AbortSignal) {
  signal.throwIfAborted()
  if (!data.length || data.length > MAX_SVG_BYTES) throw Error("SVG exceeds the viewing limit")
  const compiled = typeof OPENGH_BUILD_TARGET !== "undefined"
  const args = compiled ? ["--internal-render-svg"] : ["--no-env-file", fileURLToPath(new URL("./svg-worker.ts", import.meta.url))]
  // A subprocess can be killed even while synchronous WASM is executing. No
  // inherited credentials, checkout-local Bun config, renderer or GitHub CLI.
  const proc = Bun.spawn([process.execPath, ...args, scheme], {
    cwd: "/",
    env: {},
    stdin: new Blob([new Uint8Array(data)]),
    stdout: "pipe",
    stderr: "ignore",
  })
  const abort = () => proc.kill("SIGKILL")
  const deadline = setTimeout(abort, 4000)
  signal.addEventListener("abort", abort, { once: true })
  try {
    const [buffer, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), proc.exited])
    signal.throwIfAborted()
    if (code !== 0 || buffer.byteLength < 32 || buffer.byteLength > MAX_SVG_PIXELS * 5 + 1024) throw Error("SVG could not be rendered")
    const meta = new DataView(buffer)
    return { width: meta.getUint32(0), height: meta.getUint32(4), png: new Uint8Array(buffer, 8) }
  } finally {
    clearTimeout(deadline)
    signal.removeEventListener("abort", abort)
  }
}
