import { expect, test } from "bun:test"
import { excerpt, mark, searchDocs } from "./public/docs-search.js"

const index = [
  {
    page: "CLI reference",
    url: "cli/",
    text: "Open repositories from the command line.",
  },
  {
    page: "CLI reference",
    section: "Resume the last page",
    url: "cli/#resume-the-last-page",
    text: "Use --resume to return to the page you were on.",
  },
  {
    page: "Keybindings",
    section: "Change a shortcut",
    url: "keybindings/#change-a-shortcut",
    text: "Set keybindings in config.json. Resume is not a key.",
  },
  {
    page: "Configuration",
    section: "Options",
    url: "configuration/#options",
    text: "theme, icons and layout.",
  },
]

test("matches every term, case-insensitively, best section first", () => {
  expect(searchDocs(index, "resume").map((e) => e.url)).toEqual(["cli/#resume-the-last-page", "keybindings/#change-a-shortcut"])
  expect(searchDocs(index, "RESUME page").map((e) => e.url)).toEqual(["cli/#resume-the-last-page"])
  expect(searchDocs(index, "resume theme")).toEqual([])
  expect(searchDocs(index, "   ")).toEqual([])
})

test("page titles count, and results are capped", () => {
  expect(searchDocs(index, "keybindings")[0].page).toBe("Keybindings")
  expect(searchDocs(index, "e", 2)).toHaveLength(2)
})

test("excerpts center on the match and mark every term", () => {
  const long = `${"x ".repeat(60)}find the --resume flag here${" y".repeat(80)}`
  const parts = excerpt(long, "resume flag")
  expect(parts[0]).toEqual({ text: "…" })
  expect(parts.at(-1)).toEqual({ text: "…" })
  expect(parts.filter((p) => p.mark).map((p) => p.text)).toEqual(["resume", "flag"])
  expect(excerpt("short text", "short")).toEqual([{ text: "short", mark: true }, { text: " text" }])
})

test("query text is matched literally, never as a pattern", () => {
  expect(mark("a+b (c)", ["+b", "(c)"])).toEqual([{ text: "a" }, { text: "+b", mark: true }, { text: " " }, { text: "(c)", mark: true }])
  expect(searchDocs(index, ".*")).toEqual([])
})
