import { execFile } from "node:child_process"
import { randomInt } from "node:crypto"
import { fstatSync, statSync } from "node:fs"
import { promisify } from "node:util"
import { deflateSync } from "node:zlib"
import { RGBA, TextRenderable, type CliRenderer, type NativeImage, type NativeSession } from "@opentui/core"

const exec = promisify(execFile)
type Output = Pick<NativeSession, "write" | "disposed">
type ClientProbe = (signal: AbortSignal) => Promise<string[] | null>
type Session = {
  output: Output
  probe?: ClientProbe
  clients?: Set<string> | null
  generation: number
  watchers: number
  stop?: () => void
}
const sessions = new WeakMap<CliRenderer, Session>()
export function registerTmuxImages(renderer: CliRenderer, output: Output, probe?: ClientProbe) {
  sessions.set(renderer, { output, probe, clients: probe ? undefined : new Set(["local"]), generation: 0, watchers: 0 })
}

export function hasTmuxImageSession(renderer: CliRenderer) {
  return !!sessions.get(renderer)?.clients?.size
}

// undefined while the initial read-only probe is pending. A generation change
// invalidates terminal-local uploads, not the cached original or the layout.
export function tmuxGeneration(renderer: CliRenderer) {
  const state = sessions.get(renderer)
  return state && !state.clients ? undefined : (state?.generation ?? 0)
}

export function watchTmuxImages(renderer: CliRenderer) {
  const state = sessions.get(renderer)
  if (!state?.probe) return () => {}
  if (++state.watchers === 1) {
    let pending: AbortController | undefined
    let timer: Timer | undefined
    const poll = async (replay = false) => {
      clearTimeout(timer)
      pending?.abort()
      const controller = (pending = new AbortController())
      try {
        const ids = await state.probe!(controller.signal)
        const next = ids && new Set(ids)
        if (controller.signal.aborted) return
        const old = state.clients
        state.clients = next
        if (next && (replay || !old || !!old.size !== !!next.size || [...next].some((id) => !old.has(id)))) {
          state.generation++
          renderer.requestRender()
          replay = false
        }
      } catch {
        if (!controller.signal.aborted && state.clients === undefined) {
          state.clients = new Set()
          renderer.requestRender()
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(replay), 2000).unref()
      }
    }
    // A pane can regain focus without changing client IDs or size.
    const focus = () => void poll(true)
    renderer.on("focus", focus)
    state.stop = () => {
      renderer.off("focus", focus)
      clearTimeout(timer)
      pending?.abort()
      state.clients = undefined
      state.stop = undefined
    }
    void poll()
  }
  return () => {
    if (--state.watchers === 0) state.stop?.()
  }
}

export function supportsTmuxImages(client: string, protocol = "auto") {
  const [passthrough, term, features] = client.trim().split(/\s+/)
  return (
    (passthrough === "on" || passthrough === "all") &&
    !!features?.split(",").includes("RGB") &&
    (protocol === "kitty" || (protocol === "auto" && /^(xterm-)?(ghostty|kitty)$/.test(term ?? "")))
  )
}

// TMUX and TMUX_PANE are inherited by anything started from a pane, including a
// terminal window that isn't in tmux. Only our own output device proves we are.
export function isTerminalDevice(path: string, fd = 1) {
  return statSync(path).rdev === fstatSync(fd).rdev
}

export function tmuxClientProbe(env = process.env): ClientProbe | undefined {
  const pane = env.TMUX_PANE
  if (!env.TMUX || !pane || !/^%\d+$/.test(pane) || /^(0|false)$/.test(env.OPENTUI_GRAPHICS ?? "")) return
  const protocol = env.OPENTUI_IMAGE_PROTOCOL || "auto"
  if (protocol !== "auto" && protocol !== "kitty") return
  return async (signal) => {
    // Both commands only read state. Query the target pane's passthrough option,
    // but identify *each* terminal currently viewing its window. Don't install hooks.
    const { stdout } = await exec(
      "tmux",
      [
        "display-message",
        "-p",
        "-t",
        pane,
        "#{allow-passthrough} #{window_id} #{pane_tty}",
        ";",
        "list-clients",
        "-F",
        "#{client_pid}:#{client_created}:#{client_tty} #{window_id} #{client_termname} #{client_termfeatures}",
      ],
      { signal, timeout: 800, maxBuffer: 65536 },
    )
    const [header, ...lines] = stdout.trimEnd().split("\n")
    const [passthrough, win, tty] = header!.split(" ")
    if (!tty || !isTerminalDevice(tty)) return []
    const visible = lines.map((line) => line.split(" ")).filter(([, id]) => id === win)
    // Passthrough is broadcast, so don't send Kitty commands to a mixed set of clients.
    if (!visible.length) return null
    if (visible.some(([, , term, features]) => !supportsTmuxImages(`${passthrough} ${term} ${features}`, protocol))) return []
    return visible.map(([id]) => id!)
  }
}

// Kitty's rowcolumn-diacritics.txt, in protocol order. Encode both coordinates
// on every cell: after clipping or a partial tmux redraw there may be no preceding cell.
const marks = [
  0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d, 0x033e, 0x033f, 0x0346, 0x034a, 0x034b, 0x034c, 0x0350, 0x0351, 0x0352, 0x0357, 0x035b,
  0x0363, 0x0364, 0x0365, 0x0366, 0x0367, 0x0368, 0x0369, 0x036a, 0x036b, 0x036c, 0x036d, 0x036e, 0x036f, 0x0483, 0x0484, 0x0485, 0x0486,
  0x0487, 0x0592, 0x0593, 0x0594, 0x0595, 0x0597, 0x0598, 0x0599, 0x059c, 0x059d, 0x059e, 0x059f, 0x05a0, 0x05a1, 0x05a8, 0x05a9, 0x05ab,
  0x05ac, 0x05af, 0x05c4, 0x0610, 0x0611, 0x0612, 0x0613, 0x0614, 0x0615, 0x0616, 0x0617, 0x0657, 0x0658, 0x0659, 0x065a, 0x065b, 0x065d,
  0x065e, 0x06d6, 0x06d7, 0x06d8, 0x06d9, 0x06da, 0x06db, 0x06dc, 0x06df, 0x06e0, 0x06e1, 0x06e2, 0x06e4, 0x06e7, 0x06e8, 0x06eb, 0x06ec,
  0x0730, 0x0732, 0x0733, 0x0735, 0x0736, 0x073a, 0x073d, 0x073f, 0x0740, 0x0741, 0x0743, 0x0745, 0x0747, 0x0749, 0x074a, 0x07eb, 0x07ec,
  0x07ed, 0x07ee, 0x07ef, 0x07f0, 0x07f1, 0x07f3, 0x0816, 0x0817, 0x0818, 0x0819, 0x081b, 0x081c, 0x081d, 0x081e, 0x081f, 0x0820, 0x0821,
  0x0822, 0x0823, 0x0825, 0x0826, 0x0827, 0x0829, 0x082a, 0x082b, 0x082c, 0x082d, 0x0951, 0x0953, 0x0954, 0x0f82, 0x0f83, 0x0f86, 0x0f87,
  0x135d, 0x135e, 0x135f, 0x17dd, 0x193a, 0x1a17, 0x1a75, 0x1a76, 0x1a77, 0x1a78, 0x1a79, 0x1a7a, 0x1a7b, 0x1a7c, 0x1b6b, 0x1b6d, 0x1b6e,
  0x1b6f, 0x1b70, 0x1b71, 0x1b72, 0x1b73, 0x1cd0, 0x1cd1, 0x1cd2, 0x1cda, 0x1cdb, 0x1ce0, 0x1dc0, 0x1dc1, 0x1dc3, 0x1dc4, 0x1dc5, 0x1dc6,
  0x1dc7, 0x1dc8, 0x1dc9, 0x1dcb, 0x1dcc, 0x1dd1, 0x1dd2, 0x1dd3, 0x1dd4, 0x1dd5, 0x1dd6, 0x1dd7, 0x1dd8, 0x1dd9, 0x1dda, 0x1ddb, 0x1ddc,
  0x1ddd, 0x1dde, 0x1ddf, 0x1de0, 0x1de1, 0x1de2, 0x1de3, 0x1de4, 0x1de5, 0x1de6, 0x1dfe, 0x20d0, 0x20d1, 0x20d4, 0x20d5, 0x20d6, 0x20d7,
  0x20db, 0x20dc, 0x20e1, 0x20e7, 0x20e9, 0x20f0, 0x2cef, 0x2cf0, 0x2cf1, 0x2de0, 0x2de1, 0x2de2, 0x2de3, 0x2de4, 0x2de5, 0x2de6, 0x2de7,
  0x2de8, 0x2de9, 0x2dea, 0x2deb, 0x2dec, 0x2ded, 0x2dee, 0x2def, 0x2df0, 0x2df1, 0x2df2, 0x2df3, 0x2df4, 0x2df5, 0x2df6, 0x2df7, 0x2df8,
  0x2df9, 0x2dfa, 0x2dfb, 0x2dfc, 0x2dfd, 0x2dfe, 0x2dff, 0xa66f, 0xa67c, 0xa67d, 0xa6f0, 0xa6f1, 0xa8e0, 0xa8e1, 0xa8e2, 0xa8e3, 0xa8e4,
  0xa8e5, 0xa8e6, 0xa8e7, 0xa8e8, 0xa8e9, 0xa8ea, 0xa8eb, 0xa8ec, 0xa8ed, 0xa8ee, 0xa8ef, 0xa8f0, 0xa8f1, 0xaab0, 0xaab2, 0xaab3, 0xaab7,
  0xaab8, 0xaabe, 0xaabf, 0xaac1, 0xfe20, 0xfe21, 0xfe22, 0xfe23, 0xfe24, 0xfe25, 0xfe26, 0x10a0f, 0x10a38, 0x1d185, 0x1d186, 0x1d187,
  0x1d188, 0x1d189, 0x1d1aa, 0x1d1ab, 0x1d1ac, 0x1d1ad, 0x1d242, 0x1d243, 0x1d244,
].map((cp) => String.fromCodePoint(cp))
export const TMUX_IMAGE_GRID_LIMIT = marks.length
const placeholder = "\u{10eeee}"
function cells(width: number, height: number) {
  return Array.from({ length: height }, (_, row) =>
    Array.from({ length: width }, (_, col) => placeholder + marks[row] + marks[col]).join(""),
  ).join("\n")
}

// Wrap each APC separately: tmux bounds individual DCS strings. Cursor movement
// must NOT be passed through: tmux positions the ordinary placeholder cells itself.
const command = (value: string) => `\x1bPtmux;\x1b\x1b_G${value}\x1b\x1b\\\x1b\\`

// ID color and both coordinate marks are ordinary, pane-relative tmux cells.
// Only the pixel upload and virtual placement commands bypass the multiplexer.
class TmuxPlacement extends TextRenderable {
  constructor(
    renderer: CliRenderer,
    private output: Output,
    private imageId: number,
    private upload: string,
  ) {
    super(renderer, {
      fg: RGBA.fromInts(imageId >> 16, (imageId >> 8) & 255, imageId & 255),
      width: 0,
      height: 0,
      flexShrink: 0,
      wrapMode: "none",
      selectable: false,
    })
  }

  private columns = 0
  private rows = 0
  fit(width: number, height: number) {
    const columns = Math.min(width, marks.length)
    const rows = Math.min(height, marks.length)
    if (columns === this.columns && rows === this.rows) return true
    // Reuse one placement id; resizing does not retransmit pixels.
    if (
      !this.output.write(
        Buffer.from((this.columns ? "" : this.upload) + command(`a=p,U=1,i=${this.imageId},p=1,c=${columns},r=${rows},q=2`)),
      )
    )
      return false
    this.columns = columns
    this.rows = rows
    this.width = columns
    this.height = rows
    this.content = cells(columns, rows)
    return true
  }

  // New terminal clients do not share the original client's image storage.
  // Reuse the existing ID/cells; do not refetch, decode or compress again.
  restore() {
    return this.output.write(Buffer.from(this.upload + command(`a=p,U=1,i=${this.imageId},p=1,c=${this.columns},r=${this.rows},q=2`)))
  }
  protected override destroySelf() {
    this.upload = ""
    try {
      if (this.columns && !this.output.disposed) this.output.write(Buffer.from(command(`a=d,d=I,i=${this.imageId},q=2`)))
    } catch {
      /* Terminal already closed. */
    }
    super.destroySelf()
  }
}

export function createTmuxPreview(renderer: CliRenderer, raster: NativeImage, width: number, height: number) {
  const session = sessions.get(renderer)?.output
  if (!session || !hasTmuxImageSession(renderer)) return
  const id = randomInt(1, 0x1000000) // 24-bit ID is carried by the cell's foreground color.
  const raw = raster.raw()
  const data = deflateSync(raw.data, { level: 1 }).toString("base64")
  let packet = ""
  for (let offset = 0; offset < data.length; offset += 4096) {
    const header = offset ? "" : `a=t,t=d,f=32,o=z,s=${raw.width},v=${raw.height},i=${id},`
    packet += command(`${header}q=2,m=${Number(offset + 4096 < data.length)};${data.slice(offset, offset + 4096)}`)
  }
  // The shared session orders uploads with TUI frames. If backpressured use
  // the ordinary block renderer rather than painting orphan placeholders.
  const placement = new TmuxPlacement(renderer, session, id, packet)
  try {
    if (placement.fit(width, height)) return placement
  } catch {
    /* Output unavailable; fall back to terminal cells. */
  }
  placement.destroy()
}
