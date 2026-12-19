import { expect, spyOn, test } from "bun:test"
import type { TerminalColors } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import { render } from "@opentui/solid"
import { ThemeProvider, useTheme } from "../src/ui/theme"

const detected: TerminalColors = {
  palette: [],
  defaultForeground: "#ecd4b7",
  defaultBackground: "#232f46",
  cursorColor: null,
  mouseForeground: null,
  mouseBackground: null,
  tekForeground: null,
  tekBackground: null,
  highlightBackground: null,
  highlightForeground: null,
}

function Sample() {
  const { colors } = useTheme()
  return <text bg={colors.canvas}>sample</text>
}

test.each([
  { title: "stays transparent when detection succeeds", name: "terminal-native", mode: "system", palette: detected, alphas: [0, 0] },
  {
    title: "falls back when detection is incomplete",
    name: "terminal-minimal",
    mode: "system",
    palette: { ...detected, defaultBackground: null },
    alphas: [0, 1],
  },
  { title: "falls back when detection rejects", name: "terminal-native", mode: "system", palette: null, alphas: [0, 1] },
  { title: "keeps a forced light canvas opaque", name: "terminal-native", mode: "light", palette: detected, alphas: [1, 1] },
] as const)("terminal theme startup $title", async ({ name, mode, palette, alphas }) => {
  const pending = Promise.withResolvers<TerminalColors>()
  await using view = await createTestRenderer({ width: 20, height: 4 })
  spyOn(view.renderer, "getPalette").mockReturnValue(pending.promise)
  await render(
    () => (
      <ThemeProvider name={name} mode={mode}>
        <Sample />
      </ThemeProvider>
    ),
    view.renderer,
  )

  const frameAlphas = () => new Set(view.captureSpans().lines.flatMap(({ spans }) => spans.map(({ bg }) => bg.a)))
  await view.flush()
  expect(view.captureCharFrame()).toContain("sample")
  expect(frameAlphas()).toEqual(new Set([alphas[0]]))

  if (palette) pending.resolve(palette)
  else pending.reject(new Error("Terminal palette unavailable"))
  await view.flush()
  expect(frameAlphas()).toEqual(new Set([alphas[1]]))
})
