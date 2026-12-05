import { expect, test } from "bun:test"
import { CodeRenderable, type Renderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { codeUrl, createCodeExplorer } from "../src/code-explorer"
import { defaultConfig } from "../src/config"
import { CODE_PREVIEW_BYTES, createGitHubCode } from "../src/github/code"
import { GitHubApiError, type GitHubTransport } from "../src/github/transport"
import { App } from "../src/ui/app"
import { githubDataFixture, repositoryOperationsFixture } from "./fixtures/github-data"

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
  return { client: createGitHubCode(transport), requests }
}

test("opens only requested trees and files, reuses immutable objects, and restores selection on Back", async () => {
  const { client, requests } = fixture()
  const explorer = createCodeExplorer(client)
  await explorer.ensure(repo, repo.defaultBranch)
  expect(requests).toEqual([`/commits?per_page=1&sha=${repo.defaultBranch}`, `/git/trees/${root}`])
  await explorer.open(explorer.state().directory.value!.entries[0]!)
  expect(requests.at(-1)).toBe(`/git/trees/${nested}`)
  await explorer.open(explorer.state().directory.value!.entries[0]!)
  expect(explorer.state().file?.resource.value).toEqual({ kind: "text", text: markdown })
  expect(codeUrl(repo, explorer.state())).toBe(`${repo.url}/blob/${commit}/docs/README.md`)
  await explorer.back()
  expect(explorer.state().folders.at(-1)?.selected).toBe("README.md")
  await explorer.back()
  expect(explorer.state().folders.at(-1)?.selected).toBe("docs")
  expect(requests).toHaveLength(4)
  await explorer.ensure(repo, "feat/docs")
  expect(codeUrl(repo, explorer.state())).toBe(`${repo.url}/tree/${other}`)
  expect(requests).toHaveLength(5)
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

const codeBlocks = (node: Renderable): CodeRenderable[] => [
  ...(node instanceof CodeRenderable ? [node] : []),
  ...node.getChildren().flatMap(codeBlocks),
]

for (const width of [72, 120]) {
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
      const branchRow = () =>
        view
          .captureCharFrame()
          .split("\n")
          .find((row) => row.includes("main ▾"))
          ?.trimEnd()
      expect(view.captureCharFrame()).toContain("docs/")
      expect(branchRow()).toEndWith("main ▾")
      await press("enter")
      expect(branchRow()).toEndWith("/docs")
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
      ).toBe(width >= 100)
      await press("escape")
      expect(explorer.state().folders.at(-1)?.selected).toBe("README.md")
      await press("escape")
      expect(explorer.state().folders.at(-1)?.selected).toBe("docs")
      await press("j")
      await press("enter")
      expect(view.captureCharFrame()).toMatch(/1\s+const explorerValue = 42/)
      await press("w") // Keep physical line heights stable while the sidebar resizes the preview.
      await press("G")
      expect(view.captureCharFrame()).toContain("// source row 59")
      await press("tab")
      expect(view.captureCharFrame()).not.toContain("Switch branch")
      expect(view.captureCharFrame().includes("// source row 59")).toBe(width >= 100)
      await press("s") // Hide the file list and focus the previously scrolled preview.
      expect(view.captureCharFrame()).toContain("// source row 59")
      expect(view.captureCharFrame()).not.toContain("docs/")
      expect(explorer.state().folders.at(-1)?.selected).toBe("main.ts")
      await press("s")
      expect(view.captureCharFrame()).toContain("docs/")
      await press("k")
      expect(explorer.state().folders.at(-1)?.selected).toBe("docs")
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
      view.mockInput.pressArrow("right", { shift: true })
      await view.flush()
      expect(code.scrollX).toBe(0)
      await press("l")
      expect(code.scrollX).toBeGreaterThan(0)
      await press("h")
      expect(code.scrollX).toBe(0)
      for (let i = 0; i < 16; i++) view.mockInput.pressKey("l")
      await view.flush()
      expect(view.captureCharFrame()).toContain("wrapEnd")
      await press("w")
      expect(view.captureCharFrame()).toMatch(/1\s+const explorerValue = 42/)
      expect(view.captureCharFrame()).toContain("wrapEnd")
      expect(explorer.state().folders.at(-1)?.selected).toBe("docs")
      await press("l") // Even a wrapped preview owns h/l.
      expect(view.captureCharFrame()).toContain("wrapEnd")
      view.mockInput.pressArrow("right")
      await view.flush()
      expect(view.captureCharFrame()).not.toContain("wrapEnd")
      view.mockInput.pressArrow("left")
      await view.flush()
      expect(view.captureCharFrame()).toContain("wrapEnd")
      await press("tab")
      await press("l") // The file list retains the normal tab-navigation aliases.
      expect(view.captureCharFrame()).not.toContain("/main.ts")
      await press("h")
      expect(view.captureCharFrame()).toContain("/main.ts")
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
    view.mockInput.pressEnter()
    await view.flush()
    expect(explorer.state().folders).toHaveLength(2)
    view.mockInput.pressKey("B")
    await view.flush()
    expect(view.captureCharFrame()).toContain("feat/docs")
    view.mockInput.pressArrow("down")
    view.mockInput.pressEnter()
    await view.flush()
    expect(branch()).toBe("feat/docs")
    expect(explorer.state().snapshot?.commit).toBe(other)
    expect(explorer.state().folders).toHaveLength(1)
    expect(requests.filter((path) => path === `/git/trees/${nested}`)).toHaveLength(1)
  } finally {
    view.renderer.destroy()
  }
})

for (const width of [72, 120]) {
  test(`Code is the repository home with an inline root preview at ${width} columns`, async () => {
    const { client, requests } = fixture()
    const explorer = createCodeExplorer(client)
    const data = structuredClone(githubDataFixture)
    data.repo.description = "The repository description"
    data.documents.value![0]!.resource = { status: "ready", value: "# Repository guide\n\nStart here." }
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
      expect(view.captureCharFrame()).toContain("main.ts")
      expect(view.captureCharFrame().includes("The repository description")).toBe(width >= 100)
      const rows = () => view.captureCharFrame().split("\n")
      const branchRow = rows().findIndex((row) => row.includes("main ▾"))
      expect(branchRow).toBeGreaterThanOrEqual(0)
      const divider = branchRow + 1
      expect(rows()[divider]).toContain("──────")
      expect(rows()[divider + 1]).toContain("docs/")
      if (width >= 100) expect(rows()[divider + 2]).toContain("The repository description")
      expect(view.renderer.root.findDescendantById("overview-about-sidebar")).toBeUndefined()
      view.mockInput.pressKey("s")
      await settle()
      expect(view.captureCharFrame()).not.toContain("main.ts")
      expect(rows()[divider + 1]!.trim()).toBe("")
      expect(rows()[divider + 2]).toContain("The repository description")
      expect(view.captureCharFrame()).toContain("Repository guide")
      view.mockInput.pressKey("s")
      await settle()
      expect(view.captureCharFrame()).toContain("main.ts")
      expect(view.captureCharFrame().trimEnd().split("\n").at(-1)).toContain("f focus")
      view.mockInput.pressKey("f")
      await settle()
      expect(view.captureCharFrame()).toContain("The repository description")
      expect(view.captureCharFrame()).toContain("Repository guide")
      expect(view.captureCharFrame().includes("main.ts")).toBe(width >= 100)
      expect(view.captureCharFrame()).not.toContain("Code of conduct")
      expect(view.captureCharFrame().trimEnd().split("\n").at(-1)).toContain("f focus")
      view.mockInput.pressKey("f")
      await settle()
      view.mockInput.pressKey("j")
      view.mockInput.pressEnter()
      await settle()
      expect(view.captureCharFrame()).toContain("const explorerValue")
      expect(view.captureCharFrame()).not.toContain("The repository description")
      view.mockInput.pressEscape()
      await Bun.sleep(30)
      await settle()
      expect(explorer.state().folders[0]?.selected).toBe("main.ts")
      if (width < 100) {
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
    expect(frame).not.toContain("main.ts")
  } finally {
    view.renderer.destroy()
  }
})

for (const width of [72, 120]) {
  test(`F filters the current directory without refetching or closing the preview at ${width} columns`, async () => {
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
      else if (key === "esc") {
        view.mockInput.pressEscape()
        await Bun.sleep(30)
      } else view.mockInput.pressKey(key)
      await view.flush()
    }
    try {
      await view.flush()
      await press("j")
      await press("enter")
      const opened = explorer.state().file
      expect(opened?.entry.name).toBe("main.ts")
      if (width >= 100) await press("s")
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
      expect(explorer.state().folders.at(-1)?.selected).toBe("main.ts")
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
      expect(explorer.state().folders.at(-1)?.name).toBe("docs")
    } finally {
      view.renderer.destroy()
    }
  })
}
