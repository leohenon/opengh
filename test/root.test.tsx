import { createTestReviewSession } from "./fixtures/reviews"
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { render, testRender } from "@opentui/solid"
import { createTestRenderer } from "@opentui/core/testing"
import { initializeHunk } from "../src/ui/hunk-host"
import { resumeLocation, type ResumeLocation } from "../src/resume"
import { saveShortcutTipShown, shouldOfferShortcutTip } from "../src/shortcut-tip"
import type { DiffTarget, RepositoryDocument } from "../src/models"
import { waitForText } from "./fixtures/wait"
import { clickControl } from "./fixtures/mouse"
import { patchFixture } from "./fixtures/diff"
import { BoxRenderable, CodeRenderable, RGBA, type Renderable, type TextareaRenderable } from "@opentui/core"
import { createSignal } from "solid-js"
import { defaultConfig, type Config } from "../src/config"
import { appColors, resolveTheme } from "../src/theme"
import type { CommitDetailState, DiffState, IssueDetailState, PullDetailState, RepositoryState } from "../src/repository-state"
import { parseLaunchArguments } from "../src/launch-target"
import { Root } from "../src/root"
import {
  loadRepositoryBranches,
  loadRepositoryTabBarHidden,
  saveRepositoryBranches,
  saveRepositoryTabBarHidden,
} from "../src/repository-tabs"
import type { UpdateNotice } from "../src/update-check"
import { createRepositorySession } from "../src/repository-session"
import { createPullReviewSession } from "../src/pull-review-session"
import { createInlineDrafts } from "../src/inline-drafts"
import { GitHubApiError } from "../src/github/transport"
import { createGitHubWrites } from "../src/github/writes"
import {
  githubDataFixture,
  repositoryOperationsFixture,
  issueDetailFixture,
  issuePullReferenceFixture,
  commitDetailFixture,
  pullContextFixture,
} from "./fixtures/github-data"

const active: Array<{ renderer: { destroy(): void; isDestroyed: boolean } }> = []
afterEach(() => {
  for (const setup of active.splice(0)) if (!setup.renderer.isDestroyed) setup.renderer.destroy()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

function readySession() {
  const [state] = createSignal<RepositoryState>({
    status: "ready",
    repository: "cli/cli",
    data: structuredClone(githubDataFixture),
    operations: structuredClone(repositoryOperationsFixture),
  })
  const idle = async () => {}
  return {
    state,
    runDetail: () => undefined,
    loadRun: idle,
    loadMoreRunJobs: idle,
    clearRun: () => {},
    commitDetail: () => undefined,
    loadCommit: idle,
    loadMoreCommitFiles: idle,
    clearCommit: () => {},
    issueDetail: () => undefined,
    loadIssue: idle,
    loadMoreIssueComments: idle,
    retryIssueReferences: idle,
    clearIssue: () => {},
    issueAction: () => ({ body: "", reason: "completed" as const, operation: { status: "idle" as const } }),
    prepareIssueAction: () => {},
    updateIssueDraft: () => {},
    discardIssueDraft: () => {},
    submitIssueAction: async () => ({}),
    pullDetail: () => undefined,
    loadPull: idle,
    mergePull: async () => {
      throw new Error("Merging is unavailable.")
    },
    updatePullDraft: async () => {
      throw new Error("Changing PR stage is unavailable.")
    },
    editIssueText: async () => {},
    editComment: async () => {},
    createIssue: async () => {
      throw new Error("Issue creation is unavailable.")
    },
    loadIssueTemplates: async () => [],
    comparePullBranches: async () => {
      throw new Error("Comparing branches is unavailable.")
    },
    createPull: async () => {
      throw new Error("Pull request creation is unavailable.")
    },
    loadPullRepositories: async () => {
      throw new Error("Pull request repositories are unavailable.")
    },
    loadPullBranches: async () => ({ items: [], hasMore: false }),
    loadPullTemplates: async () => [],
    loadPullMergeMessage: async () => {
      throw new Error("Merge messages are unavailable.")
    },
    loadMorePullComments: idle,
    retryPullReferences: idle,
    retryPullCommits: idle,
    retryPullContext: idle,
    clearPull: () => {},
    reactionAction: () => ({ operation: { status: "idle" as const } }),
    addReaction: async () => {
      throw new Error("Adding reactions is unavailable.")
    },
    removeReaction: async () => {
      throw new Error("Removing reactions is unavailable.")
    },
    load: idle,
    refresh: idle,
    openDocument: () => undefined,
    retryResource: idle,
    canSwitchBranch: () => true,
    switchBranch: idle,
    loadMoreBranches: idle,
    loadMoreCommits: idle,
    loadMoreRuns: idle,
    loadMoreIssues: idle,
    loadMorePulls: idle,
  }
}

describe("application root", () => {
  test("suspend stays global while a repository picker and its input are active", async () => {
    let suspended = 0
    const view = await testRender(
      () => (
        <Root
          repositoryArgument="cli/cli"
          cwd="/work"
          onSuspend={() => suspended++}
          initialConfig={{ ...defaultConfig, keybindings: { "global.suspend": ["ctrl+z"] } }}
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            createRepositorySession: readySession,
            resolveRepository: async () => "cli/cli",
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => ["cli/cli"],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
          }}
        />
      ),
      { width: 100, height: 32 },
    )
    active.push(view)
    await waitForText(view, githubDataFixture.repo.nameWithOwner)
    view.mockInput.pressKey("S")
    await view.flush()
    const input = view.renderer.currentFocusedRenderable as TextareaRenderable
    await view.mockInput.typeText("draft")
    view.mockInput.pressKey("z", { ctrl: true })
    expect(suspended).toBe(1)
    expect(input.plainText).toBe("draft")
    expect(view.renderer.isDestroyed).toBe(false)
    view.mockInput.pressKey("-", { ctrl: true })
    expect(input.plainText).toBe("")
  })

  test("checks for updates without blocking startup; without room in the status bar, the update shows only in help", async () => {
    const update = deferred<UpdateNotice | undefined>()
    let checks = 0
    const view = await testRender(
      () => (
        <Root
          repositoryArgument="cli/cli"
          cwd="/work"
          services={{
            checkForUpdate: () => {
              checks++
              return update.promise
            },
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => "cli/cli",
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadConfig: async () => ({ ...defaultConfig, showStatusBarHints: true }),
            createRepositorySession: readySession,
          }}
        />
      ),
      { width: 60, height: 30 },
    )
    active.push(view)
    await waitForText(view, githubDataFixture.repo.nameWithOwner)
    expect(checks).toBe(1)
    expect(view.captureCharFrame()).not.toContain("available")
    update.resolve({ currentVersion: "1.0.0", latestVersion: "1.2.3", instruction: "Run: opengh update" })
    await Bun.sleep(50)
    await view.flush()
    expect(view.captureCharFrame()).not.toContain("1.2.3")
    view.mockInput.pressKey("?")
    await waitForText(view, "Help")
    expect(view.captureCharFrame()).toContain("1.2.3")
    expect(checks).toBe(1)
  })

  test("checkForUpdates: false in the config skips the update check", async () => {
    let checks = 0
    const view = await testRender(
      () => (
        <Root
          repositoryArgument="cli/cli"
          cwd="/work"
          services={{
            checkForUpdate: async () => {
              checks++
              return { currentVersion: "1.0.0", latestVersion: "1.2.3", instruction: "Run: opengh update" }
            },
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => "cli/cli",
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadConfig: async () => ({ ...defaultConfig, showStatusBarHints: true, checkForUpdates: false }),
            createRepositorySession: readySession,
          }}
        />
      ),
      { width: 160, height: 30 },
    )
    active.push(view)
    await waitForText(view, githubDataFixture.repo.nameWithOwner)
    await Bun.sleep(50)
    await view.flush()
    expect(checks).toBe(0)
    expect(view.captureCharFrame()).not.toContain("available")
  })

  test("a failed optional update check does not surface a startup error", async () => {
    const view = await testRender(
      () => (
        <Root
          repositoryArgument="cli/cli"
          cwd="/work"
          services={{
            checkForUpdate: async () => {
              throw new Error("Release check offline")
            },
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => "cli/cli",
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadConfig: async () => defaultConfig,
            createRepositorySession: readySession,
          }}
        />
      ),
      { width: 80, height: 24 },
    )
    active.push(view)
    await waitForText(view, githubDataFixture.repo.nameWithOwner)
    expect(view.captureCharFrame()).not.toContain("Release check offline")
  })

  test("wires overview Markdown links to the session and navigates to its accepted document ID", async () => {
    const repository = githubDataFixture.repo.nameWithOwner
    const [state, setState] = createSignal<RepositoryState>({
      status: "ready",
      repository,
      operations: repositoryOperationsFixture,
      data: {
        ...githubDataFixture,
        documents: {
          status: "ready",
          value: [
            {
              id: "readme",
              label: "README",
              repository,
              ref: "main",
              path: "README.md",
              resource: { status: "ready", value: "# Root document\n\n[Open guide](docs/guide.md)" },
            },
          ],
        },
      },
    })
    const opened: RepositoryDocument[] = []
    const session = {
      ...readySession(),
      state,
      openDocument: (source: RepositoryDocument) => {
        opened.push(source)
        const id = "accepted-guide"
        setState((state) =>
          state.status !== "ready"
            ? state
            : {
                ...state,
                data: {
                  ...state.data,
                  linkedDocuments: [{ ...source, id, resource: { status: "ready", value: "# Root guide loaded" } }],
                },
              },
        )
        return id
      },
    }
    const view = await testRender(
      () => (
        <Root
          repositoryArgument={repository}
          cwd="/work"
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => repository,
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadConfig: async () => defaultConfig,
            createRepositorySession: () => session,
          }}
        />
      ),
      { width: 80, height: 24 },
    )
    active.push(view)
    await waitForText(view, "Root document")
    const url = `https://github.com/${repository}/blob/main/docs/guide.md`
    let cell: { x: number; y: number } | undefined
    for (let y = 0; y < view.renderer.height; y++)
      for (let x = 0; x < view.renderer.width; x++) if (view.renderer.getLinkAt(x, y) === url) cell = { x, y }
    expect(cell).toBeDefined()
    await view.mockMouse.click(cell!.x, cell!.y)
    await waitForText(view, "Root guide loaded")
    expect(opened).toHaveLength(1)
    expect(opened[0]).toMatchObject({ repository, ref: "main", path: "docs/guide.md" })
  })

  test("a crashed repository view shows a retry instead of the developer console", async () => {
    let broken = true
    const session = {
      ...readySession(),
      canSwitchBranch: () => {
        if (broken) throw new Error("Render exploded")
        return true
      },
    }
    const [unexpected, setUnexpected] = createSignal<string>()
    const view = await testRender(
      () => (
        <Root
          repositoryArgument="cli/cli"
          cwd="/work"
          unexpectedError={unexpected}
          onDismissUnexpectedError={() => setUnexpected(undefined)}
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => "cli/cli",
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadConfig: async () => defaultConfig,
            createRepositorySession: () => session,
          }}
        />
      ),
      { width: 100, height: 30 },
    )
    active.push(view)
    await waitForText(view, "Something went wrong")
    expect(view.captureCharFrame()).toContain("Render exploded")
    broken = false
    view.mockInput.pressKey("r")
    await waitForText(view, githubDataFixture.repo.nameWithOwner)
    expect(view.captureCharFrame()).not.toContain("Render exploded")
    setUnexpected("Task failed")
    await waitForText(view, "Something went wrong: Task failed")
  })

  test("retains a resolved launch through metadata retry, then consumes it before repository switching", async () => {
    const [state, setState] = createSignal<RepositoryState>({ status: "loading", repository: "cli/cli" })
    const [pullDetail, setPullDetail] = createSignal<PullDetailState>()
    const loads: string[] = []
    const lookups: string[] = []
    const saved: Record<string, string> = {}
    const allowForget = deferred<void>()
    let recent = ["CLI/CLI", "owner/other"]
    let attempts = 0
    const session = {
      ...readySession(),
      state,
      pullDetail,
      clearPull: () => setPullDetail(undefined),
      loadPull: async (number: number) => {
        const current = state()
        if (current.status !== "ready") throw new Error("Detail loaded before metadata")
        loads.push(`${current.repository}#${number}`)
        const resource = { status: "error" as const, phase: "load" as const, message: "Direct PR unavailable" }
        setPullDetail({ number, resource, comments: resource, references: resource, commits: resource, context: resource })
      },
      load: async (repository: string) => {
        setState({ status: "loading", repository })
        if (++attempts === 1) {
          setState({ status: "error", repository, message: "Metadata unavailable" })
          return
        }
        setState({
          status: "ready",
          repository,
          data: {
            ...structuredClone(githubDataFixture),
            repo: { ...githubDataFixture.repo, nameWithOwner: repository },
          },
          operations: structuredClone(repositoryOperationsFixture),
        })
      },
    }
    const view = await testRender(
      () => (
        <Root
          {...parseLaunchArguments(["9999"])}
          cwd="/work"
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async (argument) => {
              expect(argument).toBe(".")
              return "cli/cli"
            },
            loadIssueKind: async (repository, number) => {
              lookups.push(`${repository}#${number}`)
              return "pull"
            },
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => recent,
            rememberRepository: async (repository) => {
              recent = [repository, ...recent.filter((item) => item.toLowerCase() !== repository.toLowerCase())]
            },
            forgetRepository: async (repository) => {
              await allowForget.promise
              recent = recent.filter((item) => item.toLowerCase() !== repository.toLowerCase())
            },
            loadRepositoryTabPreferences: async () => ({ tabs: { "cli/cli": "actions" } }),
            saveRepositoryTabs: async (tabs) => {
              Object.assign(saved, tabs)
            },
            loadConfig: async () => ({ ...defaultConfig }),
            createRepositorySession: () => session,
          }}
        />
      ),
      { width: 120, height: 32 },
    )
    active.push(view)
    const settle = async () => {
      await Bun.sleep(0)
      await view.flush()
    }
    await settle()
    expect(view.captureCharFrame()).toContain("Metadata unavailable")
    expect(view.captureCharFrame()).toContain("enter    retry")
    view.mockInput.pressEnter()
    await waitForText(view, "Switch repository")
    await settle()
    expect(view.captureCharFrame()).toContain("owner /")
    expect(view.captureCharFrame()).not.toContain("CLI /")
    allowForget.resolve()
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await settle()
    expect(recent).toEqual(["owner/other"])
    expect(view.captureCharFrame()).toContain("Metadata unavailable")
    view.mockInput.pressKey("r")
    await settle()
    expect(recent).toEqual(["cli/cli", "owner/other"])
    expect(view.captureCharFrame()).toContain("Direct PR unavailable")
    expect(lookups).toEqual(["cli/cli#9999"])
    expect(loads).toEqual(["cli/cli#9999"])
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await settle()
    expect(view.captureCharFrame()).toContain("retain focused child")

    for (const repository of ["owner/other", "CLI/CLI"]) {
      view.mockInput.pressKey("S")
      await settle()
      await view.mockInput.typeText(repository)
      view.mockInput.pressEnter()
      await settle()
    }
    expect(view.captureCharFrame()).toContain("retain focused child")
    expect(loads).toEqual(["cli/cli#9999"])
    expect(lookups).toEqual(["cli/cli#9999"])
    view.mockInput.pressKey("q")
    await Bun.sleep(0)
    expect(saved["cli/cli"]).toBe("pulls")
  })

  test.each(["retry", "select"])("retries transient launch failures but sends 404s to the picker (%s)", async (action) => {
    const loaded: string[] = []
    let lookups = 0
    const pulls: number[] = []
    const view = await testRender(
      () => (
        <Root
          {...parseLaunchArguments(["cli/cli", "9999"])}
          cwd="/work"
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => "cli/cli",
            loadIssueKind: async () => {
              if (++lookups === 1) {
                const path = "repos/cli/cli/issues/9999"
                throw action === "retry" ? new GitHubApiError(path, "Service Unavailable", 503) : new GitHubApiError(path, "Not Found", 404)
              }
              return "pull"
            },
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadConfig: async () => ({ ...defaultConfig, showStatusBarHints: true, keybindings: { "view.refresh": ["f6"] } }),
            createRepositorySession: () => ({
              ...readySession(),
              load: async (repository) => {
                loaded.push(repository)
              },
              loadPull: async (number) => {
                pulls.push(number)
              },
            }),
          }}
        />
      ),
      { width: 120, height: 32 },
    )
    active.push(view)
    const settle = async () => {
      await Bun.sleep(0)
      await view.flush()
    }
    await settle()
    expect(view.captureCharFrame()).toContain("Could not open cli/cli#9999")
    expect(view.captureCharFrame()).toContain(action === "retry" ? "Service Unavailable" : "Not Found")
    const dialog = view
      .captureCharFrame()
      .split("\n")
      .map((line) => line.trim())
    expect(dialog).toContain(action === "retry" ? "enter    retry" : "enter")
    expect(loaded).toEqual([])

    view.mockInput.pressKey("S")
    await settle()
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await settle()
    expect(view.captureCharFrame()).toContain("Could not open cli/cli#9999")
    if (action === "retry") {
      view.mockInput.pressKey("F6")
      await settle()
      expect(view.captureCharFrame()).toContain("Pull request #9999")
      expect(lookups).toBe(2)
      expect(pulls).toEqual([9999])
      expect(loaded).toEqual(["cli/cli"])
    } else {
      expect(view.renderer.root.findDescendantById("repository-retry")).toBeUndefined()
      view.mockInput.pressKey("F6")
      await settle()
      expect(lookups).toBe(1)
      view.mockInput.pressEnter()
      await waitForText(view, "Switch repository")
      await view.mockInput.typeText("owner/other")
      view.mockInput.pressEnter()
      await settle()
      expect(view.captureCharFrame()).not.toContain("Could not open cli/cli#9999")
      expect(lookups).toBe(1)
      expect(pulls).toEqual([])
      expect(loaded).toEqual(["owner/other"])
    }
  })

  describe("GitHub links", () => {
    const linkServices = (overrides: Record<string, unknown> = {}) => {
      const record = {
        opened: [] as string[],
        loads: 0,
        branches: [] as Array<string | undefined>,
        pulls: [] as number[],
        commits: [] as string[],
      }
      return {
        record,
        services: {
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async () => "cli/cli",
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {},
          loadConfig: async () => ({ ...defaultConfig }),
          openUrl: async (url: string) => {
            record.opened.push(url)
          },
          createRepositorySession: () => ({
            ...readySession(),
            load: async (_repository: string, _scope?: unknown, _expectedId?: number, branch?: string) => {
              record.loads++
              record.branches.push(branch)
            },
            loadPull: async (number: number) => {
              record.pulls.push(number)
            },
            loadCommit: async (sha: string) => {
              record.commits.push(sha)
            },
          }),
          ...overrides,
        },
      }
    }

    test("retrying local origin verification opens the requested PR under its canonical name", async () => {
      let reads = 0
      const { record, services } = linkServices({
        resolveRepository: async () => ({
          repository: "old/cli",
          verify: async () => {
            if (++reads === 1) throw new Error("Metadata unavailable")
            return { ...githubDataFixture.repo, nameWithOwner: "cli/cli" }
          },
        }),
      })
      const view = await testRender(() => <Root {...parseLaunchArguments([".", "--pr", "9999"])} cwd="/work" services={services} />, {
        width: 120,
        height: 32,
      })
      active.push(view)
      await waitForText(view, "Metadata unavailable")
      expect(record.loads).toBe(0)
      view.mockInput.pressKey("r")
      await waitForText(view, "Pull request #9999")
      expect(reads).toBe(2)
      expect(record.pulls).toEqual([9999])
      expect(record.loads).toBe(1)
    })

    test("unsupported launch links offer GitHub or the closest page", async () => {
      const url = "https://github.com/cli/cli/pull/12/checks"
      const { record, services } = linkServices({ loadConfig: async () => ({ ...defaultConfig, showStatusBarHints: true }) })
      const view = await testRender(() => <Root {...parseLaunchArguments([url])} cwd="/work" services={services} />, {
        width: 120,
        height: 32,
      })
      active.push(view)
      await waitForText(view, "This page is not yet supported")
      const frame = view.captureCharFrame()
      expect(frame).toContain("github.com/cli/cli/pull/12/checks")
      expect(frame).toMatch(/› Open PR #12\s*\n\s+Open on GitHub/)
      expect(frame).not.toContain("(enter)")
      expect(frame).toContain("enter select · S switch repository · q quit")
      expect(record.loads).toBe(0)

      view.mockInput.pressKey("o")
      await view.flush()
      expect(record.opened).toEqual([])

      view.mockInput.pressArrow("down")
      await view.flush()
      expect(view.captureCharFrame()).toContain("› Open on GitHub")
      expect(view.captureCharFrame()).toContain("enter select · S switch repository · q quit")
      view.mockInput.pressEnter()
      await waitForText(view, "Opened in your browser.")
      expect(record.opened).toEqual([url])
      expect(record.loads).toBe(0)

      view.mockInput.pressArrow("up")
      await view.flush()
      view.mockInput.pressEnter()
      await waitForText(view, "Pull request #12")
      expect(record.loads).toBe(1)
      expect(record.pulls).toEqual([12])
    })

    test("clicking a choice in the unsupported page popup runs it", async () => {
      const url = "https://github.com/cli/cli/discussions/3"
      const { record, services } = linkServices()
      const view = await testRender(() => <Root {...parseLaunchArguments([url])} cwd="/work" services={services} />, {
        width: 120,
        height: 32,
      })
      active.push(view)
      await waitForText(view, "Discussions are not yet supported")
      await clickControl(view, "unsupported-github")
      await waitForText(view, "Opened in your browser.")
      expect(record.opened).toEqual([url])
      await clickControl(view, "unsupported-continue")
      await waitForText(view, githubDataFixture.repo.description)
      expect(record.loads).toBe(1)
    })

    test("tag history at launch says tags aren't supported and offers Commits", async () => {
      const { record, services } = linkServices({ loadBranchHead: async () => undefined, loadTagExists: async () => true })
      const view = await testRender(
        () => <Root {...parseLaunchArguments(["https://github.com/cli/cli/commits/v1.0"])} cwd="/work" services={services} />,
        { width: 120, height: 32 },
      )
      active.push(view)
      await waitForText(view, "Tags are not yet supported")
      expect(view.captureCharFrame()).toContain("Open Commits")
      expect(record.loads).toBe(0)
    })

    test("branch history launch links load that branch directly", async () => {
      const { record, services } = linkServices({ loadBranchHead: async () => "d".repeat(40) })
      const view = await testRender(
        () => <Root {...parseLaunchArguments(["https://github.com/cli/cli/commits/example-change"])} cwd="/work" services={services} />,
        { width: 120, height: 32 },
      )
      active.push(view)
      for (let attempt = 0; attempt < 20 && !record.loads; attempt++) {
        await Bun.sleep(5)
        await view.flush()
      }
      expect(record.branches).toEqual(["example-change"])
    })

    test("commit launch links open the commit a branch or tag names", async () => {
      const sha = "e".repeat(40)
      const names: string[] = []
      const { record, services } = linkServices({
        loadRefCommit: async (_repository: string, ref: string) => {
          names.push(ref)
          return sha
        },
      })
      const view = await testRender(
        () => <Root {...parseLaunchArguments(["https://github.com/cli/cli/commit/v1.0"])} cwd="/work" services={services} />,
        { width: 120, height: 32 },
      )
      active.push(view)
      for (let attempt = 0; attempt < 20 && !record.commits.length; attempt++) {
        await Bun.sleep(5)
        await view.flush()
      }
      expect(names).toEqual(["v1.0"])
      expect(record.commits).toEqual([sha])
    })

    test("launch links to missing names stay retryable", async () => {
      const { record, services } = linkServices({ loadRefCommit: async () => undefined })
      const view = await testRender(
        () => <Root {...parseLaunchArguments(["https://github.com/cli/cli/commit/nope"])} cwd="/work" services={services} />,
        { width: 120, height: 32 },
      )
      active.push(view)
      await waitForText(view, "Commit unavailable")
      expect(view.captureCharFrame().replace(/\s+/g, " ")).toContain("No branch, tag, or commit named “nope”")
      expect(record.loads).toBe(0)
    })

    test.each(["https://github.com/cli/cli/pull/7", "cli/cli/pull/7"])(
      "links pasted into the repository switcher open their page (%s)",
      async (link) => {
        const { record, services } = linkServices()
        const view = await testRender(() => <Root repositoryArgument="cli/cli" cwd="/work" services={services} />, {
          width: 120,
          height: 32,
        })
        active.push(view)
        await waitForText(view, githubDataFixture.repo.nameWithOwner)
        view.mockInput.pressKey("S")
        await waitForText(view, "Switch repository")
        await view.mockInput.typeText(link)
        view.mockInput.pressEnter()
        await waitForText(view, "Pull request #7")
        expect(record.pulls).toEqual([7])
      },
    )
  })

  test("keeps the saved theme and one loading message from discovery through session loading", async () => {
    const resolution = deferred<string | undefined>()
    const config: Config = { ...defaultConfig, theme: "github", colorMode: "light" }
    let configLoads = 0
    const view = await testRender(
      () => (
        <Root
          cwd="/work"
          initialConfig={config}
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            createRepositorySession: () => ({ ...readySession(), state: () => ({ status: "loading" as const, repository: "cli/cli" }) }),
            resolveRepository: () => resolution.promise,
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            loadRepositoryTabPreferences: async () => ({}),
            loadConfig: async () => {
              configLoads++
              return defaultConfig
            },
          }}
        />
      ),
      { width: 80, height: 24 },
    )
    active.push(view)
    const boxes = (node: Renderable): BoxRenderable[] => [
      ...(node instanceof BoxRenderable ? [node] : []),
      ...node.getChildren().flatMap(boxes),
    ]
    const expected = RGBA.fromHex(appColors(resolveTheme("github", "light")).canvas)
    const checkBackground = () => {
      const screen = boxes(view.renderer.root).find((box) => box.width === 80 && box.height === 24 && box.backgroundColor.a > 0)
      expect(screen).toBeDefined()
      expect(screen!.backgroundColor).toEqual(expected)
    }
    await view.renderOnce()
    checkBackground()
    expect(view.captureCharFrame()).toContain("Loading repository")
    resolution.resolve("cli/cli")
    await Bun.sleep(0)
    await view.flush()
    // No new reveal delay: the same loading component remains mounted.
    expect(view.captureCharFrame()).toContain("Loading repository")
    expect(view.captureCharFrame()).not.toContain("Loading cli/cli")
    checkBackground()
    expect(configLoads).toBe(0)
  })

  test("resolves startup services before showing the repository picker", async () => {
    const resolution = deferred<string | undefined>()
    let receivedArgument: string | undefined
    let receivedCwd = ""

    const view = await testRender(
      () => (
        <Root
          repositoryArgument="."
          cwd="/work/repository"
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: (argument, cwd) => {
              receivedArgument = argument
              receivedCwd = cwd
              return resolution.promise
            },
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadRecentRepositories: async () => ["cli/cli"],
            loadConfig: async () => ({ ...defaultConfig }),
          }}
        />
      ),
      { width: 80, height: 24 },
    )
    active.push(view)
    await view.renderOnce()

    expect(view.captureCharFrame()).toContain("Loading repository")
    expect(view.captureCharFrame()).not.toContain("Open a GitHub repository")
    expect(receivedArgument).toBe(".")
    expect(receivedCwd).toBe("/work/repository")

    resolution.resolve(undefined)
    await Bun.sleep(0)
    await view.flush()

    const picker = view.captureCharFrame()
    expect(picker).toContain("Open a GitHub repository")
    expect(picker).toContain("cli / cli")
    expect(picker).toContain("No GitHub repository found")

    view.mockInput.pressCtrlC()
    await Bun.sleep(0)
    expect(view.renderer.isDestroyed).toBe(true)
  })

  test("shows repository discovery authentication errors instead of hanging or claiming no repository exists", async () => {
    const error = new GitHubApiError("repository discovery", "Bad credentials (HTTP 401)")
    const view = await testRender(
      () => (
        <Root
          repositoryArgument="."
          cwd="/work/repository"
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => {
              throw error
            },
            resolveLocalRepository: async () => undefined,
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            rememberRepository: async () => {},
            loadRecentRepositories: async () => ["cli/cli"],
            loadConfig: async () => ({ ...defaultConfig }),
            createRepositorySession: readySession,
          }}
        />
      ),
      { width: 80, height: 24 },
    )
    active.push(view)
    await Bun.sleep(0)
    await view.flush()
    const frame = view.captureCharFrame()
    expect(frame).toContain("Open a GitHub repository")
    expect(frame).toContain("Bad credentials")
    expect(frame).toContain("cli / cli")
    expect(frame).not.toContain("No GitHub repository found")
    for (const word of error.message.split(/\s+/)) expect(frame).toContain(word)
  })

  test.each([false, true])("warns and prevents overwriting config when loading fails (preloaded: %s)", async (preloaded) => {
    let saves = 0
    const view = await testRender(
      () => (
        <Root
          cwd="/work/repository"
          initialConfig={preloaded ? defaultConfig : undefined}
          initialConfigError={preloaded ? "Malformed config" : undefined}
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => undefined,
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadRecentRepositories: async () => [],
            loadConfig: async () => {
              throw new Error("Malformed config")
            },
            saveConfig: async () => {
              saves++
            },
            rememberRepository: async () => {},
            createRepositorySession: readySession,
          }}
        />
      ),
      { width: 80, height: 24 },
    )
    active.push(view)
    await Bun.sleep(0)
    await view.flush()

    expect(view.captureCharFrame()).toContain("Open a GitHub repository")
    expect(view.captureCharFrame()).toContain("Malformed config")

    await view.mockInput.typeText("cli/cli")
    view.mockInput.pressEnter()
    await view.flush()
    view.mockInput.pressKey(",")
    await view.flush()
    expect(view.captureCharFrame()).toContain("Malformed config")
    for (let i = 0; i < 11; i++) view.mockInput.pressArrow("down")
    view.mockInput.pressArrow("right")
    await view.flush()
    expect(saves).toBe(0)
    expect(view.captureCharFrame()).toContain("‹ off ›")
  })

  test("turning off Copy on selection preserves the selection without affecting explicit copies", async () => {
    let config = defaultConfig
    const copies: string[] = []
    const view = await testRender(
      () => (
        <Root
          cwd="/work"
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => "cli/cli",
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            createRepositorySession: readySession,
            loadConfig: async () => config,
            saveConfig: async (next) => {
              config = next
            },
            copyToHostClipboard: async (text) => {
              copies.push(text)
              return true
            },
          }}
        />
      ),
      { width: 120, height: 45 },
    )
    active.push(view)
    await waitForText(view, "TypeScript library")
    const toggle = async () => {
      view.mockInput.pressKey(",")
      await clickControl(view, "setting-copy-on-select")
      view.mockInput.pressEscape()
      await Bun.sleep(30)
      await view.flush()
    }
    const select = async () => {
      const lines = view.captureCharFrame().split("\n")
      const y = lines.findIndex((line) => line.includes("TypeScript library"))
      const x = lines[y]!.indexOf("TypeScript library")
      await view.mockMouse.drag(x, y, x + 10, y)
      await view.flush()
    }

    await toggle()
    expect(config.copyOnSelect).toBe(false)
    await select()
    const text = view.renderer.getSelection()?.getSelectedText()
    expect(text).toContain("TypeScript")
    expect(copies).toEqual([])
    view.mockInput.pressKey("y")
    await view.flush()
    expect(copies).toEqual([githubDataFixture.repo.url])

    await toggle()
    expect(config.copyOnSelect).toBe(true)
    await select()
    expect(copies).toEqual([githubDataFixture.repo.url, text!])
    expect(view.renderer.getSelection()).toBeNull()
  })

  test("mutes toasts immediately, preserves errors, and does not replay muted notices", async () => {
    let config = defaultConfig
    const copies: string[] = []
    let failCopy = false
    const view = await testRender(
      () => (
        <Root
          cwd="/work"
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => "cli/cli",
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            createRepositorySession: readySession,
            loadConfig: async () => config,
            saveConfig: async (next) => {
              config = next
            },
            copyToHostClipboard: async (text) => {
              if (failCopy) throw new Error("Clipboard denied")
              copies.push(text)
              return true
            },
          }}
        />
      ),
      { width: 120, height: 45 },
    )
    active.push(view)
    await waitForText(view, "TypeScript library")
    view.renderer.copyToClipboardOSC52 = () => false
    const toggle = async () => {
      view.mockInput.pressKey(",")
      await clickControl(view, "setting-show-toasts")
      view.mockInput.pressEscape()
      await Bun.sleep(30)
      await view.flush()
      expect(view.captureCharFrame()).not.toContain("Status notifications")
    }
    const copyUrl = () => view.mockInput.pressKey("y")
    const toast = () => view.renderer.root.findDescendantById("notice-status")
    copyUrl()
    await waitForText(view, "URL copied to clipboard")
    expect(toast()).toBeDefined()

    await toggle()
    expect(config.showToasts).toBe(false)
    expect(toast()).toBeUndefined()
    copyUrl()
    await view.flush()
    expect(copies).toEqual([githubDataFixture.repo.url, githubDataFixture.repo.url])
    expect(toast()).toBeUndefined()

    const lines = view.captureCharFrame().split("\n")
    const y = lines.findIndex((line) => line.includes("TypeScript library"))
    const x = lines[y]!.indexOf("TypeScript library")
    await view.mockMouse.drag(x, y, x + 10, y)
    await view.flush()
    expect(copies[2]).toContain("TypeScript")
    expect(toast()).toBeUndefined()
    view.mockInput.pressKey("r", { ctrl: true })
    await view.flush()
    expect(toast()).toBeUndefined()

    failCopy = true
    copyUrl()
    await waitForText(view, "Could not copy URL: Clipboard denied")
    expect(toast()).toBeDefined()

    await toggle()
    expect(config.showToasts).toBe(true)
    expect(toast()).toBeDefined()
    failCopy = false
    copyUrl()
    await waitForText(view, "URL copied to clipboard")
    expect(toast()).toBeDefined()
  })

  test("persists settings before applying them and blocks edits or cancellation while saving", async () => {
    const saved: Config[] = []
    const writes = [deferred<void>(), deferred<void>()]
    const idle = async () => {}
    const view = await testRender(
      () => (
        <Root
          repositoryArgument="cli/cli"
          cwd="/work/repository"
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async () => "cli/cli",
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadRecentRepositories: async () => [],
            rememberRepository: idle,
            loadConfig: async () => ({
              showScrollbars: false,
              theme: "github",
              colorMode: "system",
              reducedMotion: false,
              markdownStyle: "rich",
              renderCodeMarkdown: true,
              renderImages: true,
              pageWidth: "centered",
              detailsPlacement: "auto",
              diffLayout: "auto",
              diffWrap: false,
              diffFullscreen: true,
              copyOnSelect: true,
              showToasts: true,
              showStatusBarHints: true,
              showTabShortcuts: true,
              showTabCounts: true,
              checkForUpdates: true,
              compactHeader: false,
              iconStyle: "unicode",
            }),
            saveConfig: async (config) => {
              saved.push(config)
              await writes[saved.length - 1]!.promise
            },
            createRepositorySession: readySession,
          }}
        />
      ),
      { width: 120, height: 32 },
    )
    active.push(view)
    await Bun.sleep(0)
    await view.flush()

    view.mockInput.pressKey(",")
    for (let i = 0; i < 10; i++) view.mockInput.pressArrow("down")
    view.mockInput.pressArrow("right")
    await Bun.sleep(0)
    await view.flush()

    expect(saved).toEqual([
      {
        showScrollbars: true,
        theme: "github",
        colorMode: "system",
        reducedMotion: false,
        markdownStyle: "rich",
        renderCodeMarkdown: true,
        renderImages: true,
        pageWidth: "centered",
        detailsPlacement: "auto",
        diffLayout: "auto",
        diffWrap: false,
        diffFullscreen: true,
        copyOnSelect: true,
        showToasts: true,
        showStatusBarHints: true,
        showTabShortcuts: true,
        showTabCounts: true,
        checkForUpdates: true,
        compactHeader: false,
        iconStyle: "unicode",
      },
    ])
    expect(view.captureCharFrame()).toContain("‹ off ›")
    expect(view.captureCharFrame()).not.toContain("Saving…")

    view.mockInput.pressEscape()
    await Bun.sleep(30)
    for (let i = 0; i < 10; i++) view.mockInput.pressArrow("up")
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toContain("Settings")
    expect(view.captureCharFrame()).not.toContain("Search themes")
    await view.mockMouse.click(0, 0)
    await view.flush()
    expect(view.captureCharFrame()).toContain("Settings")
    expect(saved).toHaveLength(1)

    writes[0]!.resolve()
    await view.flush()
    expect(view.captureCharFrame()).toContain("‹ on ›")

    for (let i = 0; i < 10; i++) view.mockInput.pressArrow("up")
    view.mockInput.pressEnter()
    await view.flush()
    await view.mockInput.typeText("nord")
    view.mockInput.pressEnter()
    await view.flush()
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await view.flush()
    expect(view.captureCharFrame()).toContain("Themes")
    await view.mockMouse.click(0, 0)
    await view.flush()
    expect(view.captureCharFrame()).toContain("Themes")
    expect(view.captureCharFrame()).not.toContain("Saving…")
    expect(saved[1]).toEqual({
      showScrollbars: true,
      theme: "nord",
      colorMode: "system",
      reducedMotion: false,
      markdownStyle: "rich",
      renderCodeMarkdown: true,
      renderImages: true,
      pageWidth: "centered",
      detailsPlacement: "auto",
      diffLayout: "auto",
      diffWrap: false,
      diffFullscreen: true,
      copyOnSelect: true,
      showToasts: true,
      showStatusBarHints: true,
      showTabShortcuts: true,
      showTabCounts: true,
      checkForUpdates: true,
      compactHeader: false,
      iconStyle: "unicode",
    })

    writes[1]!.resolve()
    await view.flush()
    expect(view.captureCharFrame()).toContain("Settings")
    expect(view.captureCharFrame()).toContain("‹ nord ›")
    for (let i = 0; i < 10; i++) view.mockInput.pressArrow("down")
    await view.flush()
    expect(view.captureCharFrame()).toContain("› Scrollbars")
    expect(view.captureCharFrame()).toContain("‹ on ›")
  })
})

test("a first-use shortcut tip survives restart as seen and skips returning profiles", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opengh-shortcut-tip-"))
  const marker = join(directory, "shortcut-tip.json")
  const tip = "Tip: Turn on Shortcut hints"
  const start = async (recent: string[], hintsEnabled = false) => {
    const offer = await shouldOfferShortcutTip(marker)
    let saved: Promise<void> | undefined
    const view = await testRender(
      () => (
        <Root
          cwd="/work"
          repositoryArgument="cli/cli"
          initialConfig={{ ...defaultConfig, checkForUpdates: false, showStatusBarHints: hintsEnabled }}
          onShortcutTipShown={offer ? () => (saved = saveShortcutTipShown(marker)) : undefined}
          services={{
            createRepositorySession: readySession,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async (argument) => argument,
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => recent,
            loadRepositoryTabPreferences: async () => ({}),
            rememberRepository: async () => {},
          }}
        />
      ),
      { width: 110, height: 28 },
    )
    active.push(view)
    await waitForText(view, "Overview")
    await view.flush()
    await saved
    const frame = view.captureCharFrame()
    view.renderer.destroy()
    return frame
  }

  try {
    expect(await start(["cli/cli"])).not.toContain(tip)
    expect(await start([], true)).not.toContain(tip)
    expect(await shouldOfferShortcutTip(marker)).toBe(true)
    expect(await start([])).toContain(tip)
    expect(await shouldOfferShortcutTip(marker)).toBe(false)
    expect(await start([])).not.toContain(tip)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("a repository opened before every saved tab has loaded reads its own, and later loads never replace the session's", async () => {
  const [state, setState] = createSignal<RepositoryState>({ status: "loading", repository: "cli/cli" })
  const session = {
    ...readySession(),
    state,
    load: async (repository: string) => {
      setState({
        status: "ready",
        repository,
        data: { ...structuredClone(githubDataFixture), repo: { ...githubDataFixture.repo, nameWithOwner: repository } },
        operations: structuredClone(repositoryOperationsFixture),
      })
    },
  }
  const everything = deferred<{ tabs: Record<string, import("../src/navigation").Page> }>()
  const reads: (string | undefined)[] = []
  const view = await testRender(
    () => (
      <Root
        cwd="/work"
        repositoryArgument="cli/cli"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async (argument) => argument,
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async (only) => {
            reads.push(only ? only.repository : "everything")
            if (!only) return everything.promise
            // A reader may return more than was asked for; only the repository's own value is taken.
            return { tabs: only.repository === "cli/cli" ? { "cli/cli": "issues", "owner/third": "actions" } : { "owner/other": "pulls" } }
          },
          saveRepositoryTabs: async () => {},
          loadConfig: async () => ({ ...defaultConfig, showStatusBarHints: true }),
          saveConfig: async () => {},
          createRepositorySession: () => session,
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  active.push(view)
  const settle = async () => {
    await Bun.sleep(0)
    await view.flush()
  }
  const switchTo = async (repository: string) => {
    view.mockInput.pressKey("S")
    await settle()
    await view.mockInput.typeText(repository)
    view.mockInput.pressEnter()
    await settle()
  }
  await settle()
  expect(view.captureCharFrame()).toContain("ScrollBox loses focus") // Its saved Issues tab, read on its own.
  view.mockInput.pressKey("2")
  await settle()
  await switchTo("owner/other")
  expect(view.captureCharFrame()).toContain("retain focused child") // Its saved Pull requests tab.
  expect(reads).toEqual(["everything", "cli/cli", "owner/other"])
  everything.resolve({ tabs: { "cli/cli": "actions", "owner/third": "commits" } })
  await settle()
  await switchTo("owner/third")
  expect(view.captureCharFrame()).toContain("cad92f4") // From the full load, without another read.
  await switchTo("cli/cli")
  expect(view.captureCharFrame()).toContain("cad92f4") // This session's Commits tab, not the loaded Actions.
  expect(reads).toHaveLength(3)
})

test("a repository waits for its saved tab under the name GitHub answers with, but not for a stuck read once everything has loaded", async () => {
  const [state, setState] = createSignal<RepositoryState>({ status: "loading", repository: "cli/cli" })
  const loads: string[] = []
  const scopes: string[] = []
  const session = {
    ...readySession(),
    state,
    load: async (repository: string, scope = "full") => {
      scopes.push(scope)
      loads.push(repository)
      const name = repository === "owner/old-name" ? "owner/renamed" : repository
      setState({
        status: "ready",
        repository: name,
        data: { ...structuredClone(githubDataFixture), repo: { ...githubDataFixture.repo, nameWithOwner: name } },
        operations: structuredClone(repositoryOperationsFixture),
      })
    },
  }
  type Tabs = { tabs?: Record<string, import("../src/navigation").Page> }
  const everything = deferred<Tabs>()
  const renamed = deferred<Tabs>()
  const reads: string[] = []
  const saved: Record<string, string> = {}
  const view = await testRender(
    () => (
      <Root
        focus
        cwd="/work"
        repositoryArgument="cli/cli"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async (argument) => argument,
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async (only) => {
            reads.push(only?.repository ?? "everything")
            if (!only) return everything.promise
            if (only.repository === "owner/renamed") return renamed.promise
            if (only.repository === "owner/stuck") return new Promise<Tabs>(() => {})
            return {}
          },
          saveRepositoryTabs: async (tabs) => {
            Object.assign(saved, tabs)
          },
          loadConfig: async () => ({ ...defaultConfig, showStatusBarHints: true }),
          saveConfig: async () => {},
          createRepositorySession: () => session,
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  active.push(view)
  const settle = async () => {
    await Bun.sleep(0)
    await view.flush()
  }
  const switchTo = async (repository: string) => {
    view.mockInput.pressKey("S")
    await settle()
    await view.mockInput.typeText(repository)
    view.mockInput.pressEnter()
    await settle()
  }
  await settle()
  expect(view.captureCharFrame()).toContain("A TypeScript library") // Nothing saved: the default tab.

  // The switch starts at once, as before. Only showing the repository waits, for the name it turned out to have.
  await switchTo("owner/old-name")
  expect(loads).toEqual(["cli/cli", "owner/old-name"])
  expect(view.captureCharFrame()).not.toContain("Switch repository")
  expect(view.captureCharFrame()).not.toContain("A TypeScript library")
  renamed.resolve({ tabs: { "owner/renamed": "issues" } })
  await settle()
  expect(view.captureCharFrame()).toContain("ScrollBox loses focus")
  await Bun.sleep(280)
  expect(saved).toEqual({}) // The default tab was never shown, so it was never saved over the real one.

  await switchTo("owner/stuck")
  expect(loads.at(-1)).toBe("owner/stuck")
  expect(scopes.at(-1)).toBe("detail") // No background tab reads while focus mode awaits the saved page.
  expect(view.captureCharFrame()).not.toContain("A TypeScript library")
  everything.resolve({ tabs: { "owner/stuck": "pulls" } })
  await settle()
  expect(view.captureCharFrame()).toContain("retain focused child")
  expect(reads).toEqual(["everything", "cli/cli", "owner/old-name", "owner/renamed", "owner/stuck"])
})

test.each([true, false])("startup can open despite a stalled preference read (bulk load succeeded: %s)", async (succeeded) => {
  const [state, setState] = createSignal<RepositoryState>({ status: "loading", repository: "cli/cli" })
  const loads: string[] = []
  const session = {
    ...readySession(),
    state,
    load: async (repository: string) => {
      loads.push(repository)
      setState({
        status: "ready",
        repository,
        data: { ...structuredClone(githubDataFixture), repo: { ...githubDataFixture.repo, nameWithOwner: repository } },
        operations: structuredClone(repositoryOperationsFixture),
      })
    },
  }
  type Tabs = { tabs?: Record<string, import("../src/navigation").Page>; incomplete?: boolean }
  const everything = deferred<Tabs>()
  const view = await testRender(
    () => (
      <Root
        cwd="/work"
        repositoryArgument="cli/cli"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async (argument) => argument,
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: (only) => (only ? new Promise<Tabs>(() => {}) : everything.promise),
          saveRepositoryTabs: async () => {},
          loadConfig: async () => ({ ...defaultConfig, showStatusBarHints: true }),
          saveConfig: async () => {},
          createRepositorySession: () => session,
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  expect(loads).toEqual([]) // Its saved tab decides which page to load first.
  everything.resolve(succeeded ? { tabs: { "cli/cli": "issues" } } : { incomplete: true })
  await waitForText(view, succeeded ? "ScrollBox loses focus" : "A TypeScript library")
  await view.flush()
  expect(loads).toEqual(["cli/cli"])
})

test("always remembers a main tab per repository and restores it on direct open", async () => {
  const [state, setState] = createSignal<RepositoryState>({ status: "loading", repository: "cli/cli" })
  const session = {
    ...readySession(),
    state,
    load: async (repository: string) => {
      setState({
        status: "ready",
        repository,
        data: {
          ...structuredClone(githubDataFixture),
          repo: { ...githubDataFixture.repo, nameWithOwner: repository },
        },
        operations: structuredClone(repositoryOperationsFixture),
      })
    },
  }
  let saved: Record<string, import("../src/navigation").Page> = { "cli/cli": "issues", "owner/other": "pulls" }
  let writes = 0
  const firstSave = deferred<void>()
  const view = await testRender(
    () => (
      <Root
        cwd="/work"
        repositoryArgument="cli/cli"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async (argument) => argument,
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({ tabs: { ...saved } }),
          saveRepositoryTabs: async (tabs) => {
            if (++writes === 1) await firstSave.promise
            saved = { ...saved, ...tabs }
          },
          loadConfig: async () => ({ ...defaultConfig, showStatusBarHints: true }),
          saveConfig: async () => {},
          createRepositorySession: () => session,
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  const settle = async () => {
    await Bun.sleep(0)
    await view.flush()
  }
  const switchTo = async (repository: string) => {
    view.mockInput.pressKey("S")
    await settle()
    await view.mockInput.typeText(repository)
    view.mockInput.pressEnter()
    await settle()
  }
  try {
    await settle()
    expect(view.captureCharFrame()).toContain("ScrollBox loses focus") // Restored Issues, not Overview.
    view.mockInput.pressKey("2")
    await settle()
    // Navigation saves are debounced. Checked straight after one navigation: the slower
    // repository switches below can outlast the debounce on a busy machine.
    expect(writes).toBe(0)
    await switchTo("owner/other")
    expect(view.captureCharFrame()).toContain("retain focused child") // Independent saved PR tab.
    await switchTo("CLI/CLI")
    expect(view.captureCharFrame()).toContain("cad92f4") // Restored Commits, case-insensitively.
    await Bun.sleep(280)
    expect(writes).toBe(1)
    // Changing away and back during an in-flight save must leave the newer update pending.
    view.mockInput.pressKey("3")
    await settle()
    view.mockInput.pressKey("2")
    await settle()
    firstSave.resolve()
    await Bun.sleep(280)
    expect(writes).toBe(2)
    expect(saved["cli/cli"]).toBe("commits")

    await switchTo("owner/new")
    expect(view.captureCharFrame()).toContain(githubDataFixture.repo.description) // First visit starts on Overview.
    view.mockInput.pressKey("3")
    await settle()
    await switchTo("owner/other")
    expect(view.captureCharFrame()).toContain("retain focused child") // Other repo keeps its PR tab.
    await switchTo("owner/new")
    expect(view.captureCharFrame()).toContain("ScrollBox loses focus") // New repo now remembers Issues.

    await switchTo("cli/cli")
    expect(view.captureCharFrame()).toContain("cad92f4")
    view.mockInput.pressKey("3")
    await settle()
    view.mockInput.pressKey("q") // A quick exit flushes the last debounced tab.
    await Bun.sleep(0)
    expect(saved["cli/cli"]).toBe("issues")
    expect(view.renderer.isDestroyed).toBe(true)
  } finally {
    if (!view.renderer.isDestroyed) view.renderer.destroy()
  }
})

test("remembers picked branches across repository switches and restart, without saving branch links", async () => {
  const directory = await mkdtemp(join(tmpdir(), "opengh-branch-history-"))
  const path = join(directory, "branches.json")
  const shutdown: Promise<unknown>[] = []
  const lookedUp: string[] = []
  const emptyPage = async () => ({ items: [], hasMore: false })
  let next: "present" | "offline" | "deleted" = "present"
  const launch = async (url = "cli/cli") => {
    const view = await testRender(
      () => (
        <Root
          {...parseLaunchArguments([url])}
          cwd="/work"
          initialConfig={defaultConfig}
          onShutdownWork={(work) => shutdown.push(work)}
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async (argument) => argument,
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({
              tabs: { "cli/cli": "commits", "owner/other": "commits" },
              branches: await loadRepositoryBranches(path),
            }),
            saveRepositoryTabs: async () => {},
            saveRepositoryBranches: (branches) => saveRepositoryBranches(branches, path),
            loadBranchHead: async (_repository, branch) => {
              lookedUp.push(branch)
              if (branch === "next" && next === "offline") throw new Error("Network unavailable")
              return branch === "next" && next === "deleted" ? undefined : "a".repeat(40)
            },
            createRepositorySession: () =>
              createRepositorySession({
                metadata: async (nameWithOwner) => ({
                  ...githubDataFixture.repo,
                  id: nameWithOwner.toLowerCase() === "cli/cli" ? 1 : 2,
                  nameWithOwner,
                  defaultBranch: nameWithOwner === "owner/other" ? "trunk" : next === "deleted" ? "new-main" : "main",
                }),
                workCounts: async () => ({ issues: 0, pulls: 0 }),
                documents: async () => [],
                document: async () => "",
                branches: async () => ({ items: ["main", "next"], hasMore: false }),
                commits: async () => githubDataFixture.commits.value!,
                commitCount: async () => 4,
                commit: async () => commitDetailFixture,
                issue: async () => issueDetailFixture,
                issueComments: emptyPage,
                issueReferences: async () => [],
                issues: emptyPage,
                pulls: emptyPage,
                pull: async () => {
                  throw new Error("Unexpected PR load")
                },
                pullCommits: async () => [],
                pullContext: async () => pullContextFixture,
                runs: emptyPage,
              }),
          }}
        />
      ),
      { width: 120, height: 32 },
    )
    active.push(view)
    return view
  }
  const switchTo = async (view: Awaited<ReturnType<typeof testRender>>, repository: string, branch: string) => {
    view.mockInput.pressKey("S")
    await view.flush()
    await view.mockInput.typeText(repository)
    view.mockInput.pressEnter()
    await waitForText(view, `${branch} ▾`)
  }
  const quit = async (view: Awaited<ReturnType<typeof testRender>>) => {
    view.mockInput.pressKey("q")
    for (let attempt = 0; attempt < 50 && !view.renderer.isDestroyed; attempt++) await Bun.sleep(10)
    expect(view.renderer.isDestroyed).toBe(true)
    await Promise.all(shutdown.splice(0))
  }

  try {
    const first = await launch()
    await waitForText(first, "main ▾")
    await clickControl(first, "branch-dropdown")
    await clickControl(first, "picker-row-1")
    await waitForText(first, "next ▾")
    await switchTo(first, "owner/other", "trunk")
    await switchTo(first, "CLI/CLI", "next")
    await quit(first)
    expect(await loadRepositoryBranches(path)).toEqual({ "cli/cli": "next" })

    const linked = await launch("https://github.com/cli/cli/commits/linked")
    await waitForText(linked, "linked ▾")
    expect(lookedUp).toEqual(["next", "linked"])
    await quit(linked)
    expect(await loadRepositoryBranches(path)).toEqual({ "cli/cli": "next" })

    next = "offline"
    const offline = await launch()
    await waitForText(offline, "main ▾")
    await quit(offline)
    expect(await loadRepositoryBranches(path)).toEqual({ "cli/cli": "next" })

    next = "present"
    const reopened = await launch()
    await waitForText(reopened, "next ▾")
    next = "deleted"
    await switchTo(reopened, "owner/other", "trunk")
    await switchTo(reopened, "cli/cli", "new-main")
    await quit(reopened)
    expect(await loadRepositoryBranches(path)).toEqual({ "cli/cli": null })
  } finally {
    for (const view of active) if (!view.renderer.isDestroyed) view.renderer.destroy()
    await Promise.all(shutdown)
    await rm(directory, { recursive: true, force: true })
  }
})

test("a teardown without quit, such as SIGTERM, hands pending tab and review saves to the host", async () => {
  const session = readySession()
  const save = deferred<void>()
  const saved: Record<string, string> = {}
  const shutdown: Promise<unknown>[] = []
  let reviewFlushes = 0
  const view = await testRender(
    () => (
      <Root
        cwd="/work"
        repositoryArgument="cli/cli"
        onShutdownWork={(work) => shutdown.push(work)}
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: () => {
            const reviews = createTestReviewSession()
            return {
              ...reviews,
              flush: () => {
                reviewFlushes++
                return reviews.flush()
              },
            }
          },
          resolveRepository: async (argument) => argument,
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async (tabs) => {
            await save.promise
            Object.assign(saved, tabs)
          },
          loadConfig: async () => defaultConfig,
          createRepositorySession: () => session,
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  await waitForText(view, "Overview")
  view.mockInput.pressKey("2")
  await view.flush()
  // Destroyed inside the tab-save debounce.
  view.renderer.destroy()
  expect(shutdown).toHaveLength(1)
  expect(reviewFlushes).toBe(1)
  let settled = false
  void shutdown[0]!.then(() => (settled = true))
  await Bun.sleep(0)
  expect(settled).toBe(false)
  save.resolve()
  await shutdown[0]
  expect(saved["cli/cli"]).toBe("commits")
})

test("quit waits for changes being sent to GitHub, and quitting again stops waiting", async () => {
  for (const force of [false, true]) {
    const writes = createGitHubWrites()
    let abandoned = false
    const posting = Promise.withResolvers<void>()
    const view = await testRender(
      () => (
        <Root
          cwd="/work"
          repositoryArgument="cli/cli"
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            githubWrites: { ...writes, abandon: () => (abandoned = true) },
            resolveRepository: async (argument) => argument,
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadConfig: async () => defaultConfig,
            createRepositorySession: () => readySession(),
          }}
        />
      ),
      { width: 120, height: 32 },
    )
    active.push(view)
    await waitForText(view, "Overview")
    void writes.track(posting.promise)
    view.mockInput.pressKey("q")
    await waitForText(view, "Sending to GitHub")
    expect(view.renderer.isDestroyed).toBe(false)
    if (force) {
      view.mockInput.pressKey("q")
      await Bun.sleep(0)
      expect(abandoned).toBe(true)
      expect(view.renderer.isDestroyed).toBe(true)
      posting.resolve()
    } else {
      posting.resolve()
      for (let attempt = 0; attempt < 50 && !view.renderer.isDestroyed; attempt++) await Bun.sleep(10)
      expect(abandoned).toBe(false)
      expect(view.renderer.isDestroyed).toBe(true)
    }
  }
})

test.each([true, false])("quit retains unsaved drafts and allows retry (toasts: %s)", async (showToasts) => {
  let storageWritable = false
  const savedBodies: string[] = []
  // Use the real draft flush with injected storage; no repository requests are made.
  const drafts = createRepositorySession(undefined, {
    load: () => {
      throw new Error("Old optional draft load error")
    },
    withCurrent: async (_key, _generation, _body, publish) => {
      await publish()
    },
    save: (_key, draft) => {
      if (!storageWritable) throw new Error("Storage unavailable")
      savedBodies.push(draft.body)
    },
  })
  for (const parent of ["issue", "pull"] as const) {
    drafts.prepareIssueAction(42, "comment", parent)
    drafts.updateIssueDraft(42, { body: `${parent} draft` }, parent)
  }
  const tabs = deferred<void>()
  const review = deferred<void>()
  let reviewFlushes = 0
  let tabFlushes = 0
  const view = await testRender(
    () => (
      <Root
        cwd="/work"
        services={{
          checkForUpdate: async () => undefined,
          resolveRepository: async () => "cli/cli",
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {
            tabFlushes++
            await tabs.promise
          },
          loadConfig: async () => ({ ...defaultConfig, showToasts }),
          createRepositorySession: () => ({ ...readySession(), flushDrafts: drafts.flushDrafts, draftSaveError: drafts.draftSaveError }),
          createPullReviewSession: () => ({
            ...createTestReviewSession(),
            state: () => ({
              status: "ready",
              draft: {
                accountId: 1,
                repository: "cli/cli",
                number: 42,
                headSha: "head",
                body: "review draft",
                event: "COMMENT",
                comments: [],
              },
            }),
            flush: async () => {
              reviewFlushes++
              await review.promise
            },
          }),
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  view.mockInput.pressKey("2")
  await view.flush()
  view.mockInput.pressKey("q")
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.captureCharFrame()).toContain("Draft not saved — quit cancelled")
  if (!showToasts) {
    expect(view.renderer.root.findDescendantById("toast")).toBeUndefined()
    expect(view.captureCharFrame()).toContain("Dismiss")
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await view.flush()
    expect(view.captureCharFrame()).not.toContain("quit cancelled")
  }
  expect(savedBodies).toEqual([])
  expect(drafts.issueAction(42).body).toBe("issue draft")
  expect(drafts.issueAction(42, "pull").body).toBe("pull draft")

  storageWritable = true
  view.mockInput.pressKey("q")
  await Bun.sleep(0)
  expect(savedBodies).toEqual(["issue draft", "pull draft"])
  // A historical load warning must not veto a successful save/quit retry.
  expect(drafts.draftSaveError!()).toContain("Old optional draft load error")
  expect(reviewFlushes).toBe(1)
  expect(tabFlushes).toBe(1)
  expect(view.renderer.isDestroyed).toBe(false)
  review.resolve()
  await Bun.sleep(0)
  expect(view.renderer.isDestroyed).toBe(false)
  // Editing remains possible during async saves; exit must check those new drafts too.
  storageWritable = false
  drafts.updateIssueDraft(42, { body: "Edited while quitting" }, "pull")
  tabs.resolve()
  await Bun.sleep(0)
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.captureCharFrame()).toContain("Draft not saved — quit cancelled")
  expect(savedBodies).toEqual(["issue draft", "pull draft"])
  expect(drafts.issueAction(42, "pull").body).toBe("Edited while quitting")
  storageWritable = true
  view.mockInput.pressKey("q")
  await Bun.sleep(0)
  expect(savedBodies).toEqual(["issue draft", "pull draft", "Edited while quitting"])
  expect(view.renderer.isDestroyed).toBe(true)
})

test.each([false, true])("quit drains late review edits after delayed tab saves (already open=%s)", async (alreadyOpen) => {
  const tabs = deferred<void>()
  const save = deferred<void>()
  const savedBodies: string[] = []
  let failSave = true
  let tabFlushes = 0
  const reviews = createPullReviewSession({
    transport: {
      async json<T>(path: string): Promise<T> {
        if (path === "user") return { id: 1, login: "viewer" } as T
        if (path === "repos/cli/cli") return { id: 71, private: true, permissions: { pull: true } } as T
        if (path === "repos/cli/cli/pulls/42")
          return { head: { sha: "a".repeat(40) }, base: { sha: "b".repeat(40) }, state: "open", user: { id: 2 } } as T
        if (path.includes("/reviews?")) return [] as T
        throw new Error(`Unexpected request: ${path}`)
      },
      async text() {
        throw new Error("Unexpected request")
      },
    },
    storage: {
      async load() {
        return undefined
      },
      async save(draft) {
        await save.promise
        if (failSave) throw new Error("Review storage unavailable")
        savedBodies.push(draft.body)
      },
      async remove() {},
    },
  })
  if (alreadyOpen) await reviews.open("cli/cli", 42)
  const view = await testRender(
    () => (
      <Root
        cwd="/work"
        services={{
          checkForUpdate: async () => undefined,
          resolveRepository: async () => "cli/cli",
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {
            tabFlushes++
            await tabs.promise
          },
          loadConfig: async () => ({ ...defaultConfig }),
          createRepositorySession: readySession,
          createPullReviewSession: () => reviews,
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  view.mockInput.pressKey("2")
  view.mockInput.pressKey("q")
  await Bun.sleep(0)
  expect(tabFlushes).toBe(1)
  expect(view.renderer.isDestroyed).toBe(false)
  if (!alreadyOpen) await reviews.open("cli/cli", 42)
  reviews.setBody("Edited during tab save")
  tabs.resolve()
  await Bun.sleep(0)
  expect(view.renderer.isDestroyed).toBe(false)
  view.mockInput.pressKey("q") // Reentrant quit must not bypass the pending save.
  save.resolve()
  await Bun.sleep(0)
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.captureCharFrame()).toContain("Review storage unavailable")
  failSave = false
  reviews.setBody("Retried latest review")
  view.mockInput.pressKey("q")
  await Bun.sleep(0)
  expect(savedBodies).toEqual(["Retried latest review"])
  expect(view.renderer.isDestroyed).toBe(true)
})

test("quit waits for inline comment drafts and a failed save cancels it without losing the draft", async () => {
  const saved: string[][] = []
  let failSave = true
  const drafts = createInlineDrafts({
    storage: {
      async load() {
        return []
      },
      async save(_scope, values) {
        if (failSave) throw new Error("Inline storage unavailable")
        saved.push(values.map((value) => value.body))
      },
    },
  })
  const context = {
    accountId: 1,
    repositoryId: 71,
    repository: "cli/cli",
    number: 42,
    headSha: "a".repeat(40),
    baseSha: "b".repeat(40),
    anchor: { path: "README.md", line: 1, side: "RIGHT" as const },
  }
  const view = await testRender(
    () => (
      <Root
        cwd="/work"
        services={{
          checkForUpdate: async () => undefined,
          resolveRepository: async () => "cli/cli",
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {},
          loadConfig: async () => ({ ...defaultConfig }),
          createRepositorySession: readySession,
          createPullReviewSession: createTestReviewSession,
          createInlineDrafts: () => drafts,
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  drafts.set(context, "Unposted inline comment")
  view.mockInput.pressKey("q")
  await Bun.sleep(0)
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.captureCharFrame()).toContain("Inline draft not saved — quit cancelled")
  expect(view.captureCharFrame()).toContain("Inline storage unavailable")
  expect(drafts.get(context)?.body).toBe("Unposted inline comment")
  failSave = false
  view.mockInput.pressKey("q")
  await Bun.sleep(0)
  await Bun.sleep(0)
  expect(saved).toEqual([["Unposted inline comment"]])
  expect(view.renderer.isDestroyed).toBe(true)
})

test.each([false, true])("the tab bar toggle stays per repo across switches and restarts (compact: %s)", async (compactHeader) => {
  const directory = await mkdtemp(join(tmpdir(), "opengh-tab-bar-test-"))
  const path = join(directory, "repository-tab-bar.json")
  const start = async (repositoryArgument: string) => {
    const [state, setState] = createSignal<RepositoryState>({ status: "loading", repository: repositoryArgument })
    const view = await testRender(
      () => (
        <Root
          cwd="/work"
          repositoryArgument={repositoryArgument}
          services={{
            createPullReviewSession: createTestReviewSession,
            resolveRepository: async (repository) => repository,
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({ tabBarHidden: await loadRepositoryTabBarHidden(path) }),
            saveRepositoryTabs: async () => {},
            saveRepositoryTabBarHidden: (hidden) => saveRepositoryTabBarHidden(hidden, path),
            loadConfig: async () => ({ ...defaultConfig, compactHeader, checkForUpdates: false }),
            createRepositorySession: () => ({
              ...readySession(),
              state,
              load: async (repository) => {
                setState({
                  status: "ready",
                  repository,
                  data: { ...githubDataFixture, repo: { ...githubDataFixture.repo, nameWithOwner: repository } },
                  operations: repositoryOperationsFixture,
                })
              },
            }),
          }}
        />
      ),
      { width: 120, height: 40 },
    )
    active.push(view)
    await waitForText(view, githubDataFixture.repo.description)
    return view
  }
  try {
    const view = await start("cli/cli")
    const frame = () => view.captureCharFrame()
    const repoName = () => view.renderer.root.findDescendantById("repository-dropdown")
    const descriptionRow = () =>
      frame()
        .split("\n")
        .findIndex((line) => line.includes(githubDataFixture.repo.description))
    const switchTo = async (repository: string) => {
      view.mockInput.pressKey("S")
      await waitForText(view, "Switch repository")
      await view.mockInput.typeText(repository)
      view.mockInput.pressEnter()
      await view.flush()
    }

    expect(frame()).toContain("1 Overview")
    expect(repoName()).toBeDefined()
    const originalDescriptionRow = descriptionRow()
    view.mockInput.pressKey("M")
    await view.flush()
    expect(frame()).not.toContain("1 Overview")
    expect(repoName()).toBeUndefined()
    expect(descriptionRow()).toBeGreaterThanOrEqual(0)
    expect(originalDescriptionRow - descriptionRow()).toBe(compactHeader ? 2 : 6)
    view.mockInput.pressKey("3")
    await waitForText(view, "ScrollBox loses focus")
    expect(frame()).not.toContain("3 Issues")
    view.mockInput.pressKey("?")
    await waitForText(view, "show / hide tab bar")
    view.mockInput.pressKey("?")
    await view.flush()
    expect(frame()).not.toContain("show / hide tab bar")

    await switchTo("owner/other")
    await waitForText(view, "1 Overview")
    expect(repoName()).toBeDefined()
    await switchTo("CLI/CLI")
    await waitForText(view, "ScrollBox loses focus")
    expect(frame()).not.toContain("1 Overview")
    expect(repoName()).toBeUndefined()
    view.mockInput.pressKey("q")
    await view.renderer.closed

    const restarted = await start("cli/cli")
    expect(restarted.captureCharFrame()).not.toContain("1 Overview")
    expect(restarted.renderer.root.findDescendantById("repository-dropdown")).toBeUndefined()
    restarted.mockInput.pressKey("M")
    await waitForText(restarted, "1 Overview")
    expect(restarted.renderer.root.findDescendantById("repository-dropdown")).toBeDefined()
    restarted.mockInput.pressKey("q")
    await restarted.renderer.closed
    expect(await loadRepositoryTabBarHidden(path)).toEqual({ "cli/cli": false })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test("failed tab saves remain pending and are retried on exit without writing unchanged history", async () => {
  let attempts = 0
  const updates: unknown[] = []
  const view = await testRender(
    () => (
      <Root
        cwd="/work"
        repositoryArgument="cli/cli"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async () => "cli/cli",
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({ tabs: { "cli/cli": "issues", "owner/other": "pulls" } }),
          saveRepositoryTabs: async (tabs) => {
            updates.push(tabs)
            if (++attempts === 1) throw new Error("Transient write failure")
          },
          loadConfig: async () => ({ ...defaultConfig }),
          saveConfig: async () => {},
          createRepositorySession: readySession,
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  try {
    await Bun.sleep(0)
    await view.flush()
    view.mockInput.pressKey("2")
    await view.flush()
    await Bun.sleep(280)
    expect(attempts).toBe(1)
    expect(view.renderer.isDestroyed).toBe(false)
    view.mockInput.pressKey("q")
    await Bun.sleep(0)
    expect(attempts).toBe(2)
    expect(updates).toEqual([{ "cli/cli": "commits" }, { "cli/cli": "commits" }])
    expect(view.renderer.isDestroyed).toBe(true)
  } finally {
    if (!view.renderer.isDestroyed) view.renderer.destroy()
  }
})

test.each(["c", "x"])("Ctrl+%s clears and dismisses picker/search inputs, then quits from the main screen", async (key) => {
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async () => "cli/cli",
          loadRecentRepositories: async () => ["cli/cli"],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {},
          resolveLocalRepository: async () => undefined,
          createRepositorySession: readySession,
          loadConfig: async () => ({
            ...defaultConfig,
            keybindings: { "global.interrupt": [`ctrl+${key}`], "dialog.close": [] },
          }),
        }}
      />
    ),
    { width: 120, height: 32, exitOnCtrlC: false },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  view.mockInput.pressKey("S")
  await view.flush()
  const input = view.renderer.currentFocusedRenderable as TextareaRenderable
  await view.mockInput.typeText("query q")
  if (key === "x") {
    view.mockInput.pressCtrlC()
    expect(input.plainText).toBe("query q")
    expect(view.renderer.isDestroyed).toBe(false)
  }
  view.mockInput.pressKey(key, { ctrl: true })
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(input.plainText).toBe("")
  expect(view.captureCharFrame()).toContain("cli")
  expect(view.captureCharFrame()).not.toContain("No matching repositories")
  view.mockInput.pressKey("-", { ctrl: true })
  await view.flush()
  expect(input.plainText).toBe("query q")
  expect(view.captureCharFrame()).toContain("No matching repositories")
  view.mockInput.pressKey(key, { ctrl: true })
  await view.mockInput.typeText("   ")
  view.mockInput.pressKey(key, { ctrl: true })
  expect(input.plainText).toBe("")
  expect(view.renderer.isDestroyed).toBe(false)
  view.mockInput.pressKey(key, { ctrl: true })
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.renderer.root.findDescendantById("picker-query")).toBeUndefined()
  view.mockInput.pressKey("/")
  await view.flush()
  const searchInput = view.renderer.currentFocusedRenderable as TextareaRenderable
  await view.mockInput.typeText("search")
  view.mockInput.pressKey(key, { ctrl: true })
  await view.flush()
  expect(searchInput.plainText).toBe("")
  expect(view.renderer.isDestroyed).toBe(false)
  view.mockInput.pressKey(key, { ctrl: true })
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.renderer.currentFocusedRenderable).not.toBe(searchInput)
  view.mockInput.pressKey(key, { ctrl: true })
  await Bun.sleep(0)
  expect(view.renderer.isDestroyed).toBe(true)
})

test("Ctrl+C clears a comment draft undoably, dismisses only the active dialog, then quits", async () => {
  const [body, setBody] = createSignal("")
  const issueDetail: IssueDetailState = {
    number: issueDetailFixture.number,
    resource: { status: "ready", value: issueDetailFixture },
    comments: { status: "ready", value: { items: [], page: 1, hasMore: false } },
    references: { status: "ready", value: [] },
  }
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        initialDetail={{ kind: "issue", number: issueDetailFixture.number }}
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async () => "cli/cli",
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {},
          resolveLocalRepository: async () => undefined,
          loadConfig: async () => ({ ...defaultConfig }),
          createRepositorySession: () => ({
            ...readySession(),
            issueDetail: () => issueDetail,
            issueAction: () => ({ body: body(), reason: "completed" as const, operation: { status: "idle" as const } }),
            updateIssueDraft: (_number, draft) => setBody(draft.body ?? body()),
          }),
        }}
      />
    ),
    { width: 120, height: 32, exitOnCtrlC: false },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  view.mockInput.pressKey("c")
  await view.flush()
  const editor = view.renderer.currentFocusedRenderable as TextareaRenderable
  const text = "Comment draft\nsecond line"
  await view.mockInput.pasteBracketedText(text)
  expect(body()).toBe(text)
  view.mockInput.pressCtrlC()
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(editor.plainText).toBe("")
  expect(body()).toBe("")
  view.mockInput.pressKey("-", { ctrl: true })
  await view.flush()
  expect(editor.plainText).toBe(text)
  expect(body()).toBe(text)
  view.mockInput.pressKey("s", { ctrl: true })
  await view.flush()
  expect(view.captureCharFrame()).toContain("Post comment to")
  view.mockInput.pressCtrlC()
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.captureCharFrame()).not.toContain("Post comment to")
  expect(body()).toBe(text)
  view.mockInput.pressKey("d", { ctrl: true })
  await view.flush()
  expect(editor.plainText).toBe("")
  expect(body()).toBe("")
  view.mockInput.pressCtrlC()
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.renderer.currentFocusedRenderable).not.toBe(editor)
  view.mockInput.pressCtrlC()
  await Bun.sleep(0)
  expect(view.renderer.isDestroyed).toBe(true)
})

test("reloads bindings in place, keeps the last valid config on failure, and remaps interrupt in inputs", async () => {
  let next: Config = { ...defaultConfig, showStatusBarHints: true, keybindings: { "global.interrupt": ["ctrl+x"] } }
  let invalid = false
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async () => undefined,
          loadRecentRepositories: async () => ["cli/cli"],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {},
          resolveLocalRepository: async () => undefined,
          createRepositorySession: readySession,
          loadConfig: async () => {
            if (invalid) throw new Error("Invalid binding")
            return next
          },
        }}
      />
    ),
    { width: 120, height: 32, exitOnCtrlC: false },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  view.mockInput.pressCtrlC()
  expect(view.renderer.isDestroyed).toBe(false)
  view.mockInput.pressKey("r", { ctrl: true })
  await Bun.sleep(0)
  await view.flush()
  expect(view.captureCharFrame()).toContain("Config reloaded")
  next = { ...next, keybindings: { ...next.keybindings, "picker.accept": ["f2"], "global.help": ["f1"] } }
  view.mockInput.pressKey("r", { ctrl: true })
  await Bun.sleep(0)
  await view.flush()
  expect(view.captureCharFrame()).toContain("Config reloaded")
  view.mockInput.pressEnter()
  await view.flush()
  expect(view.captureCharFrame()).toContain("Open a GitHub repository")
  view.mockInput.pressKey("F2")
  await Bun.sleep(0)
  await view.flush()
  await waitForText(view, "f1 help", 3000)
  invalid = true
  view.mockInput.pressKey("r", { ctrl: true })
  await Bun.sleep(0)
  await view.flush()
  expect(view.captureCharFrame()).toContain("Config reload failed")
  expect(view.captureCharFrame()).not.toContain("Invalid binding")
  expect(view.captureCharFrame()).not.toContain("Config reloaded")
  await clickControl(view, "notice-status")
  view.mockInput.pressEscape()
  await waitForText(view, "f1 help")
  view.mockInput.pressKey("F1")
  await view.flush()
  expect(view.captureCharFrame()).toContain("Help")
  view.mockInput.pressKey("x", { ctrl: true })
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.captureCharFrame()).not.toContain("Help")
  view.mockInput.pressKey("x", { ctrl: true })
  await Bun.sleep(0)
  expect(view.renderer.isDestroyed).toBe(true)
})

test("references isolate Root quit while preserving remapped list actions and dismissal", async () => {
  let copied = ""
  const session = readySession()
  const issueDetail: IssueDetailState = {
    number: issueDetailFixture.number,
    resource: { status: "ready", value: issueDetailFixture },
    comments: { status: "ready", value: { items: [], page: 1, hasMore: false } },
    references: { status: "ready", value: [issuePullReferenceFixture] },
  }
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async () => "cli/cli",
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {},
          resolveLocalRepository: async () => undefined,
          loadConfig: async () => ({ ...defaultConfig, keybindings: { "dialog.close": ["f4"], "item.copy": ["f3"] } }),
          createRepositorySession: () => ({ ...session, issueDetail: () => issueDetail }),
          copyToHostClipboard: async (value) => {
            copied = value
            return true
          },
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  view.mockInput.pressKey("3")
  view.mockInput.pressEnter()
  view.mockInput.pressKey("p")
  await view.flush()
  expect(view.captureCharFrame()).toContain("References")
  view.mockInput.pressKey("q")
  expect(view.renderer.isDestroyed).toBe(false)
  view.mockInput.pressKey("F3")
  await Bun.sleep(0)
  expect(copied).toBe(issuePullReferenceFixture.url)
  view.mockInput.pressKey("p")
  await view.flush()
  view.mockInput.pressKey("F4")
  await view.flush()
  expect(view.captureCharFrame()).not.toContain("PRs (1)")
  view.mockInput.pressKey("q")
  await Bun.sleep(0)
  expect(view.renderer.isDestroyed).toBe(true)
})

test("settings cannot save or dismiss during a deferred config reload", async () => {
  const reload = deferred<Config>()
  let loads = 0
  let saved: Config | undefined
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async () => "cli/cli",
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {},
          resolveLocalRepository: async () => undefined,
          loadConfig: () => (++loads === 1 ? Promise.resolve({ ...defaultConfig }) : reload.promise),
          saveConfig: async (value) => {
            saved = value
          },
          createRepositorySession: readySession,
        }}
      />
    ),
    { width: 120, height: 32, exitOnCtrlC: false },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  view.mockInput.pressKey("r", { ctrl: true })
  view.mockInput.pressKey(",")
  view.mockInput.pressArrow("down")
  view.mockInput.pressEnter()
  view.mockInput.pressEscape()
  await Bun.sleep(30)
  view.mockInput.pressCtrlC()
  await Bun.sleep(0)
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(saved).toBeUndefined()
  expect(view.captureCharFrame()).toContain("Settings")
  expect(view.captureCharFrame()).not.toContain("Search themes")
  reload.resolve({ ...defaultConfig, keybindings: { "global.help": ["f1"] } })
  await Bun.sleep(0)
  await view.flush()
  expect(view.captureCharFrame()).toContain("Config reloaded")
  view.mockInput.pressArrow("down")
  view.mockInput.pressEnter()
  await Bun.sleep(0)
  expect(saved?.colorMode).toBe("dark")
  expect(saved?.keybindings).toEqual({ "global.help": ["f1"] })
})

test("remapped interrupt cancels commands first, dismisses completed output, then quits", async () => {
  const result = deferred<{ exitCode: number; cancelled: boolean }>()
  let cancelled = 0
  let copied = ""
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async () => "cli/cli",
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {},
          resolveLocalRepository: async () => undefined,
          loadConfig: async () => ({
            ...defaultConfig,
            keybindings: {
              "global.interrupt": ["ctrl+x"],
              "command.clone": ["f2"],
              "dialog.confirm": ["f3"],
              "command.copyOutput": ["f5"],
            },
          }),
          runCommand: (_spec, output) => {
            output("command output\n")
            return {
              result: result.promise,
              cancel: () => {
                cancelled++
                result.resolve({ exitCode: 143, cancelled: true })
              },
            }
          },
          copyToHostClipboard: async (value) => {
            copied = value
            return true
          },
          createRepositorySession: readySession,
        }}
      />
    ),
    { width: 120, height: 32, exitOnCtrlC: false },
  )
  active.push(view)
  await Bun.sleep(0)
  await view.flush()
  view.mockInput.pressKey("F2")
  view.mockInput.pressKey("F3")
  await Bun.sleep(0)
  await view.flush()
  expect(view.captureCharFrame()).toContain("Running")
  view.mockInput.pressCtrlC()
  expect(cancelled).toBe(0)
  view.mockInput.pressKey("x", { ctrl: true })
  await Bun.sleep(0)
  await view.flush()
  expect(cancelled).toBe(1)
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.captureCharFrame()).toContain("Cancelled (exit 143)")
  view.mockInput.pressKey("F5")
  await Bun.sleep(0)
  expect(copied).toBe("command output\n")
  view.mockInput.pressKey("x", { ctrl: true })
  await view.flush()
  expect(view.renderer.isDestroyed).toBe(false)
  expect(view.captureCharFrame()).not.toContain("Cancelled (exit 143)")
  view.mockInput.pressKey("x", { ctrl: true })
  await Bun.sleep(0)
  expect(view.renderer.isDestroyed).toBe(true)
})

test("Inbox is lazy and returns to the repository page after cancelling the switcher", async () => {
  let loads = 0
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        repositoryArgument="cli/cli"
        initialPage="issues"
        initialConfig={{ ...defaultConfig, keybindings: { "global.inbox": ["f2"] } }}
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          createRepositorySession: readySession,
          resolveRepository: async () => "cli/cli",
          loadRecentRepositories: async () => [],
          loadRepositoryTabPreferences: async () => ({}),
          loadNotifications: async () => {
            loads++
            return { items: [], page: 1, hasMore: false }
          },
        }}
      />
    ),
    { width: 110, height: 30 },
  )
  active.push(view)
  await waitForText(view, "f2 Inbox")
  expect(loads).toBe(0)
  view.mockInput.pressKey("F2")
  await waitForText(view, "You're all caught up!")
  view.mockInput.pressKey("S")
  await waitForText(view, "Switch repository")
  view.mockInput.pressEscape()
  await waitForText(view, "You're all caught up!")
  expect(loads).toBe(1)
  view.mockInput.pressEscape()
  await waitForText(view, "Open (")
  expect(view.captureCharFrame()).toContain("f2 Inbox")
  view.mockInput.pressKey("S")
  await waitForText(view, "Switch repository")
  await view.mockInput.typeText("notifications")
  view.mockInput.pressEnter()
  await waitForText(view, "You're all caught up!")
  view.mockInput.pressEscape()
  await waitForText(view, "Open (")
})

test("Inbox opens without a checkout and removes the opened thread from Unread once its detail loads", async () => {
  const marked: string[] = []
  let discovery = 0
  const requests: string[] = []
  const opened: string[] = []
  const urls: string[] = []
  const session = readySession()
  const [issue, setIssue] = createSignal<IssueDetailState>()
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        inbox
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveRepository: async () => {
            discovery++
            return "cli/cli"
          },
          loadRecentRepositories: async () => [],
          loadRepositoryTabPreferences: async () => ({}),
          loadConfig: async () => defaultConfig,
          createRepositorySession: () => ({
            ...session,
            load: async (repository) => {
              opened.push(repository)
            },
            issueDetail: issue,
            loadIssue: async (number) => {
              setIssue({
                number,
                resource: { status: "error", phase: "load", message: "Issue temporarily unavailable" },
                comments: { status: "ready", value: { items: [], page: 1, hasMore: false } },
                references: { status: "ready", value: [] },
              })
            },
          }),
          markNotificationRead: async (id) => {
            marked.push(id)
          },
          loadNotifications: async (source, _page, _signal, options) => {
            requests.push(options?.unread ? "unread" : source)
            return {
              page: 1,
              hasMore: false,
              items: ["Read notification", "First unread", "Second unread"].map((title, index) => ({
                id: String(index),
                repository: "cli/cli",
                type: "Issue",
                reason: "mention",
                title,
                detail: { kind: "issue" as const, number: index + 1 },
                unread: index > 0,
                updatedAt: "2026-11-01T00:00:00Z",
                url: `https://github.com/cli/cli/issues/${index + 1}`,
              })),
            }
          },
          openUrl: async (url) => {
            urls.push(url)
          },
        }}
      />
    ),
    { width: 120, height: 30 },
  )
  active.push(view)
  await waitForText(view, "Read notification")
  expect(discovery).toBe(0)
  expect(opened).toEqual([])
  expect(view.captureCharFrame()).toContain("Unread (2)")
  view.mockInput.pressTab()
  await view.flush()
  expect(view.captureCharFrame()).not.toContain("Read notification")
  view.mockInput.pressKey("j")
  view.mockInput.pressEnter()
  await waitForText(view, "Issue temporarily unavailable")
  expect(marked).toEqual([])
  setIssue({
    ...issue()!,
    resource: { status: "ready", value: { ...issueDetailFixture, number: 3, title: "Opened from inbox" } },
  })
  await waitForText(view, "Opened from inbox")
  expect(marked).toEqual(["2"])
  expect(view.captureCharFrame()).toContain("[I]nbox")
  expect(opened).toEqual(["cli/cli"])
  expect(issue()?.number).toBe(3)
  view.mockInput.pressEscape()
  await waitForText(view, "Unread (1)")
  expect(view.captureCharFrame()).not.toContain("Second unread")
  expect(view.captureCharFrame()).not.toContain("Read notification")
  view.mockInput.pressKey("o")
  await waitForText(view, "No unread notifications")
  expect(marked).toEqual(["2", "1"])
  expect(urls).toEqual(["https://github.com/cli/cli/issues/2"])
  expect(requests).toEqual(["inbox", "participating", "unread"])
  view.mockInput.pressEscape()
  await waitForText(view, "Open a GitHub repository")
  expect(view.captureCharFrame()).not.toContain("Inbox")
  await view.mockInput.typeText("inbox")
  view.mockInput.pressEnter()
  await waitForText(view, "Read notification")
})

test("mouse hyperlinks resolve entities and preserve Back across repositories and linked lists", async () => {
  const source = "owner/source"
  const destination = "owner/other"
  const sourceUrl = `https://github.com/${source}`
  const pullUrl = `https://github.com/${destination}/issues/42`
  const commitUrl = `https://github.com/${destination}/commit/abc1234`
  const externalUrl = "https://example.com/guide#install"
  const missingUrl = "https://github.com/owner/missing/pull/99"
  const [state, setState] = createSignal<RepositoryState>({ status: "loading", repository: source })
  const [issue, setIssue] = createSignal<IssueDetailState>()
  const [pull, setPull] = createSignal<PullDetailState>()
  const [commit, setCommit] = createSignal<CommitDetailState>()
  const repositories: string[] = []
  const destinationPrefs = deferred<{}>()
  const resolved: string[] = []
  const external: string[] = []
  const session = {
    ...readySession(),
    state,
    issueDetail: issue,
    pullDetail: pull,
    commitDetail: commit,
    clearIssue: () => setIssue(undefined),
    clearPull: () => setPull(undefined),
    clearCommit: () => setCommit(undefined),
    load: async (repository: string) => {
      repositories.push(repository)
      setState({ status: "loading", repository })
      await Promise.resolve()
      if (repository === "owner/missing") {
        setState({ status: "error", repository, message: "Repository unavailable" })
        return
      }
      setState({
        status: "ready",
        repository,
        data: {
          ...structuredClone(githubDataFixture),
          repo: { ...githubDataFixture.repo, nameWithOwner: repository, url: `https://github.com/${repository}` },
        },
        operations: structuredClone(repositoryOperationsFixture),
      })
    },
    loadIssue: async (number: number) => {
      setIssue({
        number,
        resource: {
          status: "ready",
          value: {
            ...issueDetailFixture,
            number,
            title: number === 1 ? "Source issue" : "Another issue",
            url: `${sourceUrl}/issues/${number}`,
            body: `[Other PR](${pullUrl}) · [External](${externalUrl}) · [Home](${sourceUrl}) · [List](${sourceUrl}/issues) · [Missing](${missingUrl})`,
          },
        },
        comments: { status: "ready", value: { items: [], page: 1, hasMore: false } },
        references: { status: "ready", value: [] },
      })
    },
    loadPull: async (number: number) => {
      setPull({
        number,
        resource: {
          status: "ready",
          value: {
            ...issueDetailFixture,
            number,
            title: "Destination PR",
            url: pullUrl.replace("/issues/", "/pull/"),
            body: `[Commit](${commitUrl})`,
            merged: false,
            draft: false,
            baseBranch: "main",
            headBranch: "feature",
            additions: 1,
            deletions: 0,
            changedFiles: 1,
            commitCount: 1,
            reviewers: [],
            mergeable: true,
          },
        },
        comments: { status: "ready", value: { items: [], page: 1, hasMore: false } },
        references: { status: "ready", value: [] },
        commits: { status: "ready", value: [] },
        context: { status: "loading", phase: "load" },
      })
    },
    loadCommit: async (sha: string) => {
      setCommit({
        sha,
        resource: {
          status: "ready",
          value: {
            ...commitDetailFixture,
            sha,
            message: "Target commit",
            fullMessage: "Target commit",
          },
        },
      })
    },
  }
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        repositoryArgument={source}
        initialDetail={{ kind: "issue", number: 1 }}
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          createRepositorySession: () => session,
          resolveRepository: async () => source,
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async (only) =>
            !only ? { incomplete: true } : only.repository === destination ? destinationPrefs.promise : {},
          saveRepositoryTabs: async () => {},
          loadConfig: async () => ({ ...defaultConfig }),
          loadIssueKind: async (repository, number) => {
            resolved.push(`${repository}#${number}`)
            return "pull"
          },
          openUrl: async (url) => {
            external.push(url)
          },
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  active.push(view)
  const settle = async () => {
    await Bun.sleep(0)
    await view.flush()
  }
  const blocks = (node: Renderable): CodeRenderable[] => [
    ...(node instanceof CodeRenderable ? [node] : []),
    ...node.getChildren().flatMap(blocks),
  ]
  const click = async (url: string) => {
    for (let pass = 0; pass < 3; pass++) {
      await settle()
      await Promise.all(blocks(view.renderer.root).map((block) => block.highlightingDone))
      await view.flush()
      for (let y = 0; y < view.renderer.height; y++)
        for (let x = 0; x < view.renderer.width; x++) {
          if (view.renderer.getLinkAt(x, y) !== url) continue
          await view.mockMouse.click(x, y)
          await settle()
          return
        }
    }
    throw new Error(`Link was not painted: ${url}`)
  }
  const back = async () => {
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await settle()
  }
  await settle()
  expect(view.captureCharFrame()).toContain("Source issue")
  await click(externalUrl)
  expect(external).toEqual([externalUrl])
  expect(view.captureCharFrame()).toContain("Source issue")
  await click(pullUrl)
  // The linked repository is ready but its saved tab is not. Back must work before App mounts.
  expect(state().status).toBe("ready")
  expect(state().repository).toBe(destination)
  await back()
  expect(view.captureCharFrame()).toContain("Source issue")
  destinationPrefs.resolve({})
  await settle()
  expect(view.captureCharFrame()).toContain("Source issue")
  await click(pullUrl)
  expect(resolved).toEqual([`${destination}#42`, `${destination}#42`])
  expect(view.captureCharFrame()).toContain("Destination PR")
  await click(commitUrl)
  expect(view.captureCharFrame()).toContain("Target commit")
  await back()
  expect(view.captureCharFrame()).toContain("Destination PR")
  expect(repositories).toEqual([source, destination, source, destination])
  await back()
  expect(view.captureCharFrame()).toContain("Source issue")
  expect(repositories).toEqual([source, destination, source, destination, source])
  await click(sourceUrl)
  expect(view.captureCharFrame()).not.toContain("Source issue")
  await back()
  expect(view.captureCharFrame()).toContain("Source issue")
  await click(`${sourceUrl}/issues`)
  view.mockInput.pressEnter()
  await settle()
  expect(view.captureCharFrame()).toContain("Another issue")
  await back()
  await back()
  expect(view.captureCharFrame()).toContain("Source issue")
  await click(missingUrl)
  expect(view.captureCharFrame()).toContain("Repository unavailable")
  await back()
  expect(view.captureCharFrame()).toContain("Source issue")
})

test.each(["issue", "diff"] as const)(
  "resumes the saved repository and %s without directory discovery, then reports navigation",
  async (kind) => {
    const repository = "owner/previous"
    const [state, setState] = createSignal<RepositoryState>({ status: "loading", repository })
    const [issue, setIssue] = createSignal<IssueDetailState>()
    const [diffs, setDiffs] = createSignal<Partial<Record<DiffTarget["kind"], DiffState>>>({})
    const locations: ResumeLocation[] = []
    const loaded: unknown[] = []
    const loadedPulls: number[] = []
    const reviewOpens: { repository: string; number: number }[] = []
    const saved = resumeLocation(
      repository,
      kind === "issue"
        ? { page: "issues", details: { issues: { kind: "issue", number: 42 } } }
        : { page: "pulls", diffs: { pulls: { kind: "pull", number: 42 } } },
    )
    const view = await createTestRenderer({ width: 120, height: 32 })
    initializeHunk(view.renderer)
    await render(
      () => (
        <Root
          cwd="/different/repository"
          resumeLocation={saved}
          onNavigationChange={(location) => locations.push(location)}
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: () => ({
              ...createTestReviewSession(),
              open: async (repository, number) => {
                reviewOpens.push({ repository, number })
              },
            }),
            resolveRepository: async () => {
              throw new Error("Resume must not discover the current directory")
            },
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({ tabs: { [repository]: "actions" } }),
            saveRepositoryTabs: async () => {},
            loadConfig: async () => ({ ...defaultConfig }),
            createRepositorySession: () => ({
              ...readySession(),
              state,
              issueDetail: issue,
              diffs,
              load: async (name) => {
                loaded.push(name)
                setState({
                  status: "ready",
                  repository: name,
                  data: { ...githubDataFixture, repo: { ...githubDataFixture.repo, nameWithOwner: name } },
                  operations: repositoryOperationsFixture,
                })
              },
              loadIssue: async (number) => {
                loaded.push(number)
                setIssue({
                  number,
                  resource: { status: "ready", value: { ...issueDetailFixture, number, title: "Resumed issue" } },
                  comments: { status: "ready", value: { items: [], page: 1, hasMore: false } },
                  references: { status: "ready", value: [] },
                })
              },
              loadPull: async (number) => {
                loadedPulls.push(number)
              },
              loadDiff: async (target) => {
                loaded.push(target)
                setDiffs({ [target.kind]: { target, resource: { status: "ready", value: { kind: "patch", patch: patchFixture } } } })
              },
              clearDiff: () => setDiffs({}),
            }),
          }}
        />
      ),
      view.renderer,
    )
    const settle = async () => {
      await Bun.sleep(0)
      await view.flush()
      await view.renderer.idle()
      await view.flush()
    }
    try {
      await settle()
      expect(view.captureCharFrame()).toContain(kind === "issue" ? "Resumed issue" : "newValue")
      expect(loaded).toEqual([repository, kind === "issue" ? 42 : { kind: "pull", number: 42 }])
      expect(loadedPulls).toEqual(kind === "diff" ? [42] : [])
      expect(reviewOpens).toEqual(kind === "diff" ? [{ repository, number: 42 }] : [])
      expect(locations.at(-1)).toEqual(saved)
      const count = locations.length
      view.mockInput.pressKey("?")
      await settle()
      expect(locations).toHaveLength(count)
      view.mockInput.pressEscape()
      await Bun.sleep(30)
      await settle()
      view.mockInput.pressEscape()
      await Bun.sleep(30)
      await settle()
      expect(locations.at(-1)).toEqual(resumeLocation(repository, { page: kind === "issue" ? "issues" : "pulls" }))
      view.mockInput.pressKey("2")
      await settle()
      expect(locations.at(-1)).toEqual(resumeLocation(repository, { page: "commits" }))
    } finally {
      view.renderer.destroy()
      await view.renderer.closed
    }
  },
)

test.each([false, true])(
  "async resume failures fall back only while the restored page is active (navigated away: %s)",
  async (navigatedAway) => {
    const [issue, setIssue] = createSignal<IssueDetailState>()
    const locations: ResumeLocation[] = []
    const failure = deferred<void>()
    const view = await testRender(
      () => (
        <Root
          cwd="/unused"
          resumeLocation={resumeLocation("cli/cli", { page: "issues", details: { issues: { kind: "issue", number: 42 } } })}
          onNavigationChange={(location) => locations.push(location)}
          services={{
            checkForUpdate: async () => undefined,
            createPullReviewSession: createTestReviewSession,
            resolveLocalRepository: async () => undefined,
            loadRecentRepositories: async () => [],
            rememberRepository: async () => {},
            loadRepositoryTabPreferences: async () => ({}),
            saveRepositoryTabs: async () => {},
            loadConfig: async () => ({ ...defaultConfig }),
            createRepositorySession: () => ({
              ...readySession(),
              issueDetail: issue,
              loadIssue: async (number) => {
                await failure.promise
                const resource = { status: "error", phase: "load", message: "Not Found (HTTP 404)" } as const
                setIssue({ number, resource, comments: resource, references: resource })
              },
            }),
          }}
        />
      ),
      { width: 120, height: 32 },
    )
    try {
      await Bun.sleep(0)
      await view.flush()
      expect(view.captureCharFrame()).toContain("Issue #42")
      if (navigatedAway) {
        view.mockInput.pressKey("2")
        await view.flush()
      }
      failure.resolve()
      await Bun.sleep(0)
      await view.flush()
      if (navigatedAway) expect(view.captureCharFrame()).not.toContain("Could not resume page")
      else {
        expect(view.captureCharFrame()).toContain(githubDataFixture.repo.description)
        expect(view.captureCharFrame()).toContain("Could not resume page")
        expect(view.captureCharFrame()).toContain("Not Found")
      }
      expect(locations.at(-1)).toMatchObject({ repository: "cli/cli", state: { page: navigatedAway ? "commits" : "overview" } })
      expect(locations.at(-1)!.state.details).toBeUndefined()
      expect(locations.at(-1)!.state.diffs).toBeUndefined()
    } finally {
      view.renderer.destroy()
      await view.renderer.closed
    }
  },
)

test("resume keeps the selected overview document through async discovery and falls back only when missing", async () => {
  const documents = githubDataFixture.documents.value!
  const selected = documents[3]!
  const ready = { status: "ready", repository: "cli/cli", data: githubDataFixture, operations: repositoryOperationsFixture } as const
  const [state, setState] = createSignal<RepositoryState>({
    ...ready,
    data: { ...ready.data, documents: { status: "loading", phase: "load" } },
  })
  let location: ResumeLocation | undefined
  const view = await testRender(
    () => (
      <Root
        cwd="/unused"
        resumeLocation={resumeLocation("cli/cli", { page: "overview", document: selected.id })}
        onNavigationChange={(next) => {
          location = next
        }}
        services={{
          checkForUpdate: async () => undefined,
          createPullReviewSession: createTestReviewSession,
          resolveLocalRepository: async () => undefined,
          loadRecentRepositories: async () => [],
          rememberRepository: async () => {},
          loadRepositoryTabPreferences: async () => ({}),
          saveRepositoryTabs: async () => {},
          loadConfig: async () => ({ ...defaultConfig }),
          createRepositorySession: () => ({ ...readySession(), state }),
        }}
      />
    ),
    { width: 120, height: 32 },
  )
  const settle = async () => {
    await Bun.sleep(0)
    await view.flush()
    await view.renderer.idle()
    await view.flush()
  }
  try {
    await settle()
    expect(location?.state.document).toBe(selected.id)
    setState(ready)
    await settle()
    expect(location?.state.document).toBe(selected.id)
    expect(view.captureCharFrame()).toContain("Copyright OpenTUI contributors.")
    setState({
      ...ready,
      data: { ...ready.data, documents: { status: "ready", value: documents.filter((document) => document.id !== selected.id) } },
    })
    await settle()
    expect(location?.state.document).toBe(documents[0]!.id)
  } finally {
    view.renderer.destroy()
    await view.renderer.closed
  }
})
