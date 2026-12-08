import { expect, test } from "bun:test"
import { parsePatch, initialView, relativeTime, truncatePath, duration } from "../public/demo-model.js"
import { createBrowserDemoData, demoMarkdown } from "./browser-data"
import github from "./fixtures/github.json"
import manifest from "./fixtures/manifest.json"

const base = "/repos/anomalyco/opentui"

test("browser snapshot preserves captured content, opens renderer.ts, and has no live image URLs", async () => {
  const data = await createBrowserDemoData()
  expect(data.schema).toBe(1)
  expect(data.repository.name).toBe("anomalyco/opentui")
  expect(data.readme).toContain("OpenTUI")
  expect(data.readme.match(/<img src="data:image\/svg\+xml;base64,/g)).toHaveLength(3)
  expect(data.readme).not.toMatch(/<img (?!src="data:image\/svg\+xml;base64,)|<script|<iframe|<svg/i)
  const state = initialView(data)
  expect(state).toMatchObject({ page: "pulls", detail: 209, diff: true })
  const pull = data.pulls.find((item) => item.number === state.detail)
  const file = pull.files[state.file]
  expect(file.path).toBe("packages/react/src/reconciler/renderer.ts")
  const captured = github[`${base}/pulls/209/files`].find((item) => item.filename === file.path)
  expect(file.patch).toBe(captured.patch)
  const comment = pull.inline.find((value) => value.path === file.path)
  expect(comment.author).toBe("Copilot")
  expect(comment.html).toContain("The type checking using")
  expect(comment).toMatchObject({ side: "RIGHT", line: 25 })
  const rows = parsePatch(file.patch)
  expect(rows.some((row) => row.right?.number === comment.line)).toBe(true)
  expect(rows.some((row) => row.right?.text.includes("export async function render"))).toBe(true)
  expect(data.issues.map((item) => item.number)).toEqual(manifest.pinned.issues)
  expect(data.pulls).toHaveLength(2)
  expect(data.commits).toHaveLength(3)
  for (const commit of data.commits) {
    expect(commit.files).toHaveLength(1)
    const selection = manifest.commitDiffs.find((entry) => entry.sha === commit.sha)
    expect(commit.files[0].path).toBe(selection.filename)
    expect(parsePatch(commit.files[0].patch).length).toBeGreaterThan(0)
  }
  expect(data.actions).toHaveLength(1)
  expect(data.actions[0]).toMatchObject({
    state: "completed",
    conclusion: "success",
  })
  expect(data.actions[0].jobs).toHaveLength(8)
  const htmlFields = []
  function collect(value) {
    if (!value || typeof value !== "object") return
    for (const [key, item] of Object.entries(value)) {
      if (key === "html") htmlFields.push(item)
      else collect(item)
    }
  }
  collect(data)
  expect(htmlFields.length).toBeGreaterThan(8)
  expect(htmlFields.join("\n")).not.toMatch(/<img|<script|<iframe|<svg/i)
})

test("snapshot Markdown escapes raw HTML, strips remote images and disables navigation", async () => {
  const html = await demoMarkdown(
    '<script>alert(1)</script>\n\n![tracking](https://evil.example/pixel) [bad](javascript:alert(1))\n\n<iframe src="https://evil.example"></iframe>',
  )
  expect(html).not.toMatch(/<script|<iframe|<img|javascript:|https:\/\/evil/i)
  expect(html).toContain("tracking")
  expect(html).toContain('href="#"')
})

test("README image allowlist emits only the saved bytes and original alt text", async () => {
  const source = "https://example.test/logo.svg"
  const local = "data:image/svg+xml;base64,PHN2Zy8+"
  const html = await demoMarkdown(
    `<div><img src="${source}" alt="Logo" srcset="https://example.test/tracker 2x" onerror="bad()"><img src="https://example.test/pixel"><iframe src="https://example.test/embed"></iframe></div>`,
    new Map([[source, local]]),
  )
  expect(html).toBe(`<span class="bd-readme-images"><img src="${local}" alt="Logo"></span>`)
})

test("patch parser pairs additions/deletions and tracks line numbers across hunks", () => {
  const rows = parsePatch(
    "--- a/test\n+++ b/test\n@@ -5,3 +7,4 @@\n shared\n-old\n+new\n+extra\n end\n@@ -40 +42 @@\n-before\n+after\n\\ No newline at end of file",
  )
  expect(rows[0]).toMatchObject({ hunk: "@@ -5,3 +7,4 @@" })
  expect(rows[1]).toMatchObject({
    left: { number: 5, text: "shared" },
    right: { number: 7, text: "shared" },
  })
  expect(rows[2]).toMatchObject({
    left: { number: 6, text: "old", kind: "removed" },
    right: { number: 8, text: "new", kind: "added" },
  })
  expect(rows[3]).toMatchObject({
    left: null,
    right: { number: 9, text: "extra" },
  })
  expect(rows.at(-1)).toMatchObject({
    left: { number: 40, text: "before" },
    right: { number: 42, text: "after" },
  })
  expect(parsePatch("@@ -1 +1 @@\n--- actual deleted text\n+++ actual added text")[1]).toMatchObject({
    left: { text: "-- actual deleted text" },
    right: { text: "++ actual added text" },
  })
  expect(parsePatch("binary data")).toEqual([])
})

test("native-sized formatting stays deterministic", () => {
  const now = Date.parse("2026-11-12T12:00:00Z")
  expect(relativeTime("2025-10-09T16:34:17Z", now)).toBe("13mo ago")
  expect(relativeTime("2026-11-12T11:00:00Z", now)).toBe("1h ago")
  expect(relativeTime("bad", now)).toBe("Unknown time")
  expect(truncatePath("packages/react/src/reconciler/renderer.ts", 27)).toBe("packages/rea.../renderer.ts")
  expect(duration("2026-11-12T11:07:53Z", "2026-11-12T11:08:15Z")).toBe("22s")
})

test("diff rows and syntax use the native renderer's alignment and palette", async () => {
  const data = await createBrowserDemoData()
  expect(data.palettes.dark).toMatchObject({
    canvas: "#0d1117",
    header: "#010409",
    panel: "#161b22",
    text: "#e6edf3",
    blue: "#58a6ff",
    diffRemovedBg: "#3c1e21",
  })
  expect(data.palettes.light).toMatchObject({
    canvas: "#ffffff",
    header: "#f6f8fa",
    panel: "#f0f3f6",
    text: "#24292f",
    blue: "#0969da",
    diffRemovedBg: "#f9e4e6",
  })
  expect(Object.keys(data.palettes.light).sort()).toEqual(Object.keys(data.palettes.dark).sort())
  const file = data.pulls.find((item) => item.number === 209).files.at(-1)
  const rows = file.syntax.rows
  // Added wrapper and blank line belong before the removed _render call;
  // simply pairing the original patch's -/+ blocks puts them two rows off.
  const render = rows.find((row) => row.left?.text.trim() === "_render(")
  expect(render).toMatchObject({ left: { number: 10 }, right: { number: 16 } })
  expect(file.syntax.right[16].some((run) => run.changed)).toBe(false)
  expect(file.syntax.right[23][0]).toMatchObject({ text: "      " })
  expect(file.syntax.right[23][0].changed).toBeUndefined()
  expect(file.syntax.right[23][1]).toMatchObject({ text: "()", changed: true })
  const exportLine = file.syntax.right[8]
  expect(exportLine.map((run) => run.text).join("")).toContain("export async function render")
  const keyword = exportLine.find((run) => run.text.includes("export"))
  expect(keyword.dark.toLowerCase()).toBe("#ff7b72")
  expect(keyword.light.toLowerCase()).toBe("#cf222e")
  expect(exportLine.some((run) => run.dark?.toLowerCase() === "#ffa657")).toBe(true)
  for (const pull of data.pulls)
    for (const file of pull.files) {
      for (const row of file.syntax.rows)
        for (const [side, line] of [
          ["left", row.left],
          ["right", row.right],
        ]) {
          if (line) expect((file.syntax[side][line.number] ?? []).map((run) => run.text).join("")).toBe(line.text)
        }
    }
})
