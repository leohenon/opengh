import { afterEach, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import type { CommitSummary } from "../src/models"
import type { CommitDetailState } from "../src/repository-state"
import { defaultConfig } from "../src/config"
import { App } from "../src/ui/app"
import { IconProvider } from "../src/ui/icon-style"
import { CommitScreen } from "../src/ui/pages/commit"
import { CommitsScreen } from "../src/ui/pages/commits"
import { ThemeProvider } from "../src/ui/theme"
import { commitDetailFixture, githubDataFixture, repositoryOperationsFixture } from "./fixtures/github-data"

const active: Array<{ renderer: { destroy(): void; isDestroyed: boolean } }> = []
afterEach(() => {
  for (const view of active.splice(0)) if (!view.renderer.isDestroyed) view.renderer.destroy()
})

test("the commits list shows CI results, keeps them on narrow screens, and updates them on refresh", async () => {
  const [commits, setCommits] = createSignal<CommitSummary[]>([
    { ...commitDetailFixture, sha: "a".repeat(40), message: "Passed commit", checks: { state: "success", passed: 3, total: 3 } },
    { ...commitDetailFixture, sha: "b".repeat(40), message: "Failed commit", checks: { state: "failure", passed: 1, total: 3 } },
    { ...commitDetailFixture, sha: "c".repeat(40), message: "Running commit", checks: { state: "pending", passed: 2, total: 3 } },
    { ...commitDetailFixture, sha: "d".repeat(40), message: "Unavailable commit", checks: { state: "unavailable" } },
    { ...commitDetailFixture, sha: "e".repeat(40), message: "No CI commit", checks: undefined },
  ])
  const [iconStyle, setIconStyle] = createSignal<"unicode" | "none">("unicode")
  const view = await testRender(
    () => (
      <IconProvider style={iconStyle()}>
        <CommitsScreen
          commits={{ status: "ready", value: { items: commits(), page: 1, hasMore: false } }}
          commitCount={{ status: "ready", value: commits().length }}
          currentBranch="main"
          active={false}
          interactive={false}
          showScrollbar={false}
        />
      </IconProvider>
    ),
    { width: 85, height: 22 },
  )
  active.push(view)
  await view.flush()
  const frame = view.captureCharFrame()
  expect(frame).toContain("Passed commit ✓ 3/3")
  expect(frame).toContain("Failed commit × 1/3")
  expect(frame).toContain("Running commit ◷ 2/3")
  expect(frame).toContain("Unavailable commit ? CI")
  expect(frame).toMatch(/No CI commit +\n/)
  expect(frame).toContain("ccccccc")

  setIconStyle("none")
  view.resize(45, 22)
  setCommits((items) =>
    items.map((item) => (item.sha.startsWith("c") ? { ...item, checks: { state: "success", passed: 3, total: 3 } } : item)),
  )
  await view.flush()
  expect(view.captureCharFrame()).toContain("Running commit passed 3/3")
  expect(view.captureCharFrame()).not.toContain("ccccccc")

  setCommits(([first, ...rest]) => [{ ...first!, message: `Long commit ${"subject ".repeat(15)}OFFSCREEN_END` }, ...rest])
  await view.flush()
  const narrow = view.captureCharFrame()
  expect(narrow).toMatch(/Long commit .*\.\.\. passed 3\/3/)
  expect(narrow).not.toContain("OFFSCREEN_END")
})

test("abbreviated startup commits copy the resolved full SHA through remapped bindings", async () => {
  const sha = commitDetailFixture.sha.slice(0, 7)
  const [detail, setDetail] = createSignal<CommitDetailState>()
  const loads: string[] = []
  const copies: string[] = []
  const view = await testRender(
    () => (
      <App
        initialNavigation={{ detail: { kind: "commit", sha } }}
        config={{ ...defaultConfig, keybindings: { "item.copy": ["f6"] } }}
        data={githubDataFixture}
        operations={repositoryOperationsFixture}
        commitDetail={detail()}
        onLoadCommit={async (requested) => {
          loads.push(requested)
          setDetail({ sha: requested, resource: { status: "ready", value: commitDetailFixture } })
        }}
        onCopyToClipboard={async (value) => {
          copies.push(value)
          return true
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  active.push(view)
  await view.flush()
  expect(view.captureCharFrame()).toContain("Files changed")
  view.mockInput.pressKey("y")
  expect(copies).toEqual([])
  view.mockInput.pressKey("F6")
  await Bun.sleep(0)
  await view.flush()
  expect(loads).toEqual([sha])
  expect(copies).toEqual([commitDetailFixture.sha])
})

test("commit tabs retain detail state and Escape restores the list after resizing", async () => {
  const commits = Array.from({ length: 35 }, (_, index) => ({
    ...commitDetailFixture,
    sha: index.toString(16).padStart(40, "0"),
    message: `Commit ${index}`,
  }))
  const files = Array.from({ length: 30 }, (_, index) => ({
    path: `src/module-${index}.ts`,
    status: "modified",
    additions: 1,
    deletions: 0,
  }))
  const [detail, setDetail] = createSignal<CommitDetailState>()
  const opened: string[] = []
  let refreshes = 0
  let moreFiles = 0
  const copies: string[] = []
  const view = await testRender(
    () => (
      <App
        config={{ ...defaultConfig, showStatusBarHints: true }}
        data={{ ...githubDataFixture, commits: { status: "ready", value: { items: commits, page: 1, hasMore: false } } }}
        operations={repositoryOperationsFixture}
        commitDetail={detail()}
        onLoadCommit={async (sha) => {
          opened.push(sha)
          const commit = commits.find((item) => item.sha === sha)!
          setDetail({
            sha,
            resource: {
              status: "ready",
              value: {
                ...commit,
                fullMessage: `${commit.message}\n\nA full commit message body.`,
                files: { items: files, page: 1, hasMore: false },
              },
            },
          })
        }}
        onCloseCommit={() => setDetail(undefined)}
        onRefresh={() => {
          refreshes++
        }}
        onLoadMoreCommitFiles={async () => {
          moreFiles++
        }}
      />
    ),
    { width: 120, height: 28 },
  )
  active.push(view)
  view.renderer.copyToClipboardOSC52 = (value) => {
    copies.push(value)
    return true
  }
  await view.flush()
  view.mockInput.pressKey("2")
  await view.flush()
  for (let i = 0; i < 18; i++) view.mockInput.pressKey("j")
  await view.flush()
  const listFrame = view.captureCharFrame()

  view.mockInput.pressEnter()
  await view.flush()
  expect(opened).toEqual([commits[18]!.sha])
  expect(view.captureCharFrame()).toContain("A full commit message body.")
  expect(view.captureCharFrame()).toContain("max authored")
  expect(view.captureCharFrame()).not.toContain("2026-04-14 06:41:00 UTC")
  expect(view.captureCharFrame()).toContain("Committer web-flow")
  expect(view.captureCharFrame()).toContain("Files changed · 30 files")

  view.mockInput.pressKey("G")
  await view.flush()
  expect(view.captureCharFrame()).toContain("src/module-29.ts")
  expect(view.captureCharFrame()).not.toContain("Commit 18")
  view.mockInput.pressKey("?")
  view.mockInput.pressKey("g")
  view.mockInput.pressEscape()
  await Bun.sleep(30)
  await view.flush()
  expect(view.captureCharFrame()).toContain("src/module-29.ts")
  view.mockInput.pressTab()
  await view.flush()
  expect(view.captureCharFrame()).not.toContain("Switch branch")

  view.resize(40, 22)
  view.mockInput.pressKey("g")
  await view.flush()
  // The narrow footer keeps whole hints in priority order; refresh now precedes GitHub and copy.
  expect(view.captureCharFrame()).toContain("esc back · D diff · r refresh")
  expect(view.captureCharFrame()).not.toContain("o Git")
  expect(view.captureCharFrame()).not.toContain("y cop")
  expect(view.captureCharFrame()).toContain("Commit 18")
  view.resize(120, 28)
  await view.flush()
  view.mockInput.pressEscape()
  await Bun.sleep(30)
  await view.flush()
  expect(view.captureCharFrame()).toBe(listFrame)
  view.mockInput.pressEnter()
  await view.flush()
  expect(opened).toEqual([commits[18]!.sha, commits[18]!.sha])
  view.mockInput.pressKey("G")
  await view.flush()
  const detailFrame = view.captureCharFrame()
  const retained = detail()
  view.mockInput.pressKey("4")
  await view.flush()
  expect(view.captureCharFrame()).toContain("Open (24)")
  expect(view.captureCharFrame()).not.toContain("o GitHub · y copy SHA")
  expect(view.captureCharFrame()).not.toContain("src/module-29.ts")
  view.mockInput.pressKey("g")
  view.mockInput.pressKey("y")
  view.mockInput.pressEnter()
  view.mockInput.pressKey("r")
  view.mockInput.pressEscape()
  await Bun.sleep(30)
  await view.flush()
  expect(detail()).toBe(retained)
  expect(refreshes).toBe(0) // The active PR detail owns refresh; it must not refresh the hidden commit/repository.
  expect(copies).toEqual([`${githubDataFixture.repo.url}/pull/421`])
  expect(moreFiles).toBe(0)
  view.mockInput.pressKey("2")
  await view.flush()
  expect(view.captureCharFrame()).toBe(detailFrame)
  expect(opened).toHaveLength(2)
  view.mockInput.pressEscape()
  await Bun.sleep(30)
  await view.flush()
  expect(detail()).toBeUndefined()
  expect(view.captureCharFrame()).toBe(listFrame)
})

test("overview, commit, and PR shortcuts open GitHub and copy the active URL or SHA", async () => {
  const sha = commitDetailFixture.sha
  const [detail, setDetail] = createSignal<CommitDetailState>()
  let loads = 0
  let more = 0
  let browserSha: string | number | undefined = ""
  let browserFails = false
  let copiedSha = ""
  let nativeClipboard = true
  let copyFails = false
  let terminalCopies = 0
  const view = await testRender(
    () => (
      <App
        config={{ ...defaultConfig, showStatusBarHints: true }}
        data={githubDataFixture}
        operations={repositoryOperationsFixture}
        commitDetail={detail()}
        onLoadCommit={async () => {
          loads++
          setDetail({
            sha,
            resource:
              loads === 1
                ? { status: "loading", phase: "load" }
                : { status: "ready", value: { ...commitDetailFixture, files: { ...commitDetailFixture.files, hasMore: true } } },
          })
        }}
        onLoadMoreCommitFiles={async () => {
          more++
        }}
        onOpenInBrowser={async (value) => {
          if (browserFails) throw new Error("Browser unavailable")
          browserSha = value
        }}
        onCloseCommit={() => setDetail(undefined)}
        onCopyToClipboard={async (value) => {
          if (copyFails) throw new Error("Native clipboard unavailable")
          if (!nativeClipboard) return false
          copiedSha = value
          return true
        }}
      />
    ),
    { width: 100, height: 28 },
  )
  active.push(view)
  view.renderer.copyToClipboardOSC52 = (value) => {
    terminalCopies++
    copiedSha = value
    return true
  }
  await view.flush()
  view.mockInput.pressKey("y")
  await view.flush()
  expect(copiedSha).toBe(githubDataFixture.repo.url)
  expect(view.captureCharFrame()).toContain("URL copied to clipboard")
  expect(terminalCopies).toBe(0)
  view.mockInput.pressKey("o")
  await view.flush()
  expect(browserSha).toBeUndefined()
  expect(view.captureCharFrame()).toContain("1 Overview")
  expect(view.captureCharFrame()).toContain("Opened on GitHub")

  view.mockInput.pressKey("2")
  await view.flush()
  expect(view.captureCharFrame()).toContain("enter open · B branch · D diff · r refresh · / search · ? help · o GitHub · y copy SHA")
  expect(view.captureCharFrame()).toContain("? help")
  view.mockInput.pressKey("j")
  view.mockInput.pressKey("y")
  await view.flush()
  expect(copiedSha).toBe(githubDataFixture.commits.value!.items[1]!.sha)
  expect(view.captureCharFrame()).toContain("SHA copied to clipboard")
  view.mockInput.pressKey("o")
  await view.flush()
  expect(browserSha).toBe(githubDataFixture.commits.value!.items[1]!.sha)
  expect(loads).toBe(0)
  expect(detail()).toBeUndefined()
  expect(view.captureCharFrame()).toContain("4 commits")
  expect(view.captureCharFrame()).toContain("Opened on GitHub")
  browserFails = true
  view.mockInput.pressKey("o")
  await view.flush()
  expect(view.captureCharFrame()).toContain("Browser unavailable")
  browserFails = false
  browserSha = ""
  copiedSha = ""
  view.mockInput.pressKey("?")
  view.mockInput.pressKey("o")
  view.mockInput.pressKey("y")
  await view.flush()
  expect(browserSha).toBe("")
  expect(copiedSha).toBe("")
  view.mockInput.pressEscape()
  await Bun.sleep(30)
  view.mockInput.pressKey("4")
  view.mockInput.pressKey("o")
  view.mockInput.pressKey("y")
  await view.flush()
  expect<string | number | undefined>(browserSha).toBe(421)
  expect(copiedSha).toBe(`${githubDataFixture.repo.url}/pull/421`)
  view.mockInput.pressKey("2")
  view.mockInput.pressKey("g")
  view.mockInput.pressEnter()
  await Bun.sleep(210)
  await view.flush()
  expect(view.captureCharFrame()).toContain("Loading")
  // Only hints usable without a loaded commit stay visible during the first load.
  expect(view.captureCharFrame()).toContain("esc back · / search · ? help")
  expect(view.captureCharFrame()).not.toContain("o GitHub")
  setDetail({ sha, resource: { status: "error", phase: "load", message: "Commit unavailable" } })
  await view.flush()
  expect(view.captureCharFrame()).toContain("Commit unavailable")
  expect(view.captureCharFrame()).not.toContain("r to retry")
  expect(view.captureCharFrame()).toContain("r retry")
  view.mockInput.pressKey("r")
  await view.flush()
  expect(loads).toBe(2)
  expect(view.captureCharFrame()).toContain("2 files loaded")
  expect(view.captureCharFrame()).toContain("test/keys.test.ts → test/input.test.ts")
  expect(view.captureCharFrame()).toContain("+18")
  expect(view.captureCharFrame()).toContain("−7")
  view.mockInput.pressEnter()
  expect(more).toBe(1)

  view.mockInput.pressKey("y")
  await view.flush()
  expect(copiedSha).toBe(sha)
  expect(view.captureCharFrame()).toContain("SHA copied to clipboard")
  view.mockInput.pressKey("o")
  await view.flush()
  expect(browserSha).toBe(sha)
  expect(view.captureCharFrame()).toContain("Opened on GitHub")
  browserFails = true
  view.mockInput.pressKey("o")
  await view.flush()
  expect(view.captureCharFrame()).toContain("Browser unavailable")

  copyFails = true
  view.mockInput.pressKey("y")
  await view.flush()
  expect(view.captureCharFrame()).toContain("SHA sent to terminal")
  expect(terminalCopies).toBe(1) // Native errors also fall back to OSC 52.
  copyFails = false
  nativeClipboard = false
  view.mockInput.pressKey("y")
  await view.flush()
  expect(terminalCopies).toBe(2)
  expect(copiedSha).toBe(sha)
  expect(view.captureCharFrame()).toContain("SHA sent to terminal")
  expect(view.captureCharFrame()).not.toContain("copied to clipboard")
  view.renderer.copyToClipboardOSC52 = () => false
  view.mockInput.pressKey("y")
  await view.flush()
  expect(view.captureCharFrame()).toContain("Could not copy SHA")
})

test("changed files stack long renames and break long paths only after a slash", async () => {
  const files = [
    { path: "test/input.test.ts", previousPath: "test/keys.test.ts", status: "renamed", additions: 6, deletions: 2 },
    {
      path: "test/e2e/externals-transitive/externals-transitive-dep-a/index.js",
      previousPath: "test/e2e/externals-transitive/dep-a/index.js",
      status: "renamed",
      additions: 0,
      deletions: 0,
    },
    {
      path: "packages/next/src/server/route-modules/app-page/vendored/contexts/a-very-long-directory-name/another-long-directory/entrypoints-with-long-name.production.min.js",
      status: "added",
      additions: 120,
      deletions: 0,
    },
  ]
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <CommitScreen
          sha={commitDetailFixture.sha}
          repositoryUrl="https://github.com/anomalyco/opentui"
          resource={{ status: "ready", value: { ...commitDetailFixture, files: { items: files, page: 1, hasMore: false } } }}
          interactive={false}
          showScrollbar={false}
        />
      </ThemeProvider>
    ),
    { width: 164, height: 24 },
  )
  active.push(view)
  const rows = async () => {
    await view.renderOnce()
    await view.flush()
    return view
      .captureCharFrame()
      .split("\n")
      .map((row) => row.trim().replace(/\s{2,}/g, "  "))
  }
  expect(await rows()).toEqual(
    expect.arrayContaining([
      "renamed  test/keys.test.ts → test/input.test.ts  +6  −2",
      "renamed  test/e2e/externals-transitive/dep-a/index.js",
      "→ test/e2e/externals-transitive/externals-transitive-dep-a/index.js",
      "added  packages/next/src/server/route-modules/app-page/vendored/contexts/a-very-long-directory-name/  +120",
      "another-long-directory/entrypoints-with-long-name.production.min.js",
    ]),
  )
  expect(view.captureCharFrame()).not.toMatch(/[\ufdd0-\ufdef\ufffd]/)
  const arrow = view
    .captureCharFrame()
    .split("\n")
    .find((row) => row.includes("→ test/e2e"))!
  expect(view.renderer.getLinkAt(arrow.indexOf("externals-transitive-dep-a"), view.captureCharFrame().split("\n").indexOf(arrow))).toBe(
    `https://github.com/anomalyco/opentui/blob/${commitDetailFixture.sha}/test/e2e/externals-transitive/externals-transitive-dep-a/index.js`,
  )
  view.resize(70, 24)
  expect(await rows()).toEqual(
    expect.arrayContaining([
      "renamed  test/keys.test.ts → test/input.test.ts  +6  −2",
      "renamed  test/e2e/externals-transitive/dep-a/index.js",
      "→ test/e2e/externals-transitive/",
      "externals-transitive-dep-a/index.js",
      "added  packages/next/src/server/route-modules/  +120",
      "entrypoints-with-long-name.production.min.js",
    ]),
  )
  view.resize(50, 24)
  expect(await rows()).toEqual(expect.arrayContaining(["R test/keys.test.ts  +6  −2", "→ test/input.test.ts"]))
})

test("commit messages written in Markdown render and reflow, and plain messages stay as written", async () => {
  const markdown = [
    "docs: clarify Suspense placement",
    "",
    "### What?",
    "",
    "Clarify when a shared session promise needs Suspense in the",
    "Authentication with Cache Components guide. A layout can call",
    "`getCurrentUser()` and forward the promise without awaiting it. The",
    "boundary goes around the UI that waits for the user. See #95802.",
    "",
    "- Confirmed that every code block, heading, and link target matches",
    "  canary. Prettier and MDX ESLint pass.",
    "",
    "Fixes #12",
    "Closes #13",
    "",
    "Co-authored-by: Some Name <some.name@example.com>",
    "Signed-off-by: Other Person <other@example.com>",
  ].join("\n")
  const plain = [
    "fix: avoid duplicate key events",
    "",
    "Keep one owner for keyboard input so a single key press fires once,",
    "even when Array<string> handlers and __init__ hooks are registered.",
    "",
    "Signed-off-by: Other Person <other@example.com>",
  ].join("\n")
  const [message, setMessage] = createSignal(markdown)
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <CommitScreen
          sha={commitDetailFixture.sha}
          repositoryUrl="https://github.com/anomalyco/opentui"
          resource={{ status: "ready", value: { ...commitDetailFixture, message: message().split("\n")[0]!, fullMessage: message() } }}
          interactive={false}
          showScrollbar={false}
        />
      </ThemeProvider>
    ),
    { width: 164, height: 36 },
  )
  active.push(view)
  const rows = async () => {
    for (let pass = 0; pass < 3; pass++) {
      await view.renderOnce()
      await Bun.sleep(40)
      await view.flush()
    }
    return view
      .captureCharFrame()
      .split("\n")
      .map((row) => row.trim())
  }
  const rendered = await rows()
  expect(rendered).toContain("What?")
  expect(rendered).not.toContain("### What?")
  expect(rendered).toContain(
    "Clarify when a shared session promise needs Suspense in the Authentication with Cache Components guide. A layout can",
  )
  expect(rendered).toContain(
    "call  getCurrentUser()  and forward the promise without awaiting it. The boundary goes around the UI that waits for",
  )
  expect(rendered).toContain("the user. See #95802.")
  expect(rendered).toContain("• Confirmed that every code block, heading, and link target matches canary. Prettier and MDX ESLint pass.")
  expect(rendered).toContain("Fixes #12")
  expect(rendered).toContain("Closes #13")
  expect(rendered).toContain("Co-authored-by: Some Name <some.name@example.com>")
  expect(rendered).toContain("Signed-off-by: Other Person <other@example.com>")
  const reference = view
    .captureCharFrame()
    .split("\n")
    .findIndex((row) => row.includes("See #95802."))
  expect(view.renderer.getLinkAt(view.captureCharFrame().split("\n")[reference]!.indexOf("#95802") + 1, reference)).toBe(
    "https://github.com/anomalyco/opentui/issues/95802",
  )

  setMessage(plain)
  const unchanged = await rows()
  expect(unchanged).toContain("Keep one owner for keyboard input so a single key press fires once,")
  expect(unchanged).toContain("even when Array<string> handlers and __init__ hooks are registered.")
  expect(unchanged).toContain("Signed-off-by: Other Person <other@example.com>")
})
