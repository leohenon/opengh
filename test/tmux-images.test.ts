import { expect, test } from "bun:test"
import { inflateSync } from "node:zlib"
import { randomBytes } from "node:crypto"
import { NativeImage } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { closeSync, openSync } from "node:fs"
import { createTmuxPreview, isTerminalDevice, registerTmuxImages, supportsTmuxImages } from "../src/ui/tmux-images"

test("only use pane-relative Kitty graphics with passthrough and truecolor", () => {
  expect(supportsTmuxImages("on xterm-ghostty 256,RGB,title")).toBe(true)
  expect(supportsTmuxImages("all xterm-kitty RGB")).toBe(true)
  expect(supportsTmuxImages("off xterm-ghostty RGB", "kitty")).toBe(false)
  expect(supportsTmuxImages("on xterm-ghostty 256")).toBe(false)
  expect(supportsTmuxImages("on xterm-ghostty RGB", "blocks")).toBe(false)
  expect(supportsTmuxImages("on xterm-ghostty RGB", "sixel")).toBe(false)
  expect(supportsTmuxImages("on xterm-256color RGB")).toBe(false)
  expect(supportsTmuxImages("on xterm-256color RGB", "kitty")).toBe(true)
})

test("a tmux pane is only trusted when its terminal device is our own output", () => {
  // An inherited TMUX_PANE names some pane; it is ours only if that pane's tty is the device we write to.
  const fd = openSync("/dev/null", "w")
  try {
    expect(isTerminalDevice("/dev/null", fd)).toBe(true)
    expect(isTerminalDevice("/dev/zero", fd)).toBe(false)
  } finally {
    closeSync(fd)
  }
})

test("tmux uploads bounded packets once, draws real placeholder cells, resizes and frees the matching image", async () => {
  const view = await createTestRenderer({ width: 18, height: 8 })
  const output: string[] = []
  const pixels = randomBytes(64 * 64 * 4)
  const image = NativeImage.fromRgba(pixels, 64, 64)
  try {
    registerTmuxImages(view.renderer, {
      disposed: false,
      write(bytes) {
        output.push(Buffer.from(bytes).toString())
        return true
      },
    })
    const placement = createTmuxPreview(view.renderer, image, 12, 4)!
    view.renderer.root.add(placement)
    await view.renderOnce()
    const commands = [...output[0]!.matchAll(/\x1bPtmux;\x1b\x1b_G([^\x1b]+)\x1b\x1b\\\x1b\\/g)].map((match) => match[1]!)
    const parts = commands.slice(0, -1).map((command) => command.split(";")[1]!)
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.every((part) => part.length <= 4096)).toBe(true)
    expect(inflateSync(Buffer.from(parts.join(""), "base64")).equals(pixels)).toBe(true)
    const id = Number(/,i=(\d+),/.exec(commands[0]!)![1])
    expect(commands.at(-1)).toBe(`a=p,U=1,i=${id},p=1,c=12,r=4,q=2`)
    const row = view.captureSpans().lines[1]!.spans.find((span) => span.text.includes("\u{10eeee}"))!
    expect(row.fg.toInts().slice(0, 3)).toEqual([id >> 16, (id >> 8) & 255, id & 255])
    expect(row.text).toContain("\u{10eeee}\u030d\u0305\u{10eeee}\u030d\u030d")
    placement.fit(8, 3)
    placement.fit(8, 3)
    expect(output).toHaveLength(2)
    expect(output[1]).toContain(`a=p,U=1,i=${id},p=1,c=8,r=3,q=2`)
    placement.destroy()
    expect(output[2]).toContain(`a=d,d=I,i=${id},q=2`)
    registerTmuxImages(view.renderer, { disposed: false, write: () => false })
    expect(createTmuxPreview(view.renderer, image, 12, 4)).toBeUndefined()
  } finally {
    image.dispose()
    await view.dispose()
  }
})
