import { expect, test } from "bun:test"

// Use OpenTUI's real terminal input path; the test renderer doesn't run palette queries.
test("detects terminal defaults without OSC 4 and refreshes them within the same color mode", async () => {
  const snapshots: Array<{ foreground: string; background: string; mode: string }> = []
  let foreground = "#ecd4b7"
  let background = "#232f46"
  let pending = ""
  let output = ""
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
        import { CliRenderEvents, createCliRenderer } from "@opentui/core"
        const renderer = await createCliRenderer({ useMouse: false })
        let updates = 0
        renderer.on(CliRenderEvents.PALETTE, (palette) => {
          process.send({ foreground: palette.defaultForeground, background: palette.defaultBackground, mode: renderer.themeMode })
          if (++updates === 2) renderer.destroy()
        })
        await renderer.getPalette({ size: 16 })
        const deadline = setTimeout(() => renderer.destroy(), 2500)
        await renderer.closed
        clearTimeout(deadline)
        process.disconnect()
      `,
    ],
    {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TERM: "xterm-256color", COLORTERM: "truecolor" },
      terminal: {
        cols: 80,
        rows: 24,
        data(terminal, bytes) {
          const chunk = Buffer.from(bytes).toString()
          output = (output + chunk).slice(-2000)
          pending += chunk
          const query = /\x1b\](10|11);\?(?:\x07|\x1b\\)/g
          let end = 0
          for (const match of pending.matchAll(query)) {
            terminal.write(`\x1b]${match[1]};${match[1] === "10" ? foreground : background}\x1b\\`)
            end = match.index! + match[0].length
          }
          pending = pending.slice(end).slice(-8)
        },
      },
      ipc(snapshot) {
        snapshots.push(snapshot as (typeof snapshots)[number])
        if (snapshots.length !== 1) return
        foreground = "#f9e1c6"
        background = "#301e3b"
        child.terminal!.write("\x1b[?997;1n")
      },
    },
  )
  try {
    expect(await child.exited, JSON.stringify(output)).toBe(0)
    expect(snapshots).toEqual([
      { foreground: "#ecd4b7", background: "#232f46", mode: "dark" },
      { foreground: "#f9e1c6", background: "#301e3b", mode: "dark" },
    ])
  } finally {
    child.terminal?.close()
    child.kill()
  }
})
