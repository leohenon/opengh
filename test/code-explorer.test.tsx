import { expect, spyOn, test } from "bun:test"
import { CodeRenderable, ScrollBoxRenderable, type Renderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { codeUrl, createCodeExplorer, visibleTree } from "../src/code-explorer"
import { defaultConfig } from "../src/config"
import type { ResourceState } from "../src/repository-state"
import { resumeLocation, type ResumeLocation } from "../src/resume"
import { CODE_PREVIEW_BYTES, createGitHubCode } from "../src/github/code"
import { GitHubApiError, type GitHubTransport } from "../src/github/transport"
import { MarkdownImagePanel } from "../src/ui/components/markdown-image-panel"

import { registerTmuxImages } from "../src/ui/tmux-images"
import { App } from "../src/ui/app"
import { githubDataFixture, repositoryOperationsFixture } from "./fixtures/github-data"
import { clickControl } from "./fixtures/mouse"

const repo = githubDataFixture.repo
const [commit, root, nested, readme, source, other] = ["a", "b", "c", "d", "e", "f"].map((digit) => digit.repeat(40)) as [
  string,
  string,
  string,
  string,
  string,
  string,
]
const markdown = "# Explorer docs\n\nRead [more](../guide.md)."
const program = [
  "const explorerValue = 42",
  `// ${"x".repeat(93)} wrapEnd`,
  ...Array.from({ length: 60 }, (_, i) => `// source row ${i}`),
].join("\n")
const tree = (sha: string, entries: unknown[], truncated = false) => ({ sha, tree: entries, truncated })
const blob = (sha: string, content: string | Buffer) => {
  const data = Buffer.from(content)
  return { sha, size: data.length, encoding: "base64", content: data.toString("base64") }
}
const item = (path: string, sha: string, type = "blob", mode = "100644") => ({ path, sha, type, mode })
const head = (sha = commit, treeSha = root) => [{ sha, commit: { tree: { sha: treeSha } } }]

function fixture(overrides: Record<string, unknown> = {}) {
  const prefix = `repositories/${repo.id}`
  const responses: Record<string, unknown> = {
    [`/commits?per_page=1&sha=${encodeURIComponent(repo.defaultBranch)}`]: head(),
    "/commits?per_page=1&sha=feat%2Fdocs": head(other, nested),
    [`/git/trees/${root}`]: tree(root, [item("main.ts", source), item("docs", nested, "tree", "040000")]),
    [`/git/trees/${nested}`]: tree(nested, [item("README.md", readme)]),
    [`/git/blobs/${readme}`]: blob(readme, markdown),
    [`/git/blobs/${source}`]: blob(source, program),
    ...overrides,
  }
  const requests: string[] = []
  const transport: GitHubTransport = {
    async json<T>(path: string): Promise<T> {
      expect(path.startsWith(prefix)).toBe(true)
      const endpoint = path.slice(prefix.length)
      requests.push(endpoint)
      const response = responses[endpoint]
      if (response instanceof Error) throw response
      if (response === undefined) throw new Error(`Unexpected request: ${path}`)
      return (await response) as T
    },
    async text() {
      throw new Error("Unexpected text request")
    },
  }
  return { client: createGitHubCode(transport), requests, responses }
}

test("opens only requested trees and files, reuses immutable objects, and restores selection on Back", async () => {
  const { client, requests } = fixture()
  const explorer = createCodeExplorer(client)
  await explorer.ensure(repo, repo.defaultBranch)
  expect(requests).toEqual([`/commits?per_page=1&sha=${repo.defaultBranch}`, `/git/trees/${root}`])
  await explorer.open(explorer.state().directory.value!.entries[0]!)
  expect(requests.at(-1)).toBe(`/git/trees/${nested}`)
  await explorer.open(explorer.state().expanded.get("docs")!.value!.entries[0]!)
  expect(explorer.state().file?.resource.value).toEqual({ kind: "text", text: markdown })
  expect(codeUrl(repo, explorer.state())).toBe(`${repo.url}/blob/${commit}/docs/README.md`)
  expect(explorer.state().selected).toBe("docs/README.md")
  await explorer.back()
  expect(explorer.state().selected).toBe("docs")
  expect(requests).toHaveLength(4)
  await explorer.ensure(repo, "feat/docs")
  expect(codeUrl(repo, explorer.state())).toBe(`${repo.url}/tree/${other}`)
  expect(requests).toHaveLength(5)
})

test("collapsing a folder keeps its siblings expanded and its file preview pinned", async () => {
  const { client, requests } = fixture({
    [`/git/trees/${root}`]: tree(root, [
      item("docs", nested, "tree", "040000"),
      item("notes", nested, "tree", "040000"),
      item("main.ts", source),
    ]),
  })
  const explorer = createCodeExplorer(client)
  await explorer.ensure(repo, repo.defaultBranch)
  const rows = () => visibleTree(explorer.state().directory.value!.entries, explorer.state().expanded)
  const paths = () => rows().map((row) => row.path)
  const open = (path: string) => explorer.open(rows().find((row) => row.path === path)!)
  await open("docs")
  await open("notes")
  await open("docs/README.md")
  const file = explorer.state().file
  expect(paths()).toEqual(["docs", "docs/README.md", "notes", "notes/README.md", "main.ts"])
  await open("docs")
  expect(paths()).toEqual(["docs", "notes", "notes/README.md", "main.ts"])
  expect(explorer.state().file).toBe(file)
  expect(codeUrl(repo, explorer.state())).toEndWith(`/blob/${commit}/docs/README.md`)
  await open("docs")
  expect(rows().find((row) => row.path === "docs/README.md")?.depth).toBe(1)
  expect(requests.filter((path) => path === `/git/trees/${nested}`)).toHaveLength(1)
})

test("a pending folder read neither reopens a collapsed folder nor interrupts a file read", async () => {
  const pending = Promise.withResolvers<unknown>()
  const { client } = fixture({ [`/git/trees/${nested}`]: pending.promise })
  const explorer = createCodeExplorer(client)
  await explorer.ensure(repo, repo.defaultBranch)
  const [docs, main] = explorer.state().directory.value!.entries
  const opening = explorer.open(docs!)
  await explorer.open(docs!)
  await explorer.open(main!)
  pending.resolve(tree(nested, [item("README.md", readme)]))
  await opening
  expect(explorer.state().expanded.has("docs")).toBe(false)
  expect(explorer.state().file?.resource.value).toEqual({ kind: "text", text: program })
})

test("a late response cannot replace the next branch or survive clearing the repository", async () => {
  const prefix = `/commits?per_page=1&sha=${repo.defaultBranch}`
  const pending = Promise.withResolvers<unknown>()
  const { client } = fixture({ [prefix]: pending.promise })
  const explorer = createCodeExplorer(client)
  const first = explorer.ensure(repo, repo.defaultBranch)
  await explorer.ensure(repo, "feat/docs")
  pending.resolve(head())
  await first
  expect(explorer.state().snapshot?.commit).toBe(other)
  explorer.reset()
  expect(explorer.state().snapshot).toBeUndefined()
})

test("reports directory truncation and distinguishes empty repositories from failures", async () => {
  const endpoint = `/commits?per_page=1&sha=${repo.defaultBranch}`
  const partial = fixture({ [`/git/trees/${root}`]: tree(root, [], true) })
  expect(await partial.client.directory(repo, root)).toEqual({ entries: [], truncated: true })
  const empty = fixture({ [endpoint]: new GitHubApiError(endpoint, "Git Repository is empty", 409) })
  expect(await empty.client.snapshot(repo, repo.defaultBranch)).toBeUndefined()
  const forbidden = fixture({ [endpoint]: new GitHubApiError(endpoint, "Forbidden", 403) })
  await expect(forbidden.client.snapshot(repo, repo.defaultBranch)).rejects.toThrow("Forbidden")
  const invalid = fixture({ [`/git/trees/${root}`]: tree(root, [item("../foo", source)]) })
  await expect(invalid.client.directory(repo, root)).rejects.toThrow("invalid directory entry")
})

test("does not fetch symlinks, submodules or oversized blobs and cannot render binary data", async () => {
  const { client, requests } = fixture({ [`/git/blobs/${source}`]: blob(source, Buffer.from([0, 255])) })
  const file = { name: "test", sha: source }
  for (const kind of ["symlink", "submodule"] as const) expect((await client.preview(repo, { ...file, kind })).kind).toBe("unsupported")
  expect((await client.preview(repo, { ...file, kind: "file", size: CODE_PREVIEW_BYTES + 1 })).kind).toBe("unsupported")
  expect(requests).toHaveLength(0)
  expect(await client.preview(repo, { ...file, kind: "file" })).toEqual({ kind: "unsupported", reason: "Binary file" })
})

test.each(["reopen", "missing", "switch tabs"] as const)("Code resume: %s", async (scenario) => {
  const path = "docs/README.md"
  let saved: ResumeLocation | undefined
  const launch = (explorer: ReturnType<typeof createCodeExplorer>, initial?: ResumeLocation) =>
    testRender(
      () => (
        <App
          data={githubDataFixture}
          operations={repositoryOperationsFixture}
          code={explorer}
          initialState={initial?.state}
          resume={!!initial}
          onNavigationChange={(state) => {
            saved = resumeLocation(repo.nameWithOwner, state)
          }}
        />
      ),
      { width: 120, height: 26 },
    )

  const original = await launch(createCodeExplorer(fixture().client))
  try {
    await original.flush()
    original.mockInput.pressTab()
    original.mockInput.pressEnter()
    await original.flush()
    original.mockInput.pressKey("j")
    original.mockInput.pressEnter()
    await original.flush()
    expect(saved?.state.codeFile).toEqual({ branch: githubDataFixture.currentBranch, path })
  } finally {
    await original.dispose()
  }

  const pending = Promise.withResolvers<unknown>()
  const { client, requests } = fixture({ [`/git/trees/${nested}`]: pending.promise })
  const explorer = createCodeExplorer(client)
  const restored = await launch(explorer, saved)
  try {
    await restored.flush()
    expect(requests).toContain(`/git/trees/${nested}`)
    expect(saved?.state.codeFile?.path).toBe(path)
    if (scenario === "switch tabs") {
      restored.mockInput.pressKey("2")
      await restored.flush()
      expect(saved?.state.page).toBe("commits")
    }
    pending.resolve(tree(nested, scenario === "missing" ? [] : [item("README.md", readme)]))
    await Bun.sleep(0)
    await restored.flush()
    if (scenario === "reopen") {
      await Promise.all(codeBlocks(restored.renderer.root).map((block) => block.highlightingDone))
      await restored.flush()
      expect(restored.captureCharFrame()).toContain("Explorer docs")
      expect(explorer.state().selected).toBe(path)
      expect(saved?.state.codeFile?.path).toBe(path)
    } else {
      expect(explorer.state().file).toBeUndefined()
      expect(saved?.state.codeFile).toBeUndefined()
    }
  } finally {
    await restored.dispose()
  }
})

const codeBlocks = (node: Renderable): CodeRenderable[] => [
  ...(node instanceof CodeRenderable ? [node] : []),
  ...node.getChildren().flatMap(codeBlocks),
]

test("file-type icons in Code are opt-in and update when the icon style changes", async () => {
  const { client } = fixture({
    [`/git/trees/${root}`]: tree(root, [
      item("main.ts", source),
      item("README.MD", readme),
      item("package.json", other),
      item("unknown.zzz", other),
      item("docs", nested, "tree", "040000"),
    ]),
  })
  const explorer = createCodeExplorer(client)
  const [config, setConfig] = createSignal(defaultConfig)
  const view = await testRender(
    () => (
      <App
        data={structuredClone(githubDataFixture)}
        operations={repositoryOperationsFixture}
        code={explorer}
        initialPage="code"
        config={config()}
      />
    ),
    { width: 120, height: 24 },
  )
  const rows = () =>
    view
      .captureCharFrame()
      .split("\n")
      .map((line) => line.split("│", 1)[0]?.trim())
  try {
    await view.flush()
    expect(rows()).toContain("main.ts")
    expect(rows()).toContain("▸ docs/")

    setConfig({ ...defaultConfig, iconStyle: "nerd" })
    await view.flush()
    const frame = view.captureCharFrame()
    expect(frame).toContain("\ue628 main.ts")
    expect(frame).toContain("\ue609 README.MD")
    expect(frame).toContain("\ue616 package.json")
    expect(frame).toContain("\uf4a5 unknown.zzz")
    expect(frame).toContain("▸ docs/")

    setConfig({ ...defaultConfig, iconStyle: "none" })
    await view.flush()
    expect(rows()).toContain("main.ts")
  } finally {
    await view.dispose()
  }
})

for (const width of [71, 72, 120]) {
  test(`the Code tab renders Markdown and numbered source with keyboard navigation at ${width} columns`, async () => {
    const { client } = fixture()
    const explorer = createCodeExplorer(client)
    const urls: string[] = []
    const view = await testRender(
      () => (
        <App
          data={structuredClone(githubDataFixture)}
          operations={repositoryOperationsFixture}
          code={explorer}
          initialPage="code"
          config={{ ...defaultConfig, iconStyle: "unicode" }}
          onOpenUrl={async (url) => {
            urls.push(url)
          }}
        />
      ),
      { width, height: 24 },
    )
    const press = async (key: string) => {
      if (key === "tab") view.mockInput.pressTab()
      else if (key === "shift+tab") view.mockInput.pressTab({ shift: true })
      else if (key === "left" || key === "right") view.mockInput.pressArrow(key)
      else if (key === "shift+left" || key === "shift+right")
        view.mockInput.pressArrow(key === "shift+left" ? "left" : "right", { shift: true })
      else if (key === "enter") view.mockInput.pressEnter()
      else if (key === "escape") {
        view.mockInput.pressEscape()
        await Bun.sleep(25)
      } else view.mockInput.pressKey(key)
      for (let pass = 0; pass < 2; pass++) {
        await view.renderOnce()
        await Promise.all(codeBlocks(view.renderer.root).map((block) => block.highlightingDone))
        await view.flush()
      }
    }
    try {
      await view.flush()
      await press("tab")
      expect(view.captureCharFrame()).toContain("docs/")
      await press("enter")
      expect(view.captureCharFrame()).toContain("▾ docs/")
      expect(view.captureCharFrame()).toContain("main.ts")
      await press("j")
      await press("enter")
      expect(view.captureCharFrame()).toContain("Explorer docs")
      expect(view.captureCharFrame()).not.toContain("# Explorer docs")
      const guide = `${repo.url}/blob/${commit}/guide.md`
      const hasGuideLink = view
        .captureCharFrame()
        .split("\n")
        .some((line, y) => {
          const x = line.indexOf("more")
          return x >= 0 && view.renderer.getLinkAt(x, y) === guide
        })
      expect(hasGuideLink).toBe(true)
      await press("2")
      expect(view.captureCharFrame()).not.toContain("Explorer docs")
      await press("1")
      expect(view.captureCharFrame()).toContain("Explorer docs")
      await press("o")
      expect(urls).toEqual([`${repo.url}/blob/${commit}/docs/README.md`])
      expect(
        view.captureCharFrame().includes("README.md", view.captureCharFrame().indexOf("/docs/README.md") + "/docs/README.md".length),
      ).toBe(width >= 72)
      await press("escape")
      expect(view.captureCharFrame().includes("Explorer docs")).toBe(width >= 72)
      expect(explorer.state().file?.entry.name).toBe("README.md")
      expect(explorer.state().selected).toBe("docs/README.md")
      await press("escape")
      expect(explorer.state().selected).toBe("docs")
      await press("j")
      await press("enter")
      expect(view.captureCharFrame()).toMatch(/1\s+const explorerValue = 42/)
      await press("w") // Keep physical line heights stable while the sidebar resizes the preview.
      await press("G")
      expect(view.captureCharFrame()).toContain("// source row 59")
      await press("r")
      expect(view.captureCharFrame()).toContain("// source row 59")
      expect(explorer.state().file?.entry.path).toBe("main.ts")
      await press("escape")
      await press("tab")
      expect(view.captureCharFrame()).toContain("// source row 59")
      await press("escape")
      expect(view.captureCharFrame()).not.toContain("Switch branch")
      expect(view.captureCharFrame().includes("// source row 59")).toBe(width >= 72)
      await press("s") // Hide the file list and focus the previously scrolled preview.
      expect(view.captureCharFrame()).toContain("// source row 59")
      expect(view.captureCharFrame()).not.toContain("docs/")
      expect(explorer.state().selected).toBe("main.ts")
      await press("s")
      expect(view.captureCharFrame()).toContain("docs/")
      await press("k")
      expect(explorer.state().selected).toBe("docs")
      expect(explorer.state().file?.entry.name).toBe("main.ts")
      await press("shift+tab")
      expect(view.captureCharFrame()).toContain("// source row 59")
      await press("g")
      await press("w")
      expect(view.captureCharFrame()).toMatch(/1\s+const explorerValue = 42/)
      expect(view.captureCharFrame()).toContain("wrapEnd")
      await press("w")
      expect(view.captureCharFrame()).not.toContain("wrapEnd")
      const code = codeBlocks(view.renderer.root).find((block) => block.plainText.includes("explorerValue"))!
      const x = code.x + 2
      const y = code.y + 1
      await view.mockMouse.scroll(x, y, "right")
      expect(code.scrollX).toBeGreaterThan(0)
      const offset = code.scrollX
      await view.mockMouse.scroll(x, y, "down", { modifiers: { shift: true } })
      expect(code.scrollX).toBeGreaterThan(offset)
      await view.mockMouse.scroll(x, y, "up", { modifiers: { shift: true } })
      expect(code.scrollX).toBe(offset)
      await view.mockMouse.scroll(x, y, "left")
      await view.flush()
      expect(code.scrollX).toBe(0)
      expect(view.captureCharFrame()).toMatch(/1\s+const explorerValue = 42/)
      await press("shift+right")
      expect(view.captureCharFrame()).toContain("4 of 4 commits")
      await press("shift+left")
      expect(view.captureCharFrame()).toContain("/main.ts")
      expect(code.scrollX).toBe(0)
      await press("l")
      expect(code.scrollX).toBeGreaterThan(0)
      await press("h")
      expect(code.scrollX).toBe(0)
      view.mockInput.pressArrow("left")
      for (let i = 0; i < 16; i++) view.mockInput.pressArrow("right")
      await view.flush()
      expect(view.captureCharFrame()).toContain("wrapEnd")
      await press("L")
      expect(view.captureCharFrame()).toContain("4 of 4 commits")
      await press("h")
      expect(view.captureCharFrame()).toContain("4 of 4 commits")
      await press("H")
      expect(view.captureCharFrame()).toContain("/main.ts")
      await press("w")
      expect(view.captureCharFrame()).toMatch(/1\s+const explorerValue = 42/)
      expect(view.captureCharFrame()).toContain("wrapEnd")

      await press("h")
      expect(explorer.state().selected).toBe("docs")
      await press("j")
      expect(explorer.state().selected).toBe("main.ts")
      await press("l")
      expect(view.captureCharFrame()).toContain("wrapEnd")

      view.resize(200, 24)
      await press("w")
      expect(code.wrapMode).toBe("none")
      expect(code.maxScrollX).toBe(0)
      await press("left")
      await press("k")
      expect(explorer.state().selected).toBe("docs")
      await press("right")
      await press("w")
      expect(code.wrapMode).toBe("char")
    } finally {
      view.renderer.destroy()
    }
  })
}

test("the shared branch picker opens a new pinned tree from the Code tab", async () => {
  const { client, requests } = fixture()
  const explorer = createCodeExplorer(client)
  const [branch, selectBranch] = createSignal(repo.defaultBranch)
  const view = await testRender(
    () => (
      <App
        data={() => ({
          ...githubDataFixture,
          currentBranch: branch(),
          branches: {
            status: "ready",
            value: { items: [repo.defaultBranch, "feat/docs"], page: 1, hasMore: false },
          },
        })}
        operations={repositoryOperationsFixture}
        code={explorer}
        initialPage="code"
        onBranchChange={selectBranch}
      />
    ),
    { width: 100, height: 26 },
  )
  try {
    await view.flush()
    view.mockInput.pressTab()
    view.mockInput.pressEnter()
    await view.flush()
    expect(explorer.state().expanded.has("docs")).toBe(true)
    view.mockInput.pressArrow("up")
    await view.flush()
    expect(
      view
        .captureCharFrame()
        .split("\n")
        .find((row) => row.includes("main ▾")),
    ).toContain("▌")
    const fileRow = (label: string) =>
      view
        .captureSpans()
        .lines.flatMap((line) => line.spans)
        .find((span) => span.text.includes(label))!
    expect(fileRow("docs/").bg).toEqual(fileRow("main.ts").bg)
    view.mockInput.pressArrow("down")
    await view.flush()
    expect(
      view
        .captureCharFrame()
        .split("\n")
        .find((row) => row.includes("docs/")),
    ).toContain("▌")
    view.mockInput.pressKey("k")
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toContain("feat/docs")
    view.mockInput.pressArrow("down")
    view.mockInput.pressEnter()
    await view.flush()
    expect(branch()).toBe("feat/docs")
    expect(explorer.state().snapshot?.commit).toBe(other)
    expect(explorer.state().expanded.size).toBe(0)
    expect(requests.filter((path) => path === `/git/trees/${nested}`)).toHaveLength(1)
  } finally {
    view.renderer.destroy()
  }
})

for (const width of [71, 72, 120]) {
  test(`Code is the repository home with an inline root preview at ${width} columns`, async () => {
    const { client, requests } = fixture()
    const explorer = createCodeExplorer(client)
    const data = structuredClone(githubDataFixture)
    data.repo.description = "The repository description"
    data.documents.value![0]!.resource = { status: "ready", value: "# Repository guide\n\n" + "Start here.\n\n".repeat(40) }
    const view = await testRender(
      () => (
        <App data={data} operations={repositoryOperationsFixture} code={explorer} config={{ ...defaultConfig, showStatusBarHints: true }} />
      ),
      { width, height: 30 },
    )
    const settle = async () => {
      await view.renderOnce()
      await Promise.all(codeBlocks(view.renderer.root).map((block) => block.highlightingDone))
      await view.flush()
    }
    try {
      await settle()
      expect(view.captureCharFrame()).toContain("1 Code")
      expect(view.captureCharFrame()).not.toContain("Overview")
      const frame = () => view.captureCharFrame()
      expect(frame().includes("main.ts")).toBe(width >= 72)
      expect(frame().includes("main ▾")).toBe(width >= 72)
      expect(frame()).toContain("The repository description")
      expect(frame().trimEnd().split("\n").at(-1)).toContain("s toggle files")
      for (const [key, heading] of [
        ["L", "4 of 4 commits"],
        ["H", "The repository description"],
        ["H", "4 workflow runs"],
        ["L", "The repository description"],
      ] as const) {
        view.mockInput.pressKey(key)
        await settle()
        expect(frame()).toContain(heading)
      }
      const scroll = view.renderer.root.findDescendantById("overview-document-scroll") as ScrollBoxRenderable
      view.mockInput.pressKey("f")
      await settle()
      expect(scroll.scrollTop).toBeGreaterThan(1)
      view.mockInput.pressKey("g")
      if (width >= 72) {
        view.mockInput.pressKey("s")
        await settle()
        expect(frame()).not.toContain("main ▾")
        expect(frame()).not.toContain("main.ts")
      }
      view.mockInput.pressKey("B")
      await settle()
      expect(frame()).toContain("Switch branch")
      view.mockInput.pressEscape()
      await Bun.sleep(30)
      await settle()
      view.mockInput.pressKey("s")
      await settle()
      expect(view.captureCharFrame()).toContain("main.ts")
      expect(view.captureCharFrame().trimEnd().split("\n").at(-1)).toContain("tab focus")
      view.mockInput.pressTab()
      await settle()
      expect(view.captureCharFrame()).toContain("The repository description")
      expect(view.captureCharFrame()).toContain("Repository guide")
      expect(view.captureCharFrame().includes("main.ts")).toBe(width >= 72)
      expect(view.captureCharFrame()).not.toContain("Code of conduct")
      expect(view.captureCharFrame().trimEnd().split("\n").at(-1)).toContain("tab focus")
      view.mockInput.pressTab()
      await settle()
      view.mockInput.pressKey("j")
      view.mockInput.pressEnter()
      await settle()
      expect(view.captureCharFrame()).toContain("const explorerValue")
      expect(view.captureCharFrame()).not.toContain("The repository description")
      view.mockInput.pressEscape()
      await Bun.sleep(30)
      await settle()
      expect(explorer.state().selected).toBe("main.ts")
      expect(explorer.state().file?.entry.name).toBe("main.ts")
      view.mockInput.pressEscape()
      await Bun.sleep(30)
      await settle()
      if (width < 72) {
        view.mockInput.pressTab()
        await settle()
      }
      expect(view.captureCharFrame()).toContain("Repository guide")
      expect(requests.filter((path) => path.includes("/blobs/"))).toHaveLength(1)
    } finally {
      view.renderer.destroy()
    }
  })
}

test("legacy Overview intent opens About without an empty document panel", async () => {
  const explorer = createCodeExplorer(fixture().client)
  const data = { ...githubDataFixture, documents: { status: "ready" as const, value: [] } }
  const view = await testRender(
    () => <App data={data} operations={repositoryOperationsFixture} initialNavigation={{ page: "overview" }} code={explorer} />,
    { width: 72, height: 20 },
  )
  try {
    await view.flush()
    const frame = view.captureCharFrame()
    expect(frame).toContain("1 Code")
    expect(frame).toContain("stars")
    expect(frame).not.toContain("Documentation")
    expect(frame).not.toContain("No repository documentation")
    expect(frame).toContain("main.ts")
    const sidebar = view.renderer.root.findDescendantById("code-directory")!
    expect(sidebar.width).toBeLessThan(32)
    view.resize(71, 20)
    await view.flush()
    expect(view.captureCharFrame()).not.toContain("main.ts")
    view.resize(120, 20)
    await view.flush()
    expect(view.captureCharFrame()).toContain("main.ts")
    expect(sidebar.width).toBe(32)
  } finally {
    view.renderer.destroy()
  }
})

for (const width of [71, 72, 120]) {
  test(`F filters visible tree paths without refetching or closing the preview at ${width} columns`, async () => {
    const { client, requests } = fixture()
    const explorer = createCodeExplorer(client)
    const view = await testRender(() => <App data={githubDataFixture} operations={repositoryOperationsFixture} code={explorer} />, {
      width,
      height: 24,
    })
    const frame = () => view.captureCharFrame()
    const prompt = () => view.renderer.root.findDescendantById("code-file-filter")
    const press = async (key: string) => {
      if (key === "enter") view.mockInput.pressEnter()
      else if (key === "tab") view.mockInput.pressTab()
      else if (key === "esc") {
        view.mockInput.pressEscape()
        await Bun.sleep(30)
      } else view.mockInput.pressKey(key)
      await view.flush()
    }
    try {
      await view.flush()
      await press("tab")
      await press("j")
      await press("enter")
      const opened = explorer.state().file
      expect(opened?.entry.name).toBe("main.ts")
      if (width >= 72) await press("s")
      expect(frame()).not.toContain("docs/")
      const before = [...requests]
      await press("F")
      expect(prompt()).toBeDefined()
      await view.mockInput.typeText("DOc")
      await view.flush()
      expect(frame()).toContain("docs/")
      expect(frame()).toContain("1/2")
      expect(explorer.state().file).toBe(opened)
      await press("enter")
      expect(prompt()).toBeUndefined()
      await press("esc")
      expect(explorer.state().selected).toBe("main.ts")
      expect(explorer.state().file).toBe(opened)
      await press("F")
      await view.mockInput.typeText("no-such-file")
      await view.flush()
      expect(frame()).toContain("No matching files.")
      await press("esc")
      expect(prompt()).toBeUndefined()
      expect(frame()).toContain("docs/")
      await press("F")
      await view.mockInput.typeText("DOC")
      await press("enter")
      expect(requests).toEqual(before)
      await press("enter")
      expect(frame()).toContain("README.md")
      expect(frame()).not.toContain("filter:")
      expect(explorer.state().expanded.has("docs")).toBe(true)
    } finally {
      view.renderer.destroy()
    }
  })
}

test("moving the tree cursor keeps an open Markdown file's image panel mounted", async () => {
  const { client } = fixture({
    [`/git/trees/${root}`]: tree(root, [item("guide.md", readme), item("main.ts", source)]),
    [`/git/blobs/${readme}`]: blob(readme, `# Guide\n\n${"Paragraph.\n\n".repeat(45)}![Logo](logo.png)`),
  })
  const explorer = createCodeExplorer(client)
  const view = await testRender(() => <App data={githubDataFixture} operations={repositoryOperationsFixture} code={explorer} />, {
    width: 120,
    height: 24,
  })
  const findPanel = (node: Renderable): MarkdownImagePanel | undefined => {
    if (node instanceof MarkdownImagePanel) return node
    for (const child of node.getChildren()) {
      const found = findPanel(child)
      if (found) return found
    }
  }
  try {
    await view.flush()
    view.mockInput.pressTab()
    view.mockInput.pressEnter()
    await view.flush()
    view.mockInput.pressTab()
    await view.flush()
    const panel = findPanel(view.renderer.root.findDescendantById("code-preview")!)
    expect(panel).toBeDefined()
    view.mockInput.pressKey("j")
    await view.flush()
    expect(explorer.state().selected).toBe("main.ts")
    expect(panel!.isDestroyed).toBe(false)
    expect(findPanel(view.renderer.root.findDescendantById("code-preview")!)).toBe(panel)
  } finally {
    view.renderer.destroy()
  }
})

test.each(["centered", "wide"] as const)("%s Markdown files match the overview column with Files open or hidden", async (pageWidth) => {
  const { client } = fixture({ [`/git/trees/${root}`]: tree(root, [item("README.md", readme)]) })
  const explorer = createCodeExplorer(client)
  const view = await testRender(
    () => (
      <App data={githubDataFixture} operations={repositoryOperationsFixture} code={explorer} config={{ ...defaultConfig, pageWidth }} />
    ),
    { width: 190, height: 24 },
  )
  const column = (id: string) => {
    const node = view.renderer.root.findDescendantById(id)!
    return [node.x, node.width]
  }
  try {
    await view.flush()
    const visible = column("overview-reading-column")
    view.mockInput.pressKey("s")
    await view.flush()
    const hidden = column("overview-reading-column")
    expect(hidden[1]).toBe(pageWidth === "centered" ? 120 : 178)
    view.mockInput.pressKey("s")
    view.mockInput.pressEnter()
    await view.flush()
    expect(column("file-reading-column")).toEqual(visible)
    view.mockInput.pressKey("s")
    await view.flush()
    expect(column("file-reading-column")).toEqual(hidden)
  } finally {
    view.renderer.destroy()
  }
})

test("disabling Markdown in Code shows numbered source but keeps the overview rendered", async () => {
  const { client } = fixture({ [`/git/trees/${root}`]: tree(root, [item("README.md", readme)]) })
  const explorer = createCodeExplorer(client)
  const data = structuredClone(githubDataFixture)
  data.documents.value![0]!.resource = { status: "ready", value: markdown }
  const view = await testRender(
    () => (
      <App data={data} operations={repositoryOperationsFixture} code={explorer} config={{ ...defaultConfig, renderCodeMarkdown: false }} />
    ),
    { width: 140, height: 24 },
  )
  try {
    await view.flush()
    await Promise.all(codeBlocks(view.renderer.root).map((block) => block.highlightingDone))
    await view.flush()
    expect(view.captureCharFrame()).toContain("Explorer docs")
    expect(view.captureCharFrame()).not.toContain("# Explorer docs")
    view.mockInput.pressTab()
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toMatch(/1\s+# Explorer docs/)
    expect(view.renderer.root.findDescendantById("file-reading-column")).toBeUndefined()
  } finally {
    view.renderer.destroy()
  }
})

test.each([false, true])(
  "overlapping reads share a blob and retry for the remaining reader if the first cancels (%s)",
  async (cancelFirst) => {
    const response = Promise.withResolvers<void>()
    let reads = 0
    const explorer = createCodeExplorer({
      ...fixture().client,
      preview: async () => {
        reads++
        await response.promise
        return { kind: "text", text: markdown }
      },
    })
    const entry = { kind: "file" as const, name: "README.md", sha: readme }
    const controller = new AbortController()
    const first = explorer.readFile(repo, entry, { signal: controller.signal })
    const second = explorer.readFile(repo, entry, { signal: new AbortController().signal })
    expect(reads).toBe(1)
    if (cancelFirst) controller.abort()
    response.resolve()
    const [one, two] = await Promise.allSettled([first, second])
    expect(one.status).toBe(cancelFirst ? "rejected" : "fulfilled")
    expect(two).toEqual({ status: "fulfilled", value: { kind: "text", text: markdown } })
    expect(reads).toBe(cancelFirst ? 2 : 1)
  },
)

test("source previews recognize shell dotfiles and only style gitignore comments and exception markers", async () => {
  const patterns = "# generated files\n*.log\n!keep.log\n\\#literal\n\\!literal\n #pattern\n"
  const { client } = fixture({
    [`/git/trees/${root}`]: tree(root, [item(".bashrc", source), item(".gitignore", readme), item("unknown", other)]),
    [`/git/blobs/${readme}`]: blob(readme, patterns),
    [`/git/blobs/${other}`]: blob(other, patterns),
  })
  const explorer = createCodeExplorer(client)
  const view = await testRender(() => <App data={githubDataFixture} operations={repositoryOperationsFixture} code={explorer} />, {
    width: 120,
    height: 24,
  })
  const open = async (name: string) => {
    await explorer.open(explorer.state().directory.value!.entries.find((entry) => entry.name === name)!)
    await view.flush()
    return view.renderer.root.findDescendantById("code-preview")!
  }
  try {
    await view.flush()
    expect(codeBlocks(await open(".bashrc"))[0]?.filetype).toBe("bash")
    await open(".gitignore")
    const spans = view.captureSpans().lines.flatMap((row) => row.spans)
    const color = (text: string) => {
      const span = spans.find((span) => span.text.includes(text))
      expect(span).toBeDefined()
      return span!.fg
    }
    expect(color("# generated files")).not.toEqual(color("*.log"))
    expect(spans.find((span) => span.text.trim() === "!")?.fg).toBeDefined()
    for (const text of ["keep.log", "\\#literal", "\\!literal", " #pattern"]) expect(color(text)).toEqual(color("*.log"))
    expect(codeBlocks(await open("unknown"))[0]?.filetype).toBeUndefined()
  } finally {
    view.renderer.destroy()
  }
})

test("switching between the overview and its pinned README keeps a single image upload", async () => {
  const path = "README.md"
  const body = "![screenshot](screen.png)"
  const { client } = fixture({ [`/git/trees/${root}`]: tree(root, [item(path, readme)]), [`/git/blobs/${readme}`]: blob(readme, body) })
  const explorer = createCodeExplorer(client)
  const data = structuredClone(githubDataFixture)
  const doc = { ...data.documents.value![0]!, path, ref: commit, blobSha: readme, resource: { status: "ready" as const, value: body } }
  const [ref, setRef] = createSignal(commit)
  const png = await Bun.file(new URL("../docs/assets/screenshot-dark.png", import.meta.url)).bytes()
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(png, { headers: { "content-type": "image/png" } }),
  )
  const view = await testRender(
    () => (
      <App
        data={{ ...data, documents: { status: "ready", value: [{ ...doc, ref: ref() }] } }}
        operations={repositoryOperationsFixture}
        code={explorer}
      />
    ),
    { width: 120, height: 40 },
  )
  let uploads = 0
  const settle = async () => {
    for (let i = 0; i < 2; i++) {
      await view.renderOnce()
      await Promise.all(codeBlocks(view.renderer.root).map((block) => block.highlightingDone))
      await view.flush()
    }
  }
  try {
    registerTmuxImages(view.renderer, {
      disposed: false,
      write(bytes) {
        if (Buffer.from(bytes).includes("a=t,")) uploads++
        return true
      },
    })
    await settle()
    expect(uploads).toBe(1)
    expect(String(fetchImage.mock.calls[0]?.[0])).toContain(`/${commit}/screen.png`)
    view.mockInput.pressTab()
    view.mockInput.pressEnter()
    await settle()
    expect(view.captureCharFrame()).toContain("/README.md")
    expect(view.renderer.root.findDescendantById("overview-inline-about")).toBeUndefined()
    explorer.root()
    await settle()
    expect(view.renderer.root.findDescendantById("overview-inline-about")).toBeDefined()
    expect(fetchImage).toHaveBeenCalledTimes(1)
    expect(uploads).toBe(1)
    setRef(other)
    await settle()
    expect(String(fetchImage.mock.calls.at(-1)?.[0])).toContain(`/${other}/screen.png`)
    expect(uploads).toBe(2)
    await explorer.open(explorer.state().directory.value!.entries[0]!)
    await settle()
    expect(view.renderer.root.findDescendantById("file-reading-column")).toBeDefined()
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test.each([false, true])("hiding the tab bar preserves the Code top inset with compactHeader=%s", async (compactHeader) => {
  const { client } = fixture()
  const explorer = createCodeExplorer(client)
  const [hidden, setHidden] = createSignal(false)
  const view = await testRender(
    () => (
      <App
        data={githubDataFixture}
        operations={repositoryOperationsFixture}
        code={explorer}
        config={{ ...defaultConfig, compactHeader }}
        tabBarHidden={hidden()}
        onToggleTabBar={() => setHidden(!hidden())}
      />
    ),
    { width: 120, height: 24 },
  )
  const rows = () => view.captureCharFrame().split("\n")
  try {
    await view.flush()
    view.mockInput.pressTab()
    view.mockInput.pressKey("j")
    view.mockInput.pressEnter()
    await view.flush()
    const headingRow = compactHeader ? 2 : 6
    expect(rows()[headingRow]).toContain("/main.ts")
    expect(rows()[headingRow]).toContain("main ▾")

    view.mockInput.pressKey("M")
    await view.flush()
    expect(rows()[0]!.trim()).toBe("")
    expect(rows()[1]).toContain("/main.ts")
    expect(rows()[1]).toContain("main ▾")

    view.mockInput.pressKey("M")
    await view.flush()
    expect(rows()[headingRow]).toContain("/main.ts")
  } finally {
    view.renderer.destroy()
  }
})

test("the file header returns to its tree row and clone works from either pane", async () => {
  const { client } = fixture()
  const explorer = createCodeExplorer(client)
  const view = await testRender(
    () => (
      <App
        data={githubDataFixture}
        operations={repositoryOperationsFixture}
        code={explorer}
        cwd="/tmp"
        onRunCommand={async () => {
          throw new Error("clone was not confirmed")
        }}
      />
    ),
    { width: 71, height: 24 },
  )
  try {
    await view.flush()
    view.mockInput.pressTab()
    view.mockInput.pressKey("j")
    view.mockInput.pressEnter()
    await view.flush()
    const rows = view.captureCharFrame().split("\n")
    const y = rows.findIndex((row) => row.includes("/main.ts"))
    expect(rows[y]).not.toContain("main ▾")
    expect(rows[y + 1]).toContain("────")
    view.mockInput.pressKey("x")
    await view.flush()
    expect(view.captureCharFrame()).not.toContain(`Clone ${repo.nameWithOwner}?`)
    view.mockInput.pressKey("a")
    await view.flush()
    const spans = view.captureSpans().lines.flatMap((line) => line.spans)
    const title = spans.find((span) => span.text.includes("Repository actions"))!
    const selected = spans.find((span) => span.text.includes("› Clone repository"))!
    expect(selected.bg).not.toEqual(title.bg)
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toContain(`Clone ${repo.nameWithOwner}?`)
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await view.flush()
    await view.mockMouse.click(rows[y]!.indexOf("main.ts") + 2, y)
    await view.flush()
    expect(view.captureCharFrame()).toContain("docs/")
    expect(explorer.state().selected).toBe("main.ts")
    view.mockInput.pressKey("a")
    await view.flush()
    expect(view.captureCharFrame()).toContain("Repository actions")
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toContain(`Clone ${repo.nameWithOwner}?`)
  } finally {
    view.renderer.destroy()
  }
})

test("Code actions toggle the viewer's star using keyboard and mouse, and retry a failed status check", async () => {
  const [star, setStar] = createSignal<ResourceState<boolean>>()
  const explorer = createCodeExplorer(fixture().client)
  let reads = 0
  let writes = 0
  const view = await testRender(
    () => (
      <App
        data={githubDataFixture}
        operations={repositoryOperationsFixture}
        code={explorer}
        localRepository={{ directory: "/tmp", repository: githubDataFixture.repo.nameWithOwner }}
        cwd="/tmp"
        onRunCommand={async () => {
          throw new Error("Clone unavailable for local repository")
        }}
        repositoryStar={{
          state: star,
          async load() {
            if (++reads === 1) setStar({ status: "error", phase: "load", message: "Could not connect to GitHub." })
            else setStar({ status: "ready", value: false })
          },
          async toggle() {
            writes++
            setStar({ status: "ready", value: !star()?.value })
          },
        }}
      />
    ),
    { width: 100, height: 26 },
  )
  try {
    await view.flush()
    expect(reads).toBe(0)
    view.mockInput.pressKey("a")
    await view.flush()
    const menu = view.captureCharFrame()
    expect(menu).toContain("Repository actions")
    expect(menu).toContain("Retry star status")
    expect(menu).toContain("Could not connect to GitHub.")
    expect(menu).not.toContain("Clone repository")
    expect(menu).not.toContain("Open on GitHub")
    expect(menu).not.toContain("Copy repository URL")
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toContain("Star repository")
    expect(writes).toBe(0)
    await clickControl(view, "repository-menu-star")
    expect(view.captureCharFrame()).toContain("Unstar repository")
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toContain("Star repository")
    expect(writes).toBe(2)
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await view.flush()
    expect(view.captureCharFrame()).not.toContain("Repository actions")
  } finally {
    view.renderer.destroy()
  }
})

test("refresh preserves the preview and tree, updates changed blobs, and drops deleted paths", async () => {
  const { client, requests, responses } = fixture()
  const explorer = createCodeExplorer(client)
  const endpoint = `/commits?per_page=1&sha=${repo.defaultBranch}`
  await explorer.ensure(repo, repo.defaultBranch)
  const docs = explorer.state().directory.value!.entries[0]!
  await explorer.open(docs)
  await explorer.open(explorer.state().expanded.get("docs")!.value!.entries[0]!)
  const before = explorer.state()
  const count = requests.length
  await explorer.refresh()
  expect(explorer.state()).toBe(before)
  expect(requests.slice(count)).toEqual([endpoint])
  responses[endpoint] = new Error("offline")
  await explorer.refresh()
  expect(explorer.state().file?.resource).toMatchObject({ status: "error", value: before.file!.resource.value })
  const nextRoot = "1".repeat(40),
    nextDocs = "2".repeat(40)
  responses[endpoint] = head(other, nextRoot)
  responses[`/git/trees/${nextRoot}`] = tree(nextRoot, [item("docs", nextDocs, "tree", "040000")])
  responses[`/git/trees/${nextDocs}`] = tree(nextDocs, [item("README.md", source)])
  await explorer.refresh()
  expect(explorer.state().selected).toBe("docs/README.md")
  expect(explorer.state().file?.resource).toEqual({ status: "ready", value: { kind: "text", text: program } })
  expect(explorer.state().expanded.has("docs")).toBe(true)
  await explorer.open(explorer.state().directory.value!.entries[0]!)
  responses[endpoint] = head(commit, root)
  await explorer.refresh()
  expect(explorer.state().expanded.size).toBe(0)
  expect(explorer.state().selected).toBe("docs")
  expect(explorer.state().file?.resource.value).toEqual({ kind: "text", text: markdown })
  responses[endpoint] = head(other, nested)
  await explorer.refresh()
  expect(explorer.state().file).toBeUndefined()
})

test("a late refresh doesn't reopen a preview after navigating away", async () => {
  const { client, responses } = fixture()
  const explorer = createCodeExplorer(client)
  await explorer.ensure(repo, repo.defaultBranch)
  await explorer.open(explorer.state().directory.value!.entries[1]!)
  const pending = Promise.withResolvers<unknown>()
  responses[`/commits?per_page=1&sha=${repo.defaultBranch}`] = pending.promise
  const refresh = explorer.refresh()
  explorer.root()
  pending.resolve(head(other, nested))
  await refresh
  expect(explorer.state().file).toBeUndefined()
  expect(explorer.state().snapshot?.commit).toBe(commit)
})

test("refresh in Files shows progress and accepts a new tree after moving the cursor", async () => {
  const { client, responses, requests } = fixture()
  const explorer = createCodeExplorer(client)
  const view = await testRender(() => <App data={githubDataFixture} operations={repositoryOperationsFixture} code={explorer} />, {
    width: 71,
    height: 24,
  })
  const endpoint = `/commits?per_page=1&sha=${repo.defaultBranch}`
  try {
    await view.flush()
    view.mockInput.pressTab()
    await view.flush()
    const pending = Promise.withResolvers<unknown>()
    responses[endpoint] = pending.promise
    responses[`/git/trees/${other}`] = tree(other, [item("main.ts", source), item("new.ts", source)])
    const count = requests.length
    view.mockInput.pressKey("r")
    view.mockInput.pressKey("j")
    view.mockInput.pressKey("r")
    await Bun.sleep(240)
    await view.flush()
    expect(view.captureCharFrame()).toContain("Refreshing")
    expect(requests.slice(count)).toEqual([endpoint])
    pending.resolve(head(other, other))
    await view.flush()
    expect(view.captureCharFrame()).toContain("new.ts")
    expect(view.captureCharFrame()).not.toContain("Refreshing")
    expect(explorer.state().selected).toBe("main.ts")
  } finally {
    view.renderer.destroy()
  }
})

test("Code searches only the focused pane even when both panes are visible", async () => {
  const { client } = fixture({
    [`/git/trees/${root}`]: tree(root, [item("main.ts", source), item("sidebar-only.txt", other)]),
    [`/git/blobs/${source}`]: blob(source, 'const first = "preview-only"\nconst second = "preview-only"'),
  })
  const explorer = createCodeExplorer(client)
  const view = await testRender(
    () => <App data={githubDataFixture} operations={repositoryOperationsFixture} code={explorer} initialPage="code" />,
    { width: 110, height: 28 },
  )
  const key = async (key: string) => {
    if (key === "enter") view.mockInput.pressEnter()
    else if (key === "tab") view.mockInput.pressTab()
    else if (key === "escape") {
      view.mockInput.pressEscape()
      await Bun.sleep(25)
    } else view.mockInput.pressKey(key)
    await view.flush()
  }
  const footer = () => view.captureCharFrame().trimEnd().split("\n").at(-1)!
  const search = async (query: string) => {
    await key("/")
    await view.mockInput.typeText(query)
    await key("enter")
  }
  try {
    await view.flush()
    await search("sidebar-only")
    expect(footer()).toContain("No matches")
    await key("escape")
    await key("tab")
    await key("enter")
    await view.waitForFrame((frame) => frame.includes("preview-only"))
    expect(view.captureCharFrame()).toContain("sidebar-only.txt")

    await search("main.ts")
    expect(footer()).toContain("No matches")
    await key("escape")
    await search("preview-only")
    expect(footer()).toContain("1/2")
    await key("n")
    expect(footer()).toContain("2/2")

    await key("tab")
    expect(footer()).not.toContain("preview-only")
    await key("k")
    await search("preview-only")
    expect(footer()).toContain("No matches")
    await key("escape")
    await search("sidebar-only")
    expect(footer()).toContain("1/1")
    expect(explorer.state().selected).toBe("sidebar-only.txt")
    expect(explorer.state().file?.entry.path).toBe("main.ts")

    await key("tab")
    expect(footer()).toContain("/ preview-only")
    expect(footer()).toContain("2/2")
  } finally {
    view.renderer.destroy()
  }
})

test("a long code tree windows its rows but still searches offscreen paths", async () => {
  const names = Array.from({ length: 530 }, (_, i) => `dir-${String(i).padStart(4, "0")}`)
  const { client } = fixture({
    [`/git/trees/${root}`]: tree(
      root,
      names.map((name) => item(name, nested, "tree", "040000")),
    ),
  })
  const explorer = createCodeExplorer(client)
  const view = await testRender(
    () => <App data={githubDataFixture} operations={repositoryOperationsFixture} code={explorer} initialPage="code" />,
    { width: 110, height: 26 },
  )
  const find = (node: Renderable): ScrollBoxRenderable | undefined =>
    node instanceof ScrollBoxRenderable ? node : node.getChildren().map(find).find(Boolean)
  const rows = () =>
    find(view.renderer.root.findDescendantById("code-directory")!)!
      .content.getChildren()
      .filter((row) => row.getChildren().length).length
  try {
    await view.flush()
    view.mockInput.pressTab()
    await view.flush()
    expect(rows()).toBeLessThan(90)
    view.mockInput.pressKey("G")
    await view.flush()
    expect(view.captureCharFrame()).toContain("dir-0529/")
    expect(rows()).toBeLessThan(90)
    view.mockInput.pressKey("/")
    await view.flush()
    await view.mockInput.typeText("dir-0007")
    await view.flush()
    expect(rows()).toBe(530)
    expect(view.captureCharFrame()).toContain("1/1")
  } finally {
    view.renderer.destroy()
  }
})
