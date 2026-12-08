import {
  getHighlighterOptions,
  getResolvedOrResolveLanguage,
  getResolvedOrResolveTheme,
  getSharedHighlighter,
  parsePatchFiles,
  renderDiffWithHighlighter,
} from "@pierre/diffs"
import type { RootContent } from "hast"

export type CodeRun = {
  text: string
  dark?: string
  light?: string
  changed?: boolean
}
type Run = { text: string; color?: string; changed?: boolean }
const themes = {
  dark: "github-dark-default",
  light: "github-light-default",
} as const
let ready: Promise<void> | undefined
export async function highlightPatch(path: string, patch: string) {
  if (!ready)
    ready = (async () => {
      for (const theme of Object.values(themes)) await getResolvedOrResolveTheme(theme)
      await getResolvedOrResolveLanguage("typescript")
      await getResolvedOrResolveLanguage("markdown")
      await getResolvedOrResolveLanguage("tsx")
    })()
  await ready
  const language = path.endsWith(".md") ? "markdown" : path.endsWith(".tsx") ? "tsx" : "typescript"
  const file = parsePatchFiles(`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${patch}\n`)[0]?.files[0]
  if (!file) return { left: {}, right: {}, rows: [] }
  async function render(theme: string) {
    const highlighter = await getSharedHighlighter({
      ...getHighlighterOptions(language, { theme }),
      preferredHighlighter: "shiki-wasm",
    })
    return renderDiffWithHighlighter(file!, highlighter, {
      theme,
      useTokenTransformer: false,
      tokenizeMaxLineLength: 1000,
      lineDiffType: "word-alt",
      maxLineDiffLength: 10_000,
    }).code
  }
  const dark = await render(themes.dark)
  const light = await render(themes.light)
  function side(lines: RootContent[]) {
    const result: Record<number, Run[]> = {}
    for (const line of lines) {
      if (line.type !== "element") continue
      const runs: Run[] = []
      function collect(node: RootContent, color?: string, changed = false) {
        if (node.type === "text") {
          if (node.value)
            runs.push({
              text: node.value.replace(/\n$/, ""),
              ...(color ? { color } : {}),
              ...(changed ? { changed: true } : {}),
            })
        } else if (node.type === "element") {
          const style = String(node.properties.style ?? "")
          const fg = /(?:^|;)\s*color:\s*(#[\da-f]{6})/i.exec(style)?.[1] ?? color
          const word = changed || Object.hasOwn(node.properties, "data-diff-span")
          for (const child of node.children) collect(child, fg, word)
        }
      }
      collect(line)
      result[Number(line.properties["data-line"])] = runs
    }
    return result
  }
  // Pierre's normalized hunks pair similar lines exactly as Hunk does. A
  // positional browser-only parser would align inserted wrappers incorrectly.
  type Line = { number: number; text: string; kind: string }
  const rows: { hunk?: string; left?: Line | null; right?: Line | null }[] = []
  for (const hunk of file.hunks) {
    rows.push({
      hunk: hunk.hunkSpecs?.trim() ?? `@@ -${hunk.deletionStart},${hunk.deletionCount} +${hunk.additionStart},${hunk.additionCount} @@`,
    })
    let old = hunk.deletionStart
    let next = hunk.additionStart
    for (const block of hunk.hunkContent) {
      if (block.type === "context") {
        for (let i = 0; i < block.lines; i++)
          rows.push({
            left: {
              number: old++,
              text: file.deletionLines[block.deletionLineIndex + i]!.replace(/\n$/, ""),
              kind: "context",
            },
            right: {
              number: next++,
              text: file.additionLines[block.additionLineIndex + i]!.replace(/\n$/, ""),
              kind: "context",
            },
          })
      } else {
        for (let i = 0; i < Math.max(block.deletions, block.additions); i++)
          rows.push({
            left:
              i < block.deletions
                ? {
                    number: old++,
                    text: file.deletionLines[block.deletionLineIndex + i]!.replace(/\n$/, ""),
                    kind: "removed",
                  }
                : null,
            right:
              i < block.additions
                ? {
                    number: next++,
                    text: file.additionLines[block.additionLineIndex + i]!.replace(/\n$/, ""),
                    kind: "added",
                  }
                : null,
          })
      }
    }
  }
  return {
    left: merge(side(dark.deletionLines), side(light.deletionLines)),
    right: merge(side(dark.additionLines), side(light.additionLines)),
    rows,
  }
}

function merge(dark: Record<number, Run[]>, light: Record<number, Run[]>) {
  const result: Record<number, CodeRun[]> = {}
  for (const [line, darkRuns] of Object.entries(dark)) {
    const lightRuns = light[Number(line)] ?? []
    const text = darkRuns.map((run) => run.text).join("")
    if (lightRuns.map((run) => run.text).join("") !== text) throw new Error(`Highlighted line ${line} differs between themes`)
    const at = (runs: Run[], offset: number) => {
      let end = 0
      for (const run of runs) if ((end += run.text.length) > offset) return { run, end }
      return { run: undefined, end: text.length }
    }
    const runs: CodeRun[] = []
    const indent = text.length - text.trimStart().length
    for (let offset = 0; offset < text.length;) {
      const a = at(darkRuns, offset)
      const b = at(lightRuns, offset)
      const changed = a.run?.changed || b.run?.changed
      const inIndent = offset < indent
      const end = Math.min(a.end, b.end, changed && inIndent ? indent : text.length)
      runs.push({
        text: text.slice(offset, end),
        ...(a.run?.color ? { dark: a.run.color } : {}),
        ...(b.run?.color ? { light: b.run.color } : {}),
        ...(changed && !inIndent ? { changed: true } : {}),
      })
      offset = end
    }
    result[Number(line)] = runs
  }
  return result
}
