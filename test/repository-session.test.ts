import { workflowJobFixture, workflowRunFixture } from "./fixtures/workflow-run"

import { describe, expect, test } from "bun:test"
import type {
  AssignableUser,
  DiffContent,
  CommitChecks,
  CommitDetail,
  CommitSummary,
  IssueDetail,
  IssueComment,
  IssueTimeline,
  RepositoryDocument,
  ReactionKind,
  ReactionState,
  ReactionTarget,
  PullRequestDetail,
  PullContext,
  Repo,
} from "../src/models"
import type { RepositoryLoaders } from "../src/repository-session"
import type { AssigneeChanges } from "../src/github/client"
import { GitHubApiError } from "../src/github/errors"
import { createCodeExplorer } from "../src/code-explorer"
import { createRepositorySession } from "../src/repository-session"
import {
  commitDetailFixture,
  githubDataFixture,
  issueDetailFixture,
  issueCommentsFixture,
  issuePullReferenceFixture,
  pullContextFixture,
} from "./fixtures/github-data"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}

function loaders(overrides: Partial<RepositoryLoaders> = {}): RepositoryLoaders {
  const ids = new Map([[githubDataFixture.repo.nameWithOwner.toLowerCase(), githubDataFixture.repo.id]])
  return {
    metadata: async (repository) => {
      const key = repository.toLowerCase()
      if (!ids.has(key)) ids.set(key, 1000 + ids.size)
      return {
        ...structuredClone(githubDataFixture.repo),
        id: ids.get(key)!,
        nodeId: `R_fixture_${ids.get(key)!}`,
        nameWithOwner: repository,
      }
    },
    workCounts: async () => ({ issues: 61, pulls: 24 }),
    commitCount: async () => 4,
    documents: async (repo, branch) =>
      githubDataFixture.documents.value!.map(({ resource: _resource, ...source }) => ({
        ...source,
        id: `${repo.nameWithOwner}:${source.path}`,
        repository: repo.nameWithOwner,
        ref: branch,
      })),
    document: async (_repository, source) =>
      githubDataFixture.documents.value!.find((document) => document.path === source.path)!.resource.value!,
    branches: async () => ({ items: structuredClone(githubDataFixture.branches.value!.items), hasMore: false }),
    commits: async () => ({ items: structuredClone(githubDataFixture.commits.value!.items), hasMore: false }),
    commit: async () => structuredClone(commitDetailFixture),
    issue: async () => structuredClone(issueDetailFixture),
    issueComments: async () => ({ items: structuredClone(issueCommentsFixture), hasMore: false }),
    issueReferences: async () => [],
    issues: async (_repository, state) => ({ items: structuredClone(githubDataFixture.issues[state].value!.items), hasMore: false }),
    pulls: async (_repository, state) => ({ items: structuredClone(githubDataFixture.pulls[state].value!.items), hasMore: false }),
    pull: async () => {
      throw new Error("No pull request loader was injected.")
    },
    pullCommits: async () => structuredClone(githubDataFixture.commits.value!.items),
    pullContext: async () => structuredClone(pullContextFixture),
    runs: async () => ({ items: structuredClone(githubDataFixture.runs.value!.items), hasMore: false }),
    ...overrides,
  }
}

function ready(session: ReturnType<typeof createRepositorySession>) {
  const state = session.state()
  if (state.status !== "ready") throw new Error(`Expected ready state, got ${state.status}`)
  return state
}

describe("repository session", () => {
  test("reconciles an uncertain star update without repeating the write", async () => {
    let starred = false
    let writes = 0
    const pending = deferred<void>()
    const session = createRepositorySession(
      loaders({
        loadStar: async () => starred,
        setStar: async (_repo, value) => {
          writes++
          starred = value
          await pending.promise
          throw new Error("Connection dropped after dispatch")
        },
      }),
    )
    await session.load("owner/repo", "detail")
    await session.star!.toggle()
    expect(writes).toBe(0)
    await session.star!.load()
    const update = session.star!.toggle()
    await session.star!.toggle()
    expect(writes).toBe(1)
    pending.resolve()
    await update
    expect(session.star!.state()).toEqual({ status: "ready", value: true })
    await session.load("owner/other", "detail")
    expect(session.star!.state()).toBeUndefined()
  })

  test("preserves the HTTP status of a repository load failure", async () => {
    const session = createRepositorySession(
      loaders({
        metadata: async () => {
          throw new GitHubApiError("repos/owner/missing", "Not Found", 404)
        },
      }),
    )
    await session.load("owner/missing")
    expect(session.state()).toMatchObject({ status: "error", message: "Not Found", httpStatus: 404 })
  })

  test("loads a requested branch directly, both fresh and from the cache", async () => {
    const requested: string[] = []
    const record = (branch: string) => {
      requested.push(branch)
      return { items: structuredClone(githubDataFixture.commits.value!.items), hasMore: false }
    }
    const session = createRepositorySession(
      loaders({
        commits: async (_repository, branch) => record(branch),
        commitCount: async (_repository, branch) => (requested.push(`count:${branch}`), 4),
      }),
    )
    await session.load("owner/repo", "full", undefined, "feature")
    expect(ready(session).data.currentBranch).toBe("feature")
    expect(requested).toEqual(expect.arrayContaining(["feature", "count:feature"]))
    expect(requested).not.toContain("main")

    requested.length = 0
    await session.load("owner/repo", "full", undefined, "next")
    expect(ready(session).data.currentBranch).toBe("next")
    expect(requested).toContain("next")
    expect(requested).not.toContain("main")

    await session.load("owner/repo")
    expect(ready(session).data.currentBranch).toBe("main")
  })

  test("on-demand documents append synchronously, reuse source identity, and retry failures", async () => {
    const defaults = loaders()
    let fail = true
    let calls = 0
    const session = createRepositorySession(
      loaders({
        document: async (repository, source) => {
          if (source.path !== "docs/guide.md") return defaults.document(repository, source)
          calls++
          if (fail) throw new Error("Guide unavailable")
          return "# Loaded guide"
        },
      }),
    )
    await session.load("owner/repo")
    const source = { ...ready(session).data.documents.value![0]!, id: "ignored", path: "docs/guide.md", label: "Guide" }
    const id = session.openDocument(source)!
    expect(id).toContain(source.path)
    const document = () => ready(session).data.linkedDocuments!.find((document) => document.id === id)!
    expect(document().resource.status).toBe("loading")
    expect(ready(session).data.documents.value!.some((document) => document.id === id)).toBe(false)
    expect(session.openDocument({ ...source, id: "another" })).toBe(id)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document().resource).toMatchObject({ status: "error", message: "Guide unavailable" })
    fail = false
    await session.retryResource({ kind: "document", id })
    expect(document().resource).toEqual({ status: "ready", value: "# Loaded guide" })
    expect(session.openDocument(source)).toBe(id)
    expect(calls).toBe(2)
    const loaded = ready(session).data.documents.value![0]!
    expect(session.openDocument({ ...loaded, id: "different" })).toBe(loaded.id)
    expect(session.openDocument({ ...source, ref: "unknown" })).toBeUndefined()
  })

  test("late on-demand loads cannot publish into a new branch", async () => {
    const defaults = loaders()
    const pending = deferred<string>()
    let signal: AbortSignal | undefined
    const session = createRepositorySession(
      loaders({
        document: async (repository, source, options) => {
          if (source.path !== "docs/late.md") return defaults.document(repository, source)
          signal = options?.signal
          return pending.promise
        },
      }),
    )
    await session.load("owner/repo")
    const source = { ...ready(session).data.documents.value![0]!, path: "docs/late.md" }
    const id = session.openDocument(source)!
    await session.switchBranch("next")
    expect(signal?.aborted).toBe(true)
    pending.resolve("stale content")
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ready(session).data.currentBranch).toBe("next")
    expect(ready(session).data.linkedDocuments).toBeUndefined()
  })

  test("linked documents stay out of the document list and reload with a refresh", async () => {
    const defaults = loaders()
    let version = 1
    const session = createRepositorySession(
      loaders({
        document: async (repository, source, options) =>
          source.path === "docs/guide.md" ? `# Guide v${version}` : defaults.document(repository, source, options),
      }),
    )
    await session.load("owner/repo")
    const standard = ready(session).data.documents.value!.map((document) => document.id)
    const id = session.openDocument({ ...ready(session).data.documents.value![0]!, path: "docs/guide.md", label: "guide.md" })!
    await new Promise((resolve) => setTimeout(resolve, 0))
    const linked = () => ready(session).data.linkedDocuments?.find((document) => document.id === id)
    expect(linked()?.resource).toEqual({ status: "ready", value: "# Guide v1" })
    version = 2
    await session.refresh()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ready(session).data.documents.value!.map((document) => document.id)).toEqual(standard)
    expect(linked()?.resource).toEqual({ status: "ready", value: "# Guide v2" })
    expect(session.canSwitchBranch()).toBe(true)
  })

  test("an injected loader set must supply its own pull request loader", () => {
    // @ts-expect-error Omitting it must fail to compile; it can never fall back to the live GitHub client.
    const incomplete: RepositoryLoaders = { ...loaders(), pull: undefined }
    expect(incomplete.pull).toBeUndefined()
  })

  test("document budget exhaustion settles queued documents and leaves recovery available", async () => {
    for (const recovery of ["retry", "refresh", "branch"] as const) {
      let fail = false
      let calls = 0
      const session = createRepositorySession(
        loaders({
          documents: async (repo, branch) =>
            Array.from({ length: 6 }, (_, index) => ({
              id: `doc${index}`,
              path: `doc${index}.md`,
              label: `Document ${index}`,
              repository: repo.nameWithOwner,
              ref: branch,
            })),
          document: async (_repo, source, options) => {
            calls++
            // Let the four workers start before exhausting their shared budget.
            await Promise.resolve()
            if (fail) options!.budget!.consumeItems(10_001)
            return `cached ${source.id}`
          },
        }),
      )
      await session.load("owner/repo")
      fail = true
      await session.refresh()
      expect(calls).toBe(10) // Six initial reads, four failed workers, two never dispatched.
      const documents = ready(session).data.documents
      expect(documents.status).toBe("error")
      expect(documents.value!.map((document) => document.resource.status)).toEqual(Array(6).fill("error"))
      expect(documents.value!.map((document) => document.resource.value)).toEqual(Array.from({ length: 6 }, (_, i) => `cached doc${i}`))
      expect(session.canSwitchBranch()).toBe(true)
      fail = false
      if (recovery === "retry") await session.retryResource({ kind: "documents" })
      else if (recovery === "refresh") await session.refresh()
      else await session.switchBranch("next")
      expect(calls).toBe(16)
      expect(ready(session).data.documents.value!.every((document) => document.resource.status === "ready")).toBe(true)
      if (recovery === "branch") expect(ready(session).data.currentBranch).toBe("next")
    }
  })

  test("repository replacement aborts list reads and stops queued refresh pages", async () => {
    const gate = deferred<void>()
    const started = deferred<void>()
    let refreshing = false
    let calls = 0
    const signals: AbortSignal[] = []
    const session = createRepositorySession(
      loaders({
        runs: async (_repo, _page, options) => {
          if (refreshing) {
            calls++
            signals.push(options!.signal!)
            if (calls === 4) started.resolve()
            await gate.promise
          }
          return { items: [], hasMore: true }
        },
      }),
    )
    await session.load("owner/repo", "actions")
    for (let i = 0; i < 5; i++) await session.loadMoreRuns()
    refreshing = true
    const refresh = session.refresh()
    await started.promise
    await session.load("owner/other", "detail")
    expect(signals.every((signal) => signal.aborted)).toBe(true)
    gate.resolve()
    await refresh
    expect(calls).toBe(4)
    expect(session.state().repository).toBe("owner/other")
  })

  test("focused detail startup and refresh leave unrelated resources deferred, including after a repository roundtrip", async () => {
    const calls: string[] = []
    const base = loaders()
    const tracked = Object.fromEntries(
      Object.entries(base).map(([key, load]) => [
        key,
        (...args: unknown[]) => {
          calls.push(key)
          return Reflect.apply(load, undefined, args)
        },
      ]),
    ) as RepositoryLoaders
    const session = createRepositorySession(tracked)
    await session.load("owner/repo", "detail")
    await session.loadIssue(234)
    expect(calls).toEqual(["metadata", "issue", "issueComments", "issueReferences"])
    calls.length = 0
    await session.refresh()
    expect(calls).toEqual(["metadata"])
    await session.load("owner/other", "detail")
    calls.length = 0
    await session.load("owner/repo", "detail")
    expect(calls).toEqual([]) // Metadata is still fresh after the explicit refresh.
    calls.length = 0
    await session.ensure!("actions")
    expect(calls).toEqual(["runs"])
  })

  test("focused page startup loads only that page and stale cached lists revalidate on demand", async () => {
    const calls: string[] = []
    const base = loaders()
    const tracked = Object.fromEntries(
      Object.entries(base).map(([key, load]) => [
        key,
        (...args: unknown[]) => {
          calls.push(key)
          return Reflect.apply(load, undefined, args)
        },
      ]),
    ) as RepositoryLoaders
    let now = 0
    const session = createRepositorySession(tracked, undefined, { freshMs: 0, now: () => now })
    await session.load("owner/repo", "actions")
    expect(calls).toEqual(["metadata", "runs"])
    await session.ensure!("full")
    await session.load("owner/other", "detail")
    now++
    calls.length = 0
    await session.load("owner/repo", "detail")
    expect(calls).toEqual(["metadata"])
    calls.length = 0
    await session.ensure!("issues")
    expect(calls).toEqual(["workCounts", "issues", "issues"])
    await session.ensure!("issues")
    expect(calls).toHaveLength(3)
  })

  test.each(["full", "overview", "commits"] as const)(
    "cached return reconciles a changed default branch before loading %s resources",
    async (scope) => {
      let now = 0
      let defaultBranch = "main"
      let metadataCalls = 0
      let gate: ReturnType<typeof deferred<void>> | undefined
      const started = deferred<void>()
      const base = loaders()
      const waitForBranch = async (branch: string) => {
        if (branch === "trunk" && gate) {
          started.resolve()
          await gate.promise
        }
      }
      const session = createRepositorySession(
        loaders({
          metadata: async (repository) => {
            metadataCalls++
            return { ...(await base.metadata(repository)), defaultBranch }
          },
          documents: async (repo, branch, options) => {
            await waitForBranch(branch)
            return base.documents(repo, branch, options)
          },
          commits: async (_repo, branch) => {
            await waitForBranch(branch)
            return { items: [{ ...githubDataFixture.commits.value!.items[0]!, sha: branch }], hasMore: false }
          },
          commitCount: async (_repo, branch) => {
            await waitForBranch(branch)
            return branch === "trunk" ? 7 : 4
          },
        }),
        undefined,
        { freshMs: 10, now: () => now },
      )
      await session.load("owner/repo")
      expect(ready(session).data.currentBranch).toBe("main")
      expect(ready(session).data.commits.value?.items[0]?.sha).toBe("main")
      await session.load("owner/other")
      now = 11
      defaultBranch = "trunk"
      gate = deferred<void>()
      const returning = session.load("owner/repo", scope)
      await started.promise
      const loading = ready(session).data
      expect(loading.currentBranch).toBe("trunk")
      expect(loading.documents.value).toBeUndefined()
      expect(loading.commits.value).toBeUndefined()
      expect(loading.commitCount.value).toBeUndefined()
      gate.resolve()
      await returning
      if (scope === "overview") {
        expect(ready(session).data.commits).toMatchObject({ status: "loading", deferred: true })
        expect(ready(session).data.commitCount).toMatchObject({ status: "loading", deferred: true })
      } else if (scope === "commits") {
        expect(ready(session).data.documents).toMatchObject({ status: "loading", deferred: true })
      }
      await session.ensure!("full")
      const settled = ready(session)
      expect(settled.operations.refresh.status).toBe("idle")
      expect(settled.data.documents.status).toBe("ready")
      expect(settled.data.documents.value!.every((document) => document.ref === "trunk" && document.resource.status === "ready")).toBe(true)
      expect(settled.data.commits).toMatchObject({ status: "ready", value: { items: [{ sha: "trunk" }] } })
      expect(settled.data.commitCount).toEqual({ status: "ready", value: 7 })
      expect(session.canSwitchBranch()).toBe(true)
      await session.switchBranch("main")
      expect(ready(session).data.currentBranch).toBe("main")
      const beforeRefresh = metadataCalls
      await session.refresh()
      expect(metadataCalls).toBe(beforeRefresh + 1)
      expect(ready(session).operations.refresh.status).toBe("idle")
      expect(ready(session).data.commits.status).toBe("ready")
      expect(session.canSwitchBranch()).toBe(true)
    },
  )

  test("focused pages initialize on navigation and promotion does not duplicate pending list requests", async () => {
    const calls: string[] = []
    const pending = deferred<{ items: string[]; hasMore: boolean }>()
    const base = loaders({ branches: async () => pending.promise })
    const tracked = Object.fromEntries(
      Object.entries(base).map(([key, load]) => [
        key,
        (...args: unknown[]) => {
          calls.push(key)
          return Reflect.apply(load, undefined, args)
        },
      ]),
    ) as RepositoryLoaders
    const session = createRepositorySession(tracked)
    await session.load("owner/repo", "detail")
    const page = session.ensure!("commits")
    const promotion = session.ensure!("full")
    await session.ensure!("commits")
    expect(calls.filter((key) => key === "branches")).toHaveLength(1)
    expect(calls.filter((key) => key === "commits")).toHaveLength(1)
    pending.resolve({ items: ["main"], hasMore: false })
    await Promise.all([page, promotion])
    expect(ready(session).data.documents.status).toBe("ready")
    expect(ready(session).data.issues.closed.status).toBe("ready")
    expect(calls.filter((key) => key === "runs")).toHaveLength(1)
    calls.length = 0
    await session.refresh()
    expect(calls).toContain("runs")
    expect(calls).toContain("commits")
  })

  test("canonical routing and immutable repository IDs keep writes and drafts out of replacement repositories", async () => {
    let remote = { ...githubDataFixture.repo, id: 71, nodeId: "R_fixture_71", nameWithOwner: "trusted/canonical" }
    const issueRepositories: Pick<Repo, "id" | "nodeId" | "nameWithOwner">[] = []
    const writes: number[] = []
    const session = createRepositorySession(
      loaders({
        metadata: async () => ({ ...remote }),
        issue: async (repository) => {
          issueRepositories.push(repository)
          return structuredClone(issueDetailFixture)
        },
        createIssueComment: async (repository) => {
          writes.push(repository.id)
          return issueCommentsFixture[0]!
        },
      }),
    )
    await session.load("former-owner/old-name")
    expect(ready(session).repository).toBe("trusted/canonical")
    await session.loadIssue(issueDetailFixture.number)
    expect(issueRepositories).toMatchObject([{ id: 71, nodeId: "R_fixture_71", nameWithOwner: "trusted/canonical" }])
    session.updateIssueDraft(issueDetailFixture.number, { body: "Private commentary" })
    await session.submitIssueAction(issueDetailFixture.number, "comment")
    expect(writes).toEqual([71])
    session.updateIssueDraft(issueDetailFixture.number, { body: "Private retained draft" })
    remote = { ...remote, id: 72, nodeId: "R_fixture_72" }
    await session.refresh()
    expect(session.state()).toMatchObject({ status: "error", message: expect.stringContaining("identity changed") })
    expect(session.issueDetail()).toBeUndefined()
    await session.loadIssue(issueDetailFixture.number)
    expect(issueRepositories).toMatchObject([{ id: 71, nodeId: "R_fixture_71", nameWithOwner: "trusted/canonical" }])
    await expect(session.submitIssueAction(issueDetailFixture.number, "comment")).rejects.toThrow("Reload the issue")
    await session.load("trusted/canonical")
    await session.loadIssue(issueDetailFixture.number)
    expect(session.issueAction(issueDetailFixture.number).body).toBe("")
  })

  test("replacing a diff aborts only its same-kind request and rejects late results", async () => {
    const first = deferred<DiffContent>()
    const signals: AbortSignal[] = []
    const session = createRepositorySession(
      loaders({
        diff: async (_repository, target, signal) => {
          signals.push(signal)
          return target.kind === "commit" && target.sha === "abc" ? first.promise : { kind: "patch", patch: "New diff" }
        },
      }),
    )
    await session.load("owner/repo")
    await session.loadDiff!({ kind: "pull", number: 42 })
    const pending = session.loadDiff!({ kind: "commit", sha: "abc" })
    await session.loadDiff!({ kind: "commit", sha: "def" })
    expect(signals[0]?.aborted).toBe(false)
    expect(signals[1]?.aborted).toBe(true)
    first.resolve({ kind: "patch", patch: "Old diff" })
    await pending
    expect(session.diffs!().commit?.target).toEqual({ kind: "commit", sha: "def" })
    expect(session.diffs!().commit?.resource.value).toEqual({ kind: "patch", patch: "New diff" })
    expect(session.diffs!().pull?.target).toEqual({ kind: "pull", number: 42 })
  })

  test("commit and pull diffs coexist and clearing one leaves the other intact", async () => {
    const commit = deferred<DiffContent>()
    const pull = deferred<DiffContent>()
    const signals: AbortSignal[] = []
    const session = createRepositorySession(
      loaders({
        diff: async (_repository, target, signal) => {
          signals.push(signal)
          return target.kind === "commit" ? commit.promise : pull.promise
        },
      }),
    )
    await session.load("owner/repo")
    const pendingCommit = session.loadDiff!({ kind: "commit", sha: "abc" })
    const pendingPull = session.loadDiff!({ kind: "pull", number: 42 })
    expect(signals.every((signal) => !signal.aborted)).toBe(true)
    expect(session.diffs!().commit?.resource.status).toBe("loading")
    expect(session.diffs!().pull?.resource.status).toBe("loading")
    commit.resolve({ kind: "patch", patch: "Commit diff" })
    await pendingCommit
    session.clearDiff!({ kind: "pull", number: 42 })
    expect(signals[0]?.aborted).toBe(false)
    expect(signals[1]?.aborted).toBe(true)
    pull.resolve({ kind: "patch", patch: "Old PR diff" })
    await pendingPull
    expect(session.diffs!().pull).toBeUndefined()
    expect(session.diffs!().commit?.resource.value).toEqual({ kind: "patch", patch: "Commit diff" })
    await session.loadDiff!({ kind: "pull", number: 43 })
    expect(session.diffs!().pull?.resource.status).toBe("ready")
    session.clearDiff!({ kind: "commit", sha: "abc" })
    expect(session.diffs!().commit).toBeUndefined()
    expect(session.diffs!().pull?.target).toEqual({ kind: "pull", number: 43 })
  })

  test("clearing all diffs or replacing the repository aborts both slots and rejects late results", async () => {
    for (const replaceRepository of [false, true]) {
      const commit = deferred<DiffContent>()
      const pull = deferred<DiffContent>()
      const signals: AbortSignal[] = []
      const session = createRepositorySession(
        loaders({
          diff: async (_repository, target, signal) => {
            signals.push(signal)
            return target.kind === "commit" ? commit.promise : pull.promise
          },
        }),
      )
      await session.load("owner/repo")
      const pendingCommit = session.loadDiff!({ kind: "commit", sha: "abc" })
      const pendingPull = session.loadDiff!({ kind: "pull", number: 42 })
      if (replaceRepository) await session.load("owner/other")
      else session.clearDiff!()
      expect(signals.every((signal) => signal.aborted)).toBe(true)
      expect(session.diffs!()).toEqual({})
      commit.resolve({ kind: "patch", patch: "Old commit diff" })
      pull.reject(new Error("Old PR diff failed"))
      await Promise.all([pendingCommit, pendingPull])
      expect(session.diffs!()).toEqual({})
    }
  })
  test("loads branch commit totals independently, preserves them during pagination, and refreshes them", async () => {
    const pending = deferred<number>()
    const calls: string[] = []
    let fail = false
    let total = 1284
    const session = createRepositorySession(
      loaders({
        commitCount: async (_repository, branch) => {
          calls.push(branch)
          if (fail) throw new Error("Count offline")
          return calls.length === 1 ? pending.promise : total
        },
        commits: async (_repository, _branch, page = 1) => ({
          items: [{ ...commitDetailFixture, sha: `sha-${page}` }],
          hasMore: page === 1,
        }),
      }),
    )
    const load = session.load("owner/repo")
    await Bun.sleep(0)
    expect(ready(session).data.commits.status).toBe("ready")
    expect(ready(session).data.commitCount).toEqual({ status: "loading", phase: "load" })
    pending.resolve(1284)
    await load
    expect(ready(session).data.commitCount.value).toBe(1284)
    await session.loadMoreCommits()
    expect(ready(session).data.commits.value?.items).toHaveLength(2)
    expect(ready(session).data.commitCount.value).toBe(1284)
    expect(calls).toEqual(["main"])
    fail = true
    await session.refresh()
    expect(ready(session).data.commitCount).toEqual({
      status: "error",
      phase: "load",
      message: "Count offline",
      value: 1284,
    })
    fail = false
    total = 1285
    await session.refresh()
    expect(ready(session).data.commitCount).toEqual({ status: "ready", value: 1285 })
  })

  test("commit rows and branch switches do not wait for checks, and late checks cannot replace newer results", async () => {
    const initial = deferred<Map<string, CommitChecks | null>>()
    const refreshing = deferred<Map<string, CommitChecks | null>>()
    const calls: { shas: string[]; signal?: AbortSignal }[] = []
    const passed = { state: "success", passed: 1, total: 1 } as const
    const failed = { state: "failure", passed: 0, total: 1 } as const
    const session = createRepositorySession(
      loaders({
        commits: async (_repository, branch, page = 1) => ({
          items: [{ ...commitDetailFixture, sha: `sha-${page}`, message: `${branch} page ${page}` }],
          hasMore: branch === "main" && page === 1,
        }),
        commitChecks: async (rows, options) => {
          calls.push({ shas: rows.map((row) => row.sha), signal: options?.signal })
          if (calls.length === 1) return initial.promise
          if (calls.length === 3) return refreshing.promise
          return new Map(rows.map((row) => [row.sha, passed]))
        },
      }),
    )
    const rows = () => ready(session).data.commits.value?.items
    await session.load("owner/repo")
    expect(rows()?.map((row) => row.checks)).toEqual([undefined])
    await session.loadMoreCommits()
    expect(rows()?.map((row) => row.checks)).toEqual([undefined, passed])
    initial.resolve(new Map([["sha-1", failed]]))
    await Bun.sleep(0)
    expect(rows()?.map((row) => row.checks)).toEqual([failed, passed])

    await session.refresh()
    expect(rows()?.map((row) => row.checks)).toEqual([undefined, undefined])
    await session.switchBranch("next")
    expect(ready(session).data.currentBranch).toBe("next")
    expect(calls.map(({ shas }) => shas)).toEqual([["sha-1"], ["sha-2"], ["sha-1", "sha-2"], ["sha-1"]])
    expect(calls[2]?.signal?.aborted).toBe(true)
    refreshing.resolve(new Map([["sha-1", failed]]))
    await Bun.sleep(0)
    expect(rows()?.map((row) => row.checks)).toEqual([passed])
  })

  test("resumes unfinished checks when reopening a fresh cached commit list", async () => {
    const pending = deferred<Map<string, CommitChecks | null>>()
    const requests: AbortSignal[] = []
    let commitLists = 0
    const session = createRepositorySession(
      loaders({
        commits: async (repo) => {
          if (repo.nameWithOwner !== "owner/repo") return { items: [], hasMore: false }
          commitLists++
          return { items: [{ ...commitDetailFixture }], hasMore: false }
        },
        commitChecks: async (items, options) => {
          requests.push(options!.signal!)
          return requests.length === 1 ? pending.promise : new Map(items.map((item) => [item.sha, null]))
        },
      }),
    )
    await session.load("owner/repo")
    await session.load("owner/other")
    expect(requests[0]?.aborted).toBe(true)
    await session.load("owner/repo")
    expect(commitLists).toBe(1)
    expect(requests).toHaveLength(2)
    pending.resolve(new Map([[commitDetailFixture.sha, { state: "failure", passed: 0, total: 1 }]]))
    await Bun.sleep(0)
    expect(ready(session).data.commits.value?.items[0]?.checks).toBeNull()
  })

  test("clears the previous branch commit total and ignores late branch and repository counts", async () => {
    const next = deferred<number>()
    const other = deferred<number>()
    const session = createRepositorySession(
      loaders({
        metadata: async (repository) => ({ ...githubDataFixture.repo, nameWithOwner: repository }),
        commitCount: async ({ nameWithOwner: repository }, branch) => {
          if (repository === "owner/other") return other.promise
          return branch === "feature/next" ? next.promise : 1284
        },
      }),
    )
    await session.load("owner/repo")
    const switching = session.switchBranch("feature/next")
    await Bun.sleep(0)
    expect(ready(session).data.currentBranch).toBe("feature/next")
    expect(ready(session).data.commitCount).toEqual({ status: "loading", phase: "load" })
    await session.switchBranch("main")
    next.resolve(12)
    await switching
    expect(ready(session).data.commitCount.value).toBe(1284)
    const loading = session.load("owner/other")
    await Bun.sleep(0)
    await session.load("owner/new")
    other.resolve(99)
    await loading
    expect(ready(session).repository).toBe("owner/new")
    expect(ready(session).data.commitCount.value).toBe(1284)
  })

  test("a failed commit total does not fail the list or branch switch", async () => {
    const session = createRepositorySession(
      loaders({
        commitCount: async () => {
          throw new Error("Count unavailable")
        },
      }),
    )
    await session.load("owner/repo")
    expect(ready(session).data.commits.status).toBe("ready")
    expect(ready(session).data.commitCount).toEqual({ status: "error", phase: "load", message: "Count unavailable" })
    await session.switchBranch("next")
    expect(ready(session).data.currentBranch).toBe("next")
    expect(ready(session).operations.branch.status).toBe("idle")
    expect(ready(session).data.commits.status).toBe("ready")
    expect(ready(session).data.commitCount.status).toBe("error")
  })

  test("loads true open totals independently and retains them across refresh failures", async () => {
    const pending = deferred<{ issues: number; pulls: number }>()
    let fail = false
    let calls = 0
    const session = createRepositorySession(
      loaders({
        workCounts: async () => {
          calls++
          if (fail) throw new Error("Counts offline")
          return calls === 1 ? pending.promise : { issues: 0, pulls: 1200 }
        },
      }),
    )
    const loading = session.load("owner/repo")
    await Bun.sleep(0)
    expect(ready(session).data.workCounts).toEqual({ status: "loading", phase: "load" })
    expect(ready(session).data.issues.open.status).toBe("ready")
    pending.resolve({ issues: 2450, pulls: 1200 })
    await loading
    expect(ready(session).data.workCounts.value).toEqual({ issues: 2450, pulls: 1200 })
    await session.loadMoreIssues("open")
    expect(calls).toBe(1)
    fail = true
    await session.refresh()
    expect(ready(session).data.workCounts).toEqual({
      status: "error",
      phase: "load",
      message: "Counts offline",
      value: { issues: 2450, pulls: 1200 },
    })
    fail = false
    await session.refresh()
    expect(ready(session).data.workCounts).toEqual({ status: "ready", value: { issues: 0, pulls: 1200 } })
  })

  test("does not leak late count responses into another repository", async () => {
    const pending = deferred<{ issues: number; pulls: number }>()
    const session = createRepositorySession(
      loaders({
        metadata: async (repository) => ({ ...githubDataFixture.repo, nameWithOwner: repository }),
        workCounts: async ({ nameWithOwner: repository }) => (repository === "owner/old" ? pending.promise : { issues: 0, pulls: 0 }),
      }),
    )
    const old = session.load("owner/old")
    await Bun.sleep(0)
    await session.load("owner/new")
    pending.resolve({ issues: 999, pulls: 999 })
    await old
    expect(ready(session).repository).toBe("owner/new")
    expect(ready(session).data.workCounts.value).toEqual({ issues: 0, pulls: 0 })
  })

  test("refreshes totals after a confirmed issue state change", async () => {
    let open = 61
    const session = createRepositorySession(
      loaders({
        workCounts: async () => ({ issues: open, pulls: 24 }),
        updateIssueState: async (_repository, _number, state) => {
          open = state === "closed" ? 60 : 61
          return { ...issueDetailFixture, state }
        },
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(issueDetailFixture.number)
    await session.submitIssueAction(issueDetailFixture.number, "close")
    await Bun.sleep(0)
    expect(ready(session).data.workCounts.value).toEqual({ issues: 60, pulls: 24 })
  })

  test("confirms empty PR-only issue pages without scanning every PR page", async () => {
    const checked: string[] = []
    const session = createRepositorySession(
      loaders({
        issues: async (_repository, state) => ({ items: [], hasMore: state === "open" }),
        hasIssues: async (_repository, state) => {
          checked.push(state)
          return false
        },
      }),
    )
    await session.load("owner/repo")
    expect(checked).toEqual(["open"])
    expect(ready(session).data.issues.open).toMatchObject({ status: "ready", value: { items: [], hasMore: false, page: 1 } })
  })

  test("issue actions refresh the shared timeline without letting an older read overwrite closure events", async () => {
    const pending = deferred<IssueTimeline>()
    const closedAt = "2026-10-19T12:00:00Z"
    let issue: IssueDetail = { ...issueDetailFixture, commentCount: 0 }
    let timelineCalls = 0
    const closed: IssueTimeline = {
      references: [],
      events: [{ kind: "state", event: "closed", id: "state:closed", actor: "maintainer", createdAt: closedAt }],
    }
    const session = createRepositorySession(
      loaders({
        issue: async () => issue,
        issueTimeline: async () => (++timelineCalls === 1 ? pending.promise : closed),
        issues: async (_repository, state) => ({ items: issue.state === state ? [issue] : [], hasMore: false }),
        updateIssueState: async (_repository, _number, state) => {
          issue = { ...issue, state, stateReason: "completed", closedAt }
          return issue
        },
      }),
    )
    await session.load("anomalyco/opentui")
    const loadingIssue = session.loadIssue(issue.number)
    await Promise.resolve()
    expect(session.issueDetail()?.resource.status).toBe("ready")
    await session.submitIssueAction(issue.number, "close")
    await Bun.sleep(0) // The independent post-write timeline refresh settles asynchronously.
    expect(timelineCalls).toBe(2)
    expect(session.issueDetail()?.events).toEqual(closed.events)
    pending.resolve({
      references: [],
      events: [{ kind: "state", event: "reopened", id: "state:old", actor: "earlier-reader", createdAt: "2026-10-18T12:00:00Z" }],
    })
    await loadingIssue
    expect(session.issueDetail()?.resource.value?.state).toBe("closed")
    expect(session.issueDetail()?.events).toEqual(closed.events)
  })

  test("pull discussion retries independently, retains loaded pages, and rejects cleared results", async () => {
    const summary = githubDataFixture.pulls.open.value!.items[0]!
    const pages: number[] = []
    const held = deferred<{ items: IssueComment[]; hasMore: boolean }>()
    let holdComments = false
    let failPagination = true
    let failReferences = true
    let failCommits = true
    let failContext = true
    let detailCalls = 0
    const session = createRepositorySession(
      loaders({
        pull: async (_repository, number) => {
          detailCalls++
          return {
            ...summary,
            number,
            url: `https://github.com/anomalyco/opentui/pull/${number}`,
            body: "Keep focus during layout changes.",
            updatedAt: summary.createdAt,
            baseBranch: "main",
            headBranch: "fix/focus",
            additions: 18,
            deletions: 7,
            changedFiles: 2,
            commitCount: 3,
            commentCount: 2,
            labels: [],
            assignees: [],
            reviewers: [],
            mergeable: null,
          }
        },
        pullCommits: async () => {
          if (failCommits) throw new Error("Commits offline")
          return githubDataFixture.commits.value!.items.slice(0, 3)
        },
        pullContext: async () => {
          if (failContext) throw new Error("PR context offline")
          return pullContextFixture
        },
        issueComments: async (_repository, _number, page = 1) => {
          pages.push(page)
          if (holdComments) return held.promise
          if (page === 2 && failPagination) throw new Error("Comments offline")
          return { items: [issueCommentsFixture[page - 1]!], hasMore: page === 1 }
        },
        issueReferences: async () => {
          if (failReferences) throw new Error("References offline")
          return [issuePullReferenceFixture]
        },
      }),
    )
    await session.load("anomalyco/opentui")
    await session.loadPull(summary.number)
    expect(session.pullDetail()?.resource.status).toBe("ready")
    expect(session.pullDetail()?.commits.status).toBe("error")
    expect(session.pullDetail()?.context.status).toBe("error")
    failContext = false
    await session.retryPullContext()
    expect(session.pullDetail()?.context).toEqual({ status: "ready", value: pullContextFixture })
    failCommits = false
    await session.retryPullCommits()
    expect(session.pullDetail()?.commits.value).toEqual(githubDataFixture.commits.value!.items.slice(0, 3))
    expect(session.pullDetail()?.comments).toMatchObject({ status: "ready", value: { page: 1, hasMore: true } })
    expect(session.pullDetail()?.references.status).toBe("error")
    failReferences = false
    await session.retryPullReferences()
    expect(session.pullDetail()?.references).toEqual({ status: "ready", value: [issuePullReferenceFixture] })
    expect(detailCalls).toBe(1)
    await session.loadMorePullComments()
    expect(session.pullDetail()?.comments).toMatchObject({ status: "error", phase: "pagination", value: { page: 1 } })
    failPagination = false
    await session.loadMorePullComments()
    expect(session.pullDetail()?.comments.value?.items).toEqual(issueCommentsFixture)
    await session.loadPull(summary.number)
    expect(session.pullDetail()?.comments.value?.page).toBe(2)
    expect(session.pullDetail()?.comments.value?.items).toEqual(issueCommentsFixture)
    expect(pages).toEqual([1, 2, 2, 1, 2])
    holdComments = true
    const pending = session.loadPull(summary.number)
    await Promise.resolve()
    session.clearPull()
    held.resolve({ items: issueCommentsFixture, hasMore: false })
    await pending
    expect(session.pullDetail()).toBeUndefined()
  })

  test("issue details load on demand and reject results after back or repository replacement", async () => {
    const pending = new Map<number, ReturnType<typeof deferred<IssueDetail>>>()
    const signals = new Map<number, AbortSignal>()
    let commentCalls = 0
    let referenceCalls = 0
    const session = createRepositorySession(
      loaders({
        issue: async (_repository, number, options) => {
          signals.set(number, options!.signal!)
          const request = deferred<IssueDetail>()
          pending.set(number, request)
          return request.promise
        },
        issueComments: async () => {
          commentCalls++
          return { items: [], hasMore: false }
        },
        issueReferences: async () => {
          referenceCalls++
          return [issuePullReferenceFixture]
        },
      }),
    )
    await session.load("anomalyco/opentui")
    expect(pending.size).toBe(0)
    const first = session.loadIssue(1)
    const second = session.loadIssue(2)
    expect(signals.get(1)?.aborted).toBe(true)
    expect(signals.get(2)?.aborted).toBe(false)
    pending.get(2)!.resolve({ ...issueDetailFixture, number: 2, commentCount: 0 })
    await second
    pending.get(1)!.reject(new Error("Old issue unavailable"))
    await first
    expect(session.issueDetail()?.resource.value?.number).toBe(2)
    expect(session.issueDetail()?.comments.value?.items).toEqual([])
    expect(commentCalls).toBe(0)
    expect(referenceCalls).toBe(1)
    expect(session.issueDetail()?.references.value).toEqual([issuePullReferenceFixture])
    const closed = session.loadIssue(3)
    session.clearIssue()
    expect(signals.get(3)?.aborted).toBe(true)
    pending.get(3)!.resolve({ ...issueDetailFixture, number: 3 })
    await closed
    expect(session.issueDetail()).toBeUndefined()
    const replaced = session.loadIssue(4)
    await session.load("owner/another-repository")
    expect(signals.get(4)?.aborted).toBe(true)
    pending.get(4)!.resolve({ ...issueDetailFixture, number: 4 })
    await replaced
    expect(session.issueDetail()).toBeUndefined()
    expect(commentCalls).toBe(0)
  })

  test("failed issue reload releases stopped auxiliary resources for independent retries", async () => {
    const held = deferred<void>()
    const started = deferred<void>()
    let pending = 0
    let retrying = false
    let failCore = false
    const wait = async () => {
      if (!retrying) {
        if (++pending === 2) started.resolve()
        await held.promise
      }
    }
    const session = createRepositorySession(
      loaders({
        issue: async () => {
          if (failCore) throw new Error("Core reload failed")
          return structuredClone(issueDetailFixture)
        },
        issueComments: async () => {
          await wait()
          return { items: structuredClone(issueCommentsFixture), hasMore: false }
        },
        issueReferences: async () => {
          await wait()
          return [issuePullReferenceFixture]
        },
      }),
    )
    await session.load("owner/repo")
    const initial = session.loadIssue(issueDetailFixture.number)
    try {
      await started.promise
      failCore = true
      retrying = true
      await session.loadIssue(issueDetailFixture.number)
      expect(session.issueDetail()?.resource.status).toBe("error")
      expect(session.issueDetail()?.comments.status).toBe("error")
      expect(session.issueDetail()?.references.status).toBe("error")
      await session.retryIssueReferences()
      await session.loadMoreIssueComments()
      expect(session.issueDetail()?.references.status).toBe("ready")
      expect(session.issueDetail()?.comments.status).toBe("ready")
      expect(session.issueDetail()?.resource.status).toBe("error")
      held.resolve()
      await initial
      expect(session.issueDetail()?.references.status).toBe("ready")
      expect(session.issueDetail()?.comments.status).toBe("ready")
    } finally {
      held.resolve()
      await initial
    }
  })

  test("failed PR reload releases comments, references, commits and context for retries", async () => {
    const held = deferred<void>()
    const started = deferred<void>()
    let pending = 0
    let retrying = false
    let failCore = false
    const wait = async () => {
      if (!retrying) {
        if (++pending === 4) started.resolve()
        await held.promise
      }
    }
    const summary = githubDataFixture.pulls.open.value!.items[0]!
    const session = createRepositorySession(
      loaders({
        pull: async () => {
          if (failCore) throw new Error("Core reload failed")
          return {
            ...summary,
            url: `https://github.com/owner/repo/pull/${summary.number}`,
            body: "Description",
            updatedAt: summary.createdAt,
            baseBranch: "main",
            headBranch: "feature",
            additions: 1,
            deletions: 0,
            changedFiles: 1,
            commitCount: githubDataFixture.commits.value!.items.length,
            commentCount: 2,
            labels: [],
            assignees: [],
            reviewers: [],
            mergeable: null,
          }
        },
        issueComments: async () => {
          await wait()
          return { items: structuredClone(issueCommentsFixture), hasMore: false }
        },
        issueReferences: async () => {
          await wait()
          return [issuePullReferenceFixture]
        },
        pullCommits: async () => {
          await wait()
          return structuredClone(githubDataFixture.commits.value!.items)
        },
        pullContext: async (): Promise<PullContext> => {
          await wait()
          return structuredClone(pullContextFixture)
        },
      }),
    )
    await session.load("owner/repo")
    const initial = session.loadPull(summary.number)
    try {
      await started.promise
      failCore = true
      retrying = true
      await session.loadPull(summary.number)
      const failed = session.pullDetail()!
      for (const resource of [failed.resource, failed.comments, failed.references, failed.commits, failed.context])
        expect(resource.status).toBe("error")
      await session.retryPullReferences()
      await session.retryPullCommits()
      await session.retryPullContext()
      await session.loadMorePullComments()
      const recovered = session.pullDetail()!
      for (const resource of [recovered.comments, recovered.references, recovered.commits, recovered.context])
        expect(resource.status).toBe("ready")
      expect(session.pullDetail()?.resource.status).toBe("error")
      held.resolve()
      await initial
      expect(session.pullDetail()?.context.status).toBe("ready")
    } finally {
      held.resolve()
      await initial
    }
  })

  test("issue comments fail independently, retry with deduplication, and preserve loaded pages", async () => {
    const initial = deferred<{ items: IssueComment[]; hasMore: boolean }>()
    const pages: number[] = []
    let metadataCalls = 0
    let failPage = true
    let failReferences = true
    let holdComments = false
    const lateComments = deferred<{ items: IssueComment[]; hasMore: boolean }>()
    const session = createRepositorySession(
      loaders({
        issue: async () => {
          metadataCalls++
          return issueDetailFixture
        },
        issueReferences: async () => {
          if (failReferences) throw new Error("References unavailable")
          return [issuePullReferenceFixture]
        },
        issueComments: async (_repository, _number, page = 1) => {
          pages.push(page)
          if (holdComments) return lateComments.promise
          if (pages.length === 1) return initial.promise
          if (page === 2 && failPage) throw new Error("Next comments unavailable")
          return { items: page === 1 ? [issueCommentsFixture[0]!] : issueCommentsFixture, hasMore: page === 1 }
        },
      }),
    )
    await session.load("anomalyco/opentui")
    const loading = session.loadIssue(issueDetailFixture.number)
    await Promise.resolve()
    expect(session.issueDetail()?.resource.status).toBe("ready")
    expect(session.issueDetail()?.comments.status).toBe("loading")
    await session.loadMoreIssueComments()
    expect(pages).toEqual([1])
    initial.reject(new Error("Comments unavailable"))
    await loading
    expect(session.issueDetail()?.resource.value).toBe(issueDetailFixture)
    expect(session.issueDetail()?.comments).toMatchObject({ status: "error", phase: "load" })
    expect(session.issueDetail()?.references).toMatchObject({ status: "error", message: "References unavailable" })
    await session.loadMoreIssueComments()
    expect(metadataCalls).toBe(1)
    await session.loadMoreIssueComments()
    expect(session.issueDetail()?.comments).toMatchObject({ status: "error", phase: "pagination" })
    expect(session.issueDetail()?.comments.value?.items).toEqual([issueCommentsFixture[0]!])
    failPage = false
    await session.loadMoreIssueComments()
    expect(pages).toEqual([1, 1, 2, 2])
    expect(session.issueDetail()?.comments.value?.items).toEqual(issueCommentsFixture)
    failReferences = false
    await session.retryIssueReferences()
    expect(session.issueDetail()?.references.value).toEqual([issuePullReferenceFixture])
    expect(metadataCalls).toBe(1)
    await session.loadIssue(issueDetailFixture.number)
    expect(pages).toEqual([1, 1, 2, 2, 1, 2])
    expect(session.issueDetail()?.comments.value?.items).toEqual(issueCommentsFixture)
    expect(metadataCalls).toBe(2)
    holdComments = true
    const obsolete = session.loadIssue(issueDetailFixture.number)
    await Promise.resolve()
    session.clearIssue()
    lateComments.resolve({ items: issueCommentsFixture, hasMore: false })
    await obsolete
    expect(session.issueDetail()).toBeUndefined()
  })

  test("creates issues in the loaded repository, shows them in the open list and refreshes it", async () => {
    const calls: Array<[number, string, string]> = []
    const created = { ...issueDetailFixture, number: 999, title: "Crash", state: "open" as const, createdAt: "2026-07-01T00:00:00Z" }
    let remote = structuredClone(githubDataFixture.issues.open.value!.items)
    let listReads = 0
    let countReads = 0
    const session = createRepositorySession(
      loaders({
        createIssue: async (repository, title, body) => {
          calls.push([repository.id!, title, body])
          return created
        },
        issues: async (_repository, state) => {
          if (state === "open") listReads++
          return { items: state === "open" ? remote : structuredClone(githubDataFixture.issues.closed.value!.items), hasMore: false }
        },
        workCounts: async () => {
          countReads++
          return { issues: 61, pulls: 24 }
        },
      }),
    )
    await expect(session.createIssue("Crash", "Steps")).rejects.toThrow("Wait for the repository to load")
    await session.load("anomalyco/opentui")
    const [reads, counts] = [listReads, countReads]
    remote = [{ number: 999, title: "Crash", author: created.author, createdAt: created.createdAt, state: "open" }, ...remote]
    expect(await session.createIssue("Crash", "Steps")).toBe(created)
    expect(calls).toEqual([[ready(session).data.repo.id!, "Crash", "Steps"]])
    expect(ready(session).data.issues.open.value?.items[0]).toMatchObject({ number: 999, title: "Crash" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(listReads).toBe(reads + 1)
    expect(countReads).toBe(counts + 1)
    expect(ready(session).data.issues.open.status).toBe("ready")
    expect(ready(session).data.issues.open.value?.items.filter((item) => item.number === 999)).toHaveLength(1)
  })

  test("creates pull requests, shows them at the top of the open list and refreshes it", async () => {
    const created = {
      number: 999,
      title: "Topic",
      author: "octocat",
      createdAt: "2026-07-01T00:00:00Z",
      state: "open",
      merged: false,
      draft: false,
    } as PullRequestDetail
    const calls: unknown[] = []
    let remote = structuredClone(githubDataFixture.pulls.open.value!.items)
    let listReads = 0
    let countReads = 0
    const session = createRepositorySession(
      loaders({
        createPull: async (repository, pull) => {
          calls.push([repository.id, pull])
          return created
        },
        pulls: async (_repository, state) => {
          if (state === "open") listReads++
          return { items: state === "open" ? remote : structuredClone(githubDataFixture.pulls.closed.value!.items), hasMore: false }
        },
        workCounts: async () => {
          countReads++
          return { issues: 61, pulls: 25 }
        },
      }),
    )
    const pull = { base: "main", head: "topic", title: "Topic", body: "Body" }
    await expect(session.createPull({ id: 1, nodeId: "R_1", nameWithOwner: "anomalyco/opentui" }, pull)).rejects.toThrow(
      "Wait for the repository to load",
    )
    await session.load("anomalyco/opentui")
    const [reads, counts] = [listReads, countReads]
    remote = [
      { number: 999, title: "Topic", author: "octocat", createdAt: created.createdAt, state: "open", merged: false, draft: false },
      ...remote,
    ]
    const repo = ready(session).data.repo
    expect(await session.createPull(repo, pull)).toBe(created)
    expect(calls).toEqual([[ready(session).data.repo.id, pull]])
    expect(ready(session).data.pulls.open.value?.items[0]).toMatchObject({ number: 999, title: "Topic" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(listReads).toBe(reads + 1)
    expect(countReads).toBe(counts + 1)
    expect(ready(session).data.pulls.open.status).toBe("ready")
    expect(ready(session).data.pulls.open.value?.items.filter((item) => item.number === 999)).toHaveLength(1)
  })

  test("compares pull request branches and finds an existing pull request in the loaded repository", async () => {
    const comparison = { status: "ahead" as const, aheadBy: 2, behindBy: 0, commits: 2, files: 3, additions: 4, deletions: 1 }
    const existing = {
      number: 12,
      title: "Topic",
      state: "open" as const,
      author: "octocat",
      createdAt: "2026-01-01T00:00:00Z",
      merged: false,
    }
    const calls: Array<[string, number, string, string]> = []
    let open: typeof existing | undefined = existing
    const session = createRepositorySession(
      loaders({
        comparePull: async (repository, base, head) => {
          calls.push(["compare", repository.id!, base, head])
          return comparison
        },
        openPull: async (repository, base, head) => {
          calls.push(["open", repository.id!, base, head])
          return open
        },
      }),
    )
    await expect(
      session.comparePullBranches({ id: 1, nodeId: "R_1", nameWithOwner: "anomalyco/opentui" }, "main", "topic"),
    ).rejects.toThrow("Wait for the repository to load")
    await session.load("anomalyco/opentui")
    const id = ready(session).data.repo.id!
    const repo = ready(session).data.repo
    expect(await session.comparePullBranches(repo, "main", "topic")).toEqual({ comparison, existing })
    open = undefined
    expect(await session.comparePullBranches(repo, "main", "topic")).toEqual({ comparison })
    expect(calls).toEqual([
      ["compare", id, "main", "topic"],
      ["open", id, "main", "topic"],
      ["compare", id, "main", "topic"],
      ["open", id, "main", "topic"],
    ])
  })

  test("loads issue templates once per repository and retries after a failure", async () => {
    const template = { name: "Bug", about: "", title: "", body: "" }
    let loads = 0
    let failing = true
    const session = createRepositorySession(
      loaders({
        issueTemplates: async () => {
          loads++
          if (failing) throw new Error("Forbidden")
          return [template]
        },
      }),
    )
    expect(await session.loadIssueTemplates()).toEqual([])
    await session.load("anomalyco/opentui")
    await expect(session.loadIssueTemplates()).rejects.toThrow("Forbidden")
    failing = false
    expect(await session.loadIssueTemplates()).toEqual([template])
    expect(await session.loadIssueTemplates()).toEqual([template])
    expect(loads).toBe(2)
  })

  test("loads pull request templates for the given base repository, once each, retrying after a failure", async () => {
    const template = { filename: "pull_request_template.md", body: "## Summary" }
    const upstream = { id: 77, nodeId: "R_77", nameWithOwner: "upstream/opentui", defaultBranch: "dev" }
    const targets: number[] = []
    let failing = true
    const session = createRepositorySession(
      loaders({
        pullTemplates: async (target) => {
          targets.push(target.id)
          if (failing) throw new Error("Forbidden")
          return [template]
        },
      }),
    )
    expect(await session.loadPullTemplates(upstream)).toEqual([])
    await session.load("anomalyco/opentui")
    await expect(session.loadPullTemplates(upstream)).rejects.toThrow("Forbidden")
    failing = false
    expect(await session.loadPullTemplates(upstream)).toEqual([template])
    expect(await session.loadPullTemplates(upstream)).toEqual([template])
    const repo = ready(session).data.repo
    expect(await session.loadPullTemplates({ ...repo })).toEqual([template])
    expect(targets).toEqual([77, 77, repo.id])
  })

  test("confirmed comments survive in-flight pagination and refreshes without duplicates", async () => {
    const first = issueCommentsFixture[0]!
    const posted = { ...first, id: 9000, body: "A new comment", createdAt: "2026-07-01T00:00:00Z" }
    const next = deferred<{ items: IssueComment[]; hasMore: boolean }>()
    let paginationPending = true
    const session = createRepositorySession(
      loaders({
        issueComments: async (_repository, _number, page = 1) =>
          page === 2 && paginationPending ? next.promise : { items: page === 3 ? [posted] : [first], hasMore: page < 3 },
        createIssueComment: async () => posted,
      }),
    )
    await session.load("anomalyco/opentui")
    await session.loadIssue(issueDetailFixture.number)
    const pagination = session.loadMoreIssueComments()
    session.updateIssueDraft(issueDetailFixture.number, { body: posted.body })
    await session.submitIssueAction(issueDetailFixture.number, "comment")
    expect(session.issueDetail()?.resource.value?.commentCount).toBe(issueDetailFixture.commentCount + 1)
    expect(session.issueDetail()?.comments.value?.items).toContainEqual(posted)
    expect(session.issueAction(issueDetailFixture.number).body).toBe("")
    paginationPending = false
    next.resolve({ items: [first], hasMore: true })
    await pagination
    await session.loadIssue(issueDetailFixture.number)
    expect(session.issueDetail()?.comments.value?.page).toBe(2)
    expect(session.issueDetail()?.comments.value?.items).toContainEqual(posted)
    await session.loadMoreIssueComments()
    expect(session.issueDetail()?.comments.value?.items.filter((comment) => comment.id === posted.id)).toHaveLength(1)
    expect(session.issueDetail()?.comments.value?.hasMore).toBe(false)
  })

  test("an issue metadata read started during posting cannot undo confirmed comment metadata", async () => {
    const number = issueDetailFixture.number
    const posted = { ...issueCommentsFixture[0]!, id: 9010, body: "Overlapping comment", createdAt: "2026-07-01T00:00:00Z" }
    const write = deferred<IssueComment>()
    const header = deferred<IssueDetail>()
    let refreshing = false
    const session = createRepositorySession(
      loaders({
        issue: async () => (refreshing ? header.promise : structuredClone(issueDetailFixture)),
        createIssueComment: async () => write.promise,
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(number)
    session.updateIssueDraft(number, { body: posted.body })
    const posting = session.submitIssueAction(number, "comment")
    refreshing = true
    const reloading = session.loadIssue(number)
    write.resolve(posted)
    await posting
    header.resolve(structuredClone(issueDetailFixture))
    await reloading
    expect(session.issueDetail()?.resource.value).toMatchObject({
      commentCount: issueDetailFixture.commentCount + 1,
      updatedAt: posted.createdAt,
    })
    expect(session.issueDetail()?.comments.value?.items.filter((item) => item.id === posted.id)).toHaveLength(1)
  })

  test("an overlapping issue comment confirmation preserves refreshed lock, permissions, state and title", async () => {
    const number = issueDetailFixture.number
    const posted = { ...issueCommentsFixture[0]!, id: 9011, body: "Overlapping comment", createdAt: "2026-07-01T00:00:00Z" }
    for (const permission of [false, undefined]) {
      const write = deferred<IssueComment>()
      const header = deferred<IssueDetail>()
      let refreshing = false
      let writes = 0
      const session = createRepositorySession(
        loaders({
          issue: async () => (refreshing ? header.promise : structuredClone(issueDetailFixture)),
          createIssueComment: async () => {
            writes++
            return write.promise
          },
        }),
      )
      await session.load("owner/repo")
      await session.loadIssue(number)
      session.updateIssueDraft(number, { body: posted.body })
      const posting = session.submitIssueAction(number, "comment")
      refreshing = true
      const refresh = session.loadIssue(number)
      write.resolve(posted)
      await posting
      // A confirmed comment must not promote the in-flight reload to a usable resource.
      expect(session.issueDetail()?.resource.status).toBe("loading")
      expect(session.issueDetail()?.resource.value?.commentCount).toBe(issueDetailFixture.commentCount + 1)
      session.updateIssueDraft(number, { body: "Wait for refreshed permission" })
      await expect(session.submitIssueAction(number, "comment")).rejects.toThrow("Reload the issue successfully")
      header.resolve({
        ...structuredClone(issueDetailFixture),
        state: "closed",
        title: "Fresh server title",
        locked: true,
        permissions: permission === undefined ? undefined : { ...issueDetailFixture.permissions!, comment: permission },
      })
      await refresh
      expect(session.issueDetail()?.resource).toMatchObject({
        status: "ready",
        value: {
          state: "closed",
          title: "Fresh server title",
          locked: true,
          commentCount: issueDetailFixture.commentCount + 1,
          updatedAt: posted.createdAt,
        },
      })
      expect(session.issueDetail()?.resource.value?.permissions?.comment).toBe(permission)
      session.updateIssueDraft(number, { body: "Do not post with stale permission" })
      await expect(session.submitIssueAction(number, "comment")).rejects.toThrow("permission")
      expect(writes).toBe(1)
    }
  })

  test("an overlapping stale issue read cannot undo a confirmed state write", async () => {
    const number = issueDetailFixture.number
    const write = deferred<IssueDetail>()
    const read = deferred<IssueDetail>()
    let reads = 0
    const session = createRepositorySession(
      loaders({
        issue: async () => (++reads === 1 ? structuredClone(issueDetailFixture) : read.promise),
        updateIssueState: async () => write.promise,
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(number)
    const writing = session.submitIssueAction(number, "close")
    const refreshing = session.loadIssue(number)
    write.resolve({ ...issueDetailFixture, state: "closed", stateReason: "completed", title: "Title returned by the write" })
    await writing
    read.resolve(structuredClone(issueDetailFixture))
    await refreshing
    // The read that began before the write is discarded in favour of GitHub's response to the write.
    expect(session.issueDetail()?.resource).toMatchObject({
      status: "ready",
      value: { state: "closed", title: "Title returned by the write" },
    })
    expect(reads).toBe(2)
  })

  test("a failed issue reload cannot reuse previously loaded write permissions", async () => {
    let failReload = false
    let writes = 0
    const session = createRepositorySession(
      loaders({
        issue: async () => {
          if (failReload) throw new Error("Access revoked")
          return structuredClone(issueDetailFixture)
        },
        createIssueComment: async () => {
          writes++
          return issueCommentsFixture[0]!
        },
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(issueDetailFixture.number)
    session.updateIssueDraft(issueDetailFixture.number, { body: "Preserved draft" })
    failReload = true
    await session.loadIssue(issueDetailFixture.number)
    expect(session.issueDetail()?.resource.status).toBe("error")
    await expect(session.submitIssueAction(issueDetailFixture.number, "comment")).rejects.toThrow("Reload the issue successfully")
    expect(writes).toBe(0)
    expect(session.issueAction(issueDetailFixture.number).body).toBe("Preserved draft")
  })

  test("comment-and-close preserves failures and retries only the unconfirmed state change", async () => {
    const number = issueDetailFixture.number
    const posted = { ...issueCommentsFixture[0]!, id: 9001, body: "Resolved", createdAt: "2026-07-01T00:00:00Z" }
    let remote = { ...issueDetailFixture }
    let commentCalls = 0
    let stateCalls = 0
    const reasons: unknown[] = []
    const session = createRepositorySession(
      loaders({
        issue: async () => remote,
        issues: async (_repository, state) => ({ items: remote.state === state ? [remote] : [], hasMore: false }),
        createIssueComment: async () => {
          if (++commentCalls === 1) throw new Error("Comment denied")
          return posted
        },
        updateIssueState: async (_repository, _number, state, reason) => {
          stateCalls++
          reasons.push(reason)
          if (stateCalls === 1) throw new Error("Closing denied")
          remote = { ...remote, state, stateReason: reason, commentCount: remote.commentCount + 1 }
          return remote
        },
      }),
    )
    await session.load("anomalyco/opentui")
    await session.loadIssue(number)
    session.updateIssueDraft(number, { body: posted.body, reason: "not_planned" })
    await expect(session.submitIssueAction(number, "close")).rejects.toThrow("Comment denied")
    expect(stateCalls).toBe(0)
    expect(session.issueAction(number).body).toBe(posted.body)
    await expect(session.submitIssueAction(number, "close")).rejects.toThrow("Comment posted, but closing failed")
    expect(session.issueAction(number)).toMatchObject({ body: "", retry: "close", operation: { status: "error" } })
    expect(session.issueDetail()?.resource.value?.state).toBe("open")
    expect(session.issueDetail()?.comments.value?.items).toContainEqual(posted)
    session.clearIssue()
    await session.loadIssue(number)
    expect(session.issueAction(number).retry).toBe("close")
    session.updateIssueDraft(number, { body: "Do not repost", reason: "completed" })
    expect(session.issueAction(number).body).toBe("")
    session.prepareIssueAction(number, "close")
    expect(session.issueAction(number).retry).toBe("close")
    session.prepareIssueAction(number, "reopen")
    expect(session.issueAction(number).retry).toBeUndefined()
    expect(session.issueAction(number)).toMatchObject({ body: "", reason: "completed", operation: { status: "idle" } })
    session.prepareIssueAction(number, "close")
    expect(session.issueAction(number).reason).toBe("not_planned")
    await session.submitIssueAction(number, "close")
    expect(commentCalls).toBe(2)
    expect(stateCalls).toBe(2)
    expect(reasons).toEqual(["not_planned", "not_planned"])
    expect(session.issueDetail()?.resource.value?.state).toBe("closed")
    expect(session.issueAction(number)).toMatchObject({ body: "", operation: { status: "idle" } })
    expect(session.issueAction(number).retry).toBeUndefined()
    expect(ready(session).data.issues.open.value?.items).toEqual([])
    expect(ready(session).data.issues.closed.value?.items.map((issue) => issue.number)).toEqual([number])
  })

  test("issue actions prevent duplicate writes and stay scoped to their original repository", async () => {
    const number = issueDetailFixture.number
    const pending = deferred<IssueComment>()
    const posted = { ...issueCommentsFixture[0]!, id: 9002, body: "Original repository draft" }
    const calls: string[] = []
    const session = createRepositorySession(
      loaders({
        createIssueComment: async (repository) => {
          calls.push(repository.nameWithOwner)
          return pending.promise
        },
      }),
    )
    await session.load("owner/original")
    await session.loadIssue(number)
    session.updateIssueDraft(number, { body: posted.body })
    session.clearIssue()
    await session.loadIssue(number)
    expect(session.issueAction(number).body).toBe(posted.body)
    const submission = session.submitIssueAction(number, "comment")
    await expect(session.submitIssueAction(number, "comment")).rejects.toThrow("already in progress")
    await session.load("owner/other")
    await session.loadIssue(number)
    session.updateIssueDraft(number, { body: "Other repository draft" })
    pending.resolve(posted)
    await submission
    expect(calls).toEqual(["owner/original"])
    expect(session.issueAction(number).body).toBe("Other repository draft")
    expect(session.issueDetail()?.comments.value?.items.some((comment) => comment.id === posted.id)).toBe(false)
    expect(session.issueDetail()?.resource.value?.commentCount).toBe(issueDetailFixture.commentCount)
  })

  test("duplicate marking preserves comment drafts, confirms state, and supports reopening", async () => {
    const number = issueDetailFixture.number
    let remote = { ...issueDetailFixture }
    const pending = deferred<IssueDetail>()
    const targets: number[] = []
    let commentCalls = 0
    const session = createRepositorySession(
      loaders({
        issue: async () => remote,
        issues: async (_repository, state) => ({ items: remote.state === state ? [remote] : [], hasMore: false }),
        createIssueComment: async () => {
          commentCalls++
          return issueCommentsFixture[0]!
        },
        markIssueDuplicate: async (_repository, _number, target) => {
          targets.push(target)
          if (targets.length === 1) throw new Error("Duplicate marking denied")
          return pending.promise
        },
        updateIssueState: async (_repository, _number, state) => {
          remote = { ...remote, state, stateReason: "reopened" }
          return remote
        },
      }),
    )
    await session.load("anomalyco/opentui")
    await session.loadIssue(number)
    session.updateIssueDraft(number, { body: "An unrelated comment draft", duplicateTarget: `#${number}` })
    await expect(session.submitIssueAction(number, "duplicate")).rejects.toThrow("duplicate of itself")
    expect(targets).toEqual([])
    session.updateIssueDraft(number, { duplicateTarget: "#123" })
    await expect(session.submitIssueAction(number, "duplicate")).rejects.toThrow("Duplicate marking denied")
    expect(session.issueDetail()?.resource.value?.state).toBe("open")
    expect(session.issueAction(number)).toMatchObject({ body: "An unrelated comment draft", duplicateTarget: "#123" })
    const marking = session.submitIssueAction(number, "duplicate")
    await expect(session.submitIssueAction(number, "duplicate")).rejects.toThrow("already in progress")
    remote = { ...remote, state: "closed", stateReason: "duplicate" }
    pending.resolve(remote)
    expect(await marking).toMatchObject({ duplicateOf: 123, issue: { state: "closed", stateReason: "duplicate" } })
    expect(targets).toEqual([123, 123])
    expect(commentCalls).toBe(0)
    expect(session.issueAction(number)).toMatchObject({
      body: "An unrelated comment draft",
      duplicateTarget: "",
      operation: { status: "idle" },
    })
    expect(ready(session).data.issues.open.value?.items).toEqual([])
    expect(ready(session).data.issues.closed.value?.items.map((issue) => issue.number)).toEqual([number])
    // The user clears the optional comment before confirming reopening.
    session.updateIssueDraft(number, { body: "" })
    await session.submitIssueAction(number, "reopen")
    expect(session.issueDetail()?.resource.value?.state).toBe("open")
    expect(ready(session).data.issues.open.value?.items.map((issue) => issue.number)).toEqual([number])
    expect(ready(session).data.issues.closed.value?.items).toEqual([])
    expect(commentCalls).toBe(0)
  })

  test("assignment preserves comment drafts, guards writes and reconciles without stale reads", async () => {
    const number = issueDetailFixture.number
    let remote: IssueDetail = {
      ...issueDetailFixture,
      state: "closed",
      permissions: { ...issueDetailFixture.permissions!, comment: false },
    }
    const pending = deferred<IssueDetail>()
    const stale = deferred<IssueDetail>()
    let staleRead = false
    let fail = true
    let commentCalls = 0
    const updates: AssigneeChanges[] = []
    const currents: (readonly string[] | undefined)[] = []
    const candidates = Array.from({ length: 11 }, (_, index) => `user${index}`)
    const session = createRepositorySession(
      loaders({
        issue: async () => (staleRead ? stale.promise : remote),
        issues: async (_repository, state) => ({ items: remote.state === state ? [remote] : [], hasMore: false }),
        assignableUsers: async () => ({ items: ["octocat", ...candidates].map((login) => ({ login })), hasMore: false }),
        createIssueComment: async () => {
          commentCalls++
          return issueCommentsFixture[0]!
        },
        updateIssueAssignees: async (_repository, _number, changes, current) => {
          updates.push(changes)
          currents.push(current)
          if (fail) throw new Error("Assignment denied")
          if (!changes.add.length) return pending.promise
          remote = { ...remote, assignees: [...remote.assignees.filter((login) => !changes.remove.includes(login)), ...changes.add] }
          return remote
        },
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(number)
    session.updateIssueDraft(number, { body: "Unrelated comment draft" })
    session.prepareIssueAction(number, "assignees")
    expect(session.issueAction(number).selectedAssignees).toEqual(remote.assignees)
    session.updateIssueDraft(number, { selectedAssignees: ["invented"] })
    await expect(session.submitIssueAction(number, "assignees")).rejects.toThrow("suggested")
    await session.loadAssignableUsers!()
    session.updateIssueDraft(number, { selectedAssignees: candidates })
    await expect(session.submitIssueAction(number, "assignees")).rejects.toThrow("at most 10")
    expect(updates).toHaveLength(0)
    session.updateIssueDraft(number, { selectedAssignees: [] })
    await expect(session.submitIssueAction(number, "assignees")).rejects.toThrow("Assignment denied")
    expect(session.issueAction(number).selectedAssignees).toEqual([])
    // The failed removal's outcome is unknown, so the retry sends it again.
    expect(session.issueAction(number).uncertainAssignees).toEqual(["max", "jane"])
    // The client orders requests using the issue's current assignees.
    expect(currents.at(-1)).toEqual(["max", "jane"])
    fail = false
    const saving = session.submitIssueAction(number, "assignees")
    await expect(session.submitIssueAction(number, "assignees")).rejects.toThrow("already in progress")
    session.updateIssueDraft(number, { selectedAssignees: ["octocat"] })
    expect(session.issueAction(number).selectedAssignees).toEqual([])
    staleRead = true
    const reading = session.loadIssue(number)
    const old = remote
    remote = { ...remote, assignees: [] }
    pending.resolve(remote)
    await saving
    stale.resolve(old)
    await reading
    expect(session.issueDetail()?.resource.value).toMatchObject({ assignees: [], title: old.title, body: old.body, labels: old.labels })
    expect(ready(session).data.issues.closed.value?.items.some((item) => item.number === number)).toBe(true)
    const clear = { add: [], remove: ["max", "jane"] }
    expect(updates).toEqual([clear, clear])
    expect(session.issueAction(number).uncertainAssignees).toBeUndefined()
    session.prepareIssueAction(number, "assignees")
    session.updateIssueDraft(number, { selectedAssignees: ["octocat", "OCTOCAT"] })
    await session.submitIssueAction(number, "assignees")
    expect(updates).toEqual([clear, clear, { add: ["octocat"], remove: [] }])
    // An unchanged selection saves without a request.
    session.prepareIssueAction(number, "assignees")
    expect(await session.submitIssueAction(number, "assignees")).toEqual({})
    expect(updates).toHaveLength(3)
    expect(session.issueDetail()?.resource.value?.assignees).toEqual(["octocat"])
    // A reload can drop earlier pages; users GitHub already listed stay selectable.
    candidates.length = 0
    await session.reloadAssignableUsers!()
    expect(session.assignableUsers!()?.value?.items).toEqual([{ login: "octocat" }])
    session.prepareIssueAction(number, "assignees")
    session.updateIssueDraft(number, { selectedAssignees: ["octocat", "user3"] })
    await session.submitIssueAction(number, "assignees")
    expect(updates.at(-1)).toEqual({ add: ["user3"], remove: [] })
    expect(updates).toHaveLength(4)
    expect(session.issueAction(number).body).toBe("Unrelated comment draft")
    expect(commentCalls).toBe(0)
    staleRead = false
    remote = { ...remote, permissions: { ...remote.permissions!, assignees: false } }
    await session.loadIssue(number)
    session.prepareIssueAction(number, "assignees")
    expect(session.issueAction(number).selectedAssignees).toEqual(["octocat", "user3"])
    await expect(session.submitIssueAction(number, "assignees")).rejects.toThrow("permission")
    expect(updates).toHaveLength(4)
  })

  test("assignable users cache by repository, continue by cursor, dedupe pages, retry the failed page, reload, and guard concurrent requests", async () => {
    type UserPage = { items: AssignableUser[]; hasMore: boolean; cursor?: string }
    const users = (...logins: string[]) => logins.map((login) => ({ login }))
    const first = deferred<UserPage>()
    let firstPage = first.promise
    const calls: [string, number | undefined, string | undefined][] = []
    let fail = true
    const session = createRepositorySession(
      loaders({
        assignableUsers: async ({ nameWithOwner: repository }, page, _options, after) => {
          calls.push([repository, page, after])
          if (repository === "owner/repo" && page === 1) return firstPage
          if (repository === "owner/other") return { items: users("other"), hasMore: false }
          if (fail) throw new Error("Try again")
          return {
            items: [
              { login: "ALICE", name: "Alice" },
              { login: "bob", name: "Bob" },
            ],
            hasMore: false,
          }
        },
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(issueDetailFixture.number)
    session.prepareIssueAction(issueDetailFixture.number, "assignees")
    await session.loadAssignableUsers!()
    expect(calls).toEqual([["owner/repo", 1, undefined]])
    await session.load("owner/other")
    expect(session.assignableUsers!()).toBeUndefined()
    await session.loadAssignableUsers!()
    first.resolve({ items: users("alice"), hasMore: true, cursor: "c1" })
    await first.promise
    await Promise.resolve()
    expect(session.assignableUsers!()?.value?.items).toEqual(users("other"))
    await session.load("owner/repo")
    expect(session.assignableUsers!()?.value?.items).toEqual(users("alice"))
    await session.loadIssue(issueDetailFixture.number)
    session.prepareIssueAction(issueDetailFixture.number, "assignees")
    expect(calls).toHaveLength(2)
    await session.loadAssignableUsers!()
    expect(session.assignableUsers!()).toMatchObject({
      status: "error",
      value: { page: 1, items: users("alice"), hasMore: true, cursor: "c1" },
    })
    fail = false
    await session.loadAssignableUsers!()
    expect(session.assignableUsers!()).toEqual({
      status: "ready",
      value: { page: 2, items: [{ login: "alice" }, { login: "bob", name: "Bob" }], hasMore: false },
    })
    await session.loadAssignableUsers!()
    expect(calls).toEqual([
      ["owner/repo", 1, undefined],
      ["owner/other", 1, undefined],
      ["owner/repo", 2, "c1"],
      ["owner/repo", 2, "c1"],
    ])
    // Reloading starts over from the first page, keeping the old list visible until it arrives.
    const reloaded = deferred<UserPage>()
    firstPage = reloaded.promise
    const reloading = session.reloadAssignableUsers!()
    expect(session.assignableUsers!()).toMatchObject({
      status: "loading",
      value: { items: [{ login: "alice" }, { login: "bob", name: "Bob" }] },
    })
    reloaded.resolve({ items: users("reloaded"), hasMore: false })
    await reloading
    expect(session.assignableUsers!()?.value?.items).toEqual(users("reloaded"))
    expect(calls.at(-1)).toEqual(["owner/repo", 1, undefined])
    firstPage = Promise.resolve({ items: users("new-collaborator"), hasMore: false })
    await session.refresh()
    expect(session.assignableUsers!()).toBeUndefined()
    await session.loadAssignableUsers!()
    expect(session.assignableUsers!()?.value?.items).toEqual(users("new-collaborator"))
    const late = deferred<UserPage>()
    firstPage = late.promise
    await session.refresh()
    const loading = session.loadAssignableUsers!()
    await session.refresh()
    late.resolve({ items: users("stale"), hasMore: false })
    await loading
    expect(session.assignableUsers!()).toBeUndefined()
  })

  test("loads commit details on demand and ignores obsolete responses", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<CommitDetail>>>()
    const session = createRepositorySession(
      loaders({
        commit: async (_repository, sha) => {
          const request = deferred<CommitDetail>()
          pending.set(sha, request)
          return request.promise
        },
      }),
    )
    await session.load("anomalyco/opentui")
    expect(pending.size).toBe(0)

    const first = session.loadCommit("first")
    const second = session.loadCommit("second")
    pending.get("second")!.resolve({ ...commitDetailFixture, sha: "second" })
    await second
    pending.get("first")!.reject(new Error("Obsolete failure"))
    await first
    expect(session.commitDetail()?.resource.value?.sha).toBe("second")
    expect(session.commitDetail()?.resource.status).toBe("ready")

    const closed = session.loadCommit("closed")
    session.clearCommit()
    pending.get("closed")!.resolve({ ...commitDetailFixture, sha: "closed" })
    await closed
    expect(session.commitDetail()).toBeUndefined()

    const switched = session.loadCommit("switched")
    await session.load("owner/another-repo")
    pending.get("switched")!.resolve({ ...commitDetailFixture, sha: "switched" })
    await switched
    expect(session.commitDetail()).toBeUndefined()
  })

  test("retains commit files on pagination failure and retries the same page", async () => {
    const requests: number[] = []
    let fail = true
    const session = createRepositorySession(
      loaders({
        commit: async (_repository, _sha, page = 1) => {
          requests.push(page)
          if (page === 2 && fail) throw new Error("Files unavailable")
          return {
            ...commitDetailFixture,
            files: {
              page,
              hasMore: page === 1,
              items: page === 1 ? [commitDetailFixture.files.items[0]!] : [commitDetailFixture.files.items[1]!],
            },
          }
        },
      }),
    )
    await session.load("anomalyco/opentui")
    await session.loadCommit(commitDetailFixture.sha)
    await session.loadMoreCommitFiles()
    expect(session.commitDetail()?.resource).toMatchObject({
      status: "error",
      phase: "pagination",
      message: "Files unavailable",
    })
    expect(session.commitDetail()?.resource.value?.files.items).toHaveLength(1)
    fail = false
    await session.loadMoreCommitFiles()
    expect(requests).toEqual([1, 2, 2])
    expect(session.commitDetail()?.resource.value?.files.items).toEqual(commitDetailFixture.files.items)
    expect(session.commitDetail()?.resource.value?.files.hasMore).toBe(false)

    await session.loadCommit(commitDetailFixture.sha)
    expect(requests).toEqual([1, 2, 2, 1, 2])
    expect(session.commitDetail()?.resource.value?.files.items).toEqual(commitDetailFixture.files.items)
  })

  test("renders metadata before child resources settle", async () => {
    const pending = deferred<{ items: CommitSummary[]; hasMore: boolean }>()
    let metadataCalls = 0
    const session = createRepositorySession(
      loaders({
        metadata: async () => {
          metadataCalls++
          return structuredClone(githubDataFixture.repo)
        },
        commits: async () => pending.promise,
      }),
    )

    const load = session.load("anomalyco/opentui")
    await Promise.resolve()
    await Promise.resolve()

    const state = ready(session)
    expect(state.data.repo.nameWithOwner).toBe("anomalyco/opentui")
    expect(state.data.commits.status).toBe("loading")
    expect(state.data.documents.value?.[0]?.label).toBe("README")
    await session.refresh()
    expect(metadataCalls).toBe(1)

    pending.resolve({ items: [], hasMore: false })
    await load
    expect(ready(session).data.commits.status).toBe("ready")
  })

  test("keeps resource and document failures independent and retries only the failed file", async () => {
    const defaults = loaders()
    let failDocument = true
    const documentCalls: string[] = []
    const session = createRepositorySession(
      loaders({
        document: async (repository, source) => {
          documentCalls.push(source.path)
          if (failDocument && source.path === "CODE_OF_CONDUCT.md") throw new Error("Code of conduct unavailable")
          return defaults.document(repository, source)
        },
        issues: async (_repository, state) => {
          if (state === "open") throw new Error("Open issues unavailable")
          return { items: [], hasMore: false }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    const state = ready(session)
    expect(state.data.issues.open.status).toBe("error")
    expect(state.data.issues.closed.status).toBe("ready")
    expect(state.data.commits.status).toBe("ready")
    expect(state.data.pulls.open.status).toBe("ready")
    expect(state.data.documents.value?.[0]?.resource.status).toBe("ready")
    const failed = state.data.documents.value!.find((document) => document.path === "CODE_OF_CONDUCT.md")!
    expect(failed.resource.status).toBe("error")
    failDocument = false
    documentCalls.length = 0
    await session.retryResource({ kind: "document", id: failed.id })
    expect(documentCalls).toEqual(["CODE_OF_CONDUCT.md"])
    expect(ready(session).data.documents.value?.find((document) => document.id === failed.id)?.resource.status).toBe("ready")
  })

  test("retries only the selected resource", async () => {
    let issueCalls = 0
    let runCalls = 0
    const session = createRepositorySession(
      loaders({
        issues: async (_repository, state) => {
          issueCalls++
          if (state === "open" && issueCalls === 1) throw new Error("Temporary failure")
          return { items: [], hasMore: false }
        },
        runs: async () => {
          runCalls++
          return { items: [], hasMore: false }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    const initialRuns = runCalls
    await session.retryResource({ kind: "issues", state: "open" })
    expect(ready(session).data.issues.open.status).toBe("ready")
    expect(runCalls).toBe(initialRuns)
  })

  test("ignores older repository resources", async () => {
    const defaults = loaders()
    const firstDocuments = deferred<RepositoryDocument[]>()
    const documentCalls: string[] = []
    const firstCommits = deferred<{ items: CommitSummary[]; hasMore: boolean }>()
    const session = createRepositorySession(
      loaders({
        metadata: async (repository) => ({ ...githubDataFixture.repo, nameWithOwner: repository }),
        documents: async (repo, branch) =>
          repo.nameWithOwner === "first/repository" ? firstDocuments.promise : defaults.documents(repo, branch),
        document: async (repository, source) => {
          documentCalls.push(source.repository)
          return defaults.document(repository, source)
        },
        commits: async ({ nameWithOwner: repository }) =>
          repository === "first/repository" ? firstCommits.promise : { items: [], hasMore: false },
      }),
    )

    const first = session.load("first/repository")
    await Promise.resolve()
    await session.load("second/repository")
    firstDocuments.resolve(await defaults.documents({ ...githubDataFixture.repo, nameWithOwner: "first/repository" }, "main"))
    firstCommits.resolve({
      items: [{ sha: "stale", message: "stale", author: "ghost", date: "" }],
      hasMore: false,
    })
    await first

    const state = ready(session)
    expect(state.repository).toBe("second/repository")
    expect(state.data.commits.value?.items).toEqual([])
    expect(documentCalls.every((repository) => repository === "second/repository")).toBe(true)
    expect(state.data.documents.value?.[0]?.repository).toBe("second/repository")
  })

  test("refresh retains stale values when one resource fails", async () => {
    let failRuns = false
    const session = createRepositorySession(
      loaders({
        runs: async () => {
          if (failRuns) throw new Error("Runs unavailable")
          return { items: structuredClone(githubDataFixture.runs.value!.items), hasMore: false }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    const oldRuns = ready(session).data.runs.value
    failRuns = true
    await session.refresh()

    const state = ready(session)
    expect(state.data.runs.status).toBe("error")
    expect(state.data.runs.value).toEqual(oldRuns)
    expect(state.data.commits.status).toBe("ready")
  })

  test("retries an initial branch failure from page one", async () => {
    const pages: number[] = []
    const session = createRepositorySession(
      loaders({
        branches: async (_repository, _fallback, page = 1) => {
          pages.push(page)
          if (pages.length === 1) throw new Error("Branches unavailable")
          return { items: ["main"], hasMore: false }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    const failed = ready(session).data.branches
    expect(failed.status).toBe("error")
    if (failed.status !== "error") throw new Error("Expected initial branch error")
    expect(failed.phase).toBe("load")

    await session.retryResource({ kind: "branches" })
    expect(pages).toEqual([1, 1])
    expect(ready(session).data.branches.value).toEqual({ items: ["main"], page: 1, hasMore: false })
  })

  test("paginates branches with deduplication and blocks duplicate requests", async () => {
    let calls = 0
    const pending = deferred<{ items: string[]; hasMore: boolean }>()
    const session = createRepositorySession(
      loaders({
        branches: async (_repository, _fallback, page) => {
          calls++
          return page === 2 ? pending.promise : { items: ["main", "shared"], hasMore: true }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    const pagination = session.loadMoreBranches()
    void session.loadMoreBranches()
    const loading = ready(session).data.branches
    expect(calls).toBe(2)
    expect(loading.status).toBe("loading")
    expect(loading.value?.items).toEqual(["main", "shared"])

    pending.resolve({ items: ["shared", "next", "next"], hasMore: false })
    await pagination

    const branches = ready(session).data.branches
    expect(branches.status).toBe("ready")
    expect(branches.value).toEqual({ items: ["main", "shared", "next"], page: 2, hasMore: false })
  })

  test("retries failed branch pagination without discarding loaded branches", async () => {
    let secondPageCalls = 0
    const session = createRepositorySession(
      loaders({
        branches: async (_repository, _fallback, page) => {
          if (page !== 2) return { items: ["main"], hasMore: true }
          secondPageCalls++
          if (secondPageCalls === 1) throw new Error("Branches unavailable")
          return { items: ["next"], hasMore: false }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    await session.loadMoreBranches()
    const failed = ready(session).data.branches
    expect(failed.status).toBe("error")
    if (failed.status !== "error") throw new Error("Expected branch pagination error")
    expect(failed.phase).toBe("pagination")
    expect(failed.value?.items).toEqual(["main"])

    await session.retryResource({ kind: "branches" })
    const branches = ready(session).data.branches
    expect(secondPageCalls).toBe(2)
    expect(branches.status).toBe("ready")
    expect(branches.value).toEqual({ items: ["main", "next"], page: 2, hasMore: false })
  })

  test("paginates with full-SHA deduplication and blocks duplicates", async () => {
    const first = structuredClone(githubDataFixture.commits.value!.items[0]!)
    let calls = 0
    const pending = deferred<{ items: CommitSummary[]; hasMore: boolean }>()
    const session = createRepositorySession(
      loaders({
        commits: async (_repository, _branch, page) => {
          calls++
          return page === 2 ? pending.promise : { items: [first], hasMore: true }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    const pagination = session.loadMoreCommits()
    void session.loadMoreCommits()
    expect(calls).toBe(2)
    pending.resolve({
      items: [first, { sha: "b".repeat(40), message: "next", author: "octocat", date: "" }],
      hasMore: false,
    })
    await pagination

    const commits = ready(session).data.commits.value!
    expect(commits.items).toHaveLength(2)
    expect(commits.items[0]?.sha).toHaveLength(40)
    expect(commits.page).toBe(2)
  })

  test("retries the failed pagination page without discarding loaded items", async () => {
    let secondPageCalls = 0
    const session = createRepositorySession(
      loaders({
        commits: async (_repository, _branch, page) => {
          if (page !== 2) return { items: [structuredClone(githubDataFixture.commits.value!.items[0]!)], hasMore: true }
          secondPageCalls++
          if (secondPageCalls === 1) throw new Error("Page unavailable")
          return {
            items: [{ sha: "c".repeat(40), message: "retried", author: "octocat", date: "" }],
            hasMore: false,
          }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    await session.loadMoreCommits()
    expect(ready(session).data.commits.status).toBe("error")
    await session.retryResource({ kind: "commits" })

    const commits = ready(session).data.commits
    expect(secondPageCalls).toBe(2)
    expect(commits.status).toBe("ready")
    expect(commits.value?.page).toBe(2)
    expect(commits.value?.items.map((commit) => commit.message)).toEqual(["fix: avoid duplicate key events", "retried"])
  })

  test("refreshes every page already loaded", async () => {
    const pages: number[] = []
    const session = createRepositorySession(
      loaders({
        commits: async (_repository, _branch, page = 1) => {
          pages.push(page)
          return {
            items: [{ sha: String(page).repeat(40), message: `page ${page}`, author: "octocat", date: "" }],
            hasMore: page === 1,
          }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    await session.loadMoreCommits()
    pages.length = 0
    await session.refresh()

    expect(pages).toEqual([1, 2])
    expect(ready(session).data.commits.value?.items.map((commit) => commit.message)).toEqual(["page 1", "page 2"])
    expect(ready(session).data.commits.value?.page).toBe(2)
  })

  test("ignores stale pagination after changing repositories", async () => {
    const pending = deferred<{ items: CommitSummary[]; hasMore: boolean }>()
    const session = createRepositorySession(
      loaders({
        metadata: async (repository) => ({ ...githubDataFixture.repo, nameWithOwner: repository }),
        commits: async ({ nameWithOwner: repository }, _branch, page) =>
          page === 2
            ? pending.promise
            : { items: [{ sha: repository.padEnd(40, "0"), message: repository, author: "octocat", date: "" }], hasMore: true },
      }),
    )

    await session.load("first/repository")
    const pagination = session.loadMoreCommits()
    await session.load("second/repository")
    pending.reject(new Error("Old repository failed"))
    await pagination

    const state = ready(session)
    expect(state.repository).toBe("second/repository")
    expect(state.data.commits.status).toBe("ready")
    expect(state.data.commits.value?.items[0]?.message).toBe("second/repository")
  })

  test("does not switch branches while commit pagination is loading", async () => {
    const pending = deferred<{ items: CommitSummary[]; hasMore: boolean }>()
    let branchLoads = 0
    const session = createRepositorySession(
      loaders({
        commits: async (_repository, branch, page) => {
          if (page === 2) return pending.promise
          if (branch === "next") branchLoads++
          return { items: structuredClone(githubDataFixture.commits.value!.items), hasMore: true }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    expect(session.canSwitchBranch()).toBe(true)
    const pagination = session.loadMoreCommits()
    expect(session.canSwitchBranch()).toBe(false)
    await session.switchBranch("next")
    expect(branchLoads).toBe(0)
    pending.resolve({ items: [], hasMore: false })
    await pagination
    expect(ready(session).data.commits.status).toBe("ready")
    expect(session.canSwitchBranch()).toBe(true)
  })

  test("does not retry resources during refresh", async () => {
    const metadata = deferred<typeof githubDataFixture.repo>()
    let metadataCalls = 0
    let issueCalls = 0
    const session = createRepositorySession(
      loaders({
        metadata: async () => {
          metadataCalls++
          return metadataCalls === 1 ? structuredClone(githubDataFixture.repo) : metadata.promise
        },
        issues: async (_repository, state) => {
          if (state === "open") issueCalls++
          return { items: [], hasMore: false }
        },
      }),
    )

    await session.load("anomalyco/opentui")
    const refresh = session.refresh()
    await session.retryResource({ kind: "issues", state: "open" })
    expect(issueCalls).toBe(1)
    metadata.resolve(structuredClone(githubDataFixture.repo))
    await refresh
    expect(issueCalls).toBe(2)
  })

  test("reloads documents without letting their content failures block branch switching", async () => {
    const defaults = loaders()
    const session = createRepositorySession(
      loaders({
        document: async (repository, source) => {
          if (source.path === "CONTRIBUTING.md") return `${source.ref} contributing`
          if (source.path === "SECURITY.md" && source.ref === "next") throw new Error("Security unavailable")
          return defaults.document(repository, source)
        },
      }),
    )

    await session.load("anomalyco/opentui")
    await session.switchBranch("next")
    const state = ready(session)
    expect(state.data.currentBranch).toBe("next")
    expect(state.data.documents.value?.find((document) => document.path === "CONTRIBUTING.md")?.resource.value).toBe("next contributing")
    expect(state.data.documents.value?.find((document) => document.path === "SECURITY.md")?.resource.status).toBe("error")
  })

  test("keeps branch switching atomic when document discovery fails", async () => {
    const defaults = loaders()
    const session = createRepositorySession(
      loaders({
        documents: async (repo, branch) => {
          if (branch === "next") throw new Error("Documents unavailable")
          return defaults.documents(repo, branch)
        },
      }),
    )

    await session.load("anomalyco/opentui")
    await session.switchBranch("next")
    const state = ready(session)
    expect(state.data.currentBranch).toBe("main")
    expect(state.operations.branch.status).toBe("error")
  })
})

test("run details paginate jobs, retain data on failure, and reset jobs for a new attempt", async () => {
  let attempt = 2
  let fail = false
  const requested: number[] = []
  const session = createRepositorySession(
    loaders({
      run: async () => ({ ...workflowRunFixture, attempt }),
      runJobs: async (_repository, _id, runAttempt, page = 1) => {
        requested.push(runAttempt)
        if (fail) throw new Error("Jobs unavailable")
        return { items: [{ ...workflowJobFixture, id: page }], hasMore: page < 3 }
      },
    }),
  )
  await session.load("owner/repo")
  await session.loadRun(9812)
  expect(ready(session).data.runs.value?.items.find((run) => run.id === 9812)?.title).toBe(workflowRunFixture.title)
  await session.loadMoreRunJobs()
  expect(session.runDetail()?.jobs.value?.items.map((job) => job.id)).toEqual([1, 2])
  fail = true
  await session.loadRun(9812)
  expect(session.runDetail()?.jobs.status).toBe("error")
  expect(session.runDetail()?.jobs.value?.items).toHaveLength(2)
  const requestsBeforePagination = requested.length
  await session.loadMoreRunJobs()
  expect(requested).toHaveLength(requestsBeforePagination)
  expect(session.runDetail()?.jobs.status).toBe("error")
  fail = false
  await session.loadRun(9812)
  expect(session.runDetail()?.jobs.status).toBe("ready")
  expect(session.runDetail()?.jobs.value?.page).toBe(2)
  attempt = 3
  fail = false
  await session.loadRun(9812)
  expect(session.runDetail()?.jobs.value?.page).toBe(1)
  expect(session.runDetail()?.jobs.value?.items).toHaveLength(1)
  expect(requested.at(-1)).toBe(3)
})

test("closing a workflow detail rejects pending results", async () => {
  const pending = deferred<typeof workflowRunFixture>()
  const session = createRepositorySession(loaders({ run: async () => pending.promise }))
  await session.load("owner/repo")
  const loading = session.loadRun(9812)
  session.clearRun()
  pending.resolve(workflowRunFixture)
  await loading
  expect(session.runDetail()).toBeUndefined()
})

test("late run lists preserve newer detail responses without blocking subsequent list updates", async () => {
  const pendingList = deferred<{ items: (typeof workflowRunFixture)[]; hasMore: boolean }>()
  const listStarted = deferred<void>()
  const pendingRun = deferred<typeof workflowRunFixture>()
  let holdList = false
  let runLoads = 0
  const session = createRepositorySession(
    loaders({
      runs: async () => {
        if (holdList) {
          listStarted.resolve()
          return pendingList.promise
        }
        return { items: [{ ...workflowRunFixture, title: "Newer list title" }], hasMore: false }
      },
      run: async () => {
        runLoads++
        return pendingRun.promise
      },
      runJobs: async () => ({ items: [workflowJobFixture], hasMore: false }),
    }),
  )
  await session.load("owner/repo")
  holdList = true
  const refresh = session.refresh()
  await listStarted.promise
  const detail = session.loadRun(9812)
  await session.loadRun(9812)
  expect(runLoads).toBe(1)
  pendingRun.resolve(workflowRunFixture)
  await detail
  session.clearRun()
  pendingList.resolve({ items: [{ ...workflowRunFixture, status: "in_progress", conclusion: "" }], hasMore: false })
  await refresh
  expect(ready(session).data.runs.value?.items[0]?.status).toBe("completed")
  holdList = false
  await session.refresh()
  expect(ready(session).data.runs.value?.items[0]?.title).toBe("Newer list title")
})

const reactionSnapshot = (heart: number): ReactionState => ({
  reactions: { heart },
  viewerReactions: heart ? ["heart"] : [],
  canReact: true,
})
const reactionPull = (number = 421): PullRequestDetail => ({
  ...githubDataFixture.pulls.open.value!.items[0]!,
  number,
  url: `https://github.com/owner/repo/pull/${number}`,
  body: "PR body",
  updatedAt: "2026-01-01T00:00:00Z",
  baseBranch: "main",
  headBranch: "next",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  commitCount: 0,
  commentCount: 1,
  labels: [],
  assignees: [],
  reviewers: [],
  mergeable: true,
  ...reactionSnapshot(0),
})
const reactionContext = (): PullContext => ({
  ...structuredClone(pullContextFixture),
  threads: ["RC1", "RC2"].map((id) => ({
    kind: "review-thread",
    id: `thread-${id}`,
    path: "file.ts",
    isResolved: false,
    isOutdated: false,
    comments: [{ ...issueCommentsFixture[0]!, id, url: `https://github.com/owner/repo/pull/421#discussion_${id}`, ...reactionSnapshot(0) }],
  })),
})
function reactionLoaders(overrides: Partial<RepositoryLoaders> = {}) {
  return loaders({
    metadata: async (repository) => ({
      ...structuredClone(githubDataFixture.repo),
      nameWithOwner: repository,
      url: `https://github.com/${repository}`,
    }),
    issue: async (_repository, number) => ({ ...structuredClone(issueDetailFixture), number, ...reactionSnapshot(0) }),
    pull: async (_repository, number) => reactionPull(number),
    issueComments: async (_repository, number) => ({
      items: [{ ...issueCommentsFixture[0]!, id: number === 421 ? 1101 : 101, ...reactionSnapshot(0) }],
      hasMore: false,
    }),
    pullContext: async () => reactionContext(),
    ...overrides,
  })
}

describe("reaction mutations", () => {
  test("serialize each subject, deduplicate requests, isolate errors, and update only authoritative reaction fields", async () => {
    const issueWrite = deferred<ReactionState>()
    const commentWrite = deferred<ReactionState>()
    const calls: { repository: string; target: ReactionTarget }[] = []
    let fail = true
    const session = createRepositorySession(
      reactionLoaders({
        addReaction: async (repository, target) => {
          calls.push({ repository: repository.nameWithOwner, target })
          if (target.kind === "issue") return issueWrite.promise
          if (target.kind === "comment" && target.parent === "issue") return commentWrite.promise
          if (target.kind === "pull" && fail) throw new Error("Permission denied")
          return reactionSnapshot(target.kind === "review-comment" ? 3 : 5)
        },
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(412)
    await session.loadPull(421)
    session.updateIssueDraft(412, { body: "Independent draft" })
    const body: ReactionTarget = { kind: "issue", number: 412 }
    const comment: ReactionTarget = { kind: "comment", parent: "issue", number: 412, id: 101 }
    const first = session.addReaction(body, "heart")
    expect(session.addReaction(body, "heart")).toBe(first)
    await expect(session.addReaction(body, "rocket")).rejects.toThrow("already in progress")
    const second = session.addReaction(comment, "heart")
    await Bun.sleep(0)
    expect(calls).toHaveLength(2)
    expect(session.reactionAction(body).operation.status).toBe("loading")
    issueWrite.resolve(reactionSnapshot(7))
    commentWrite.resolve(reactionSnapshot(8))
    await Promise.all([first, second])
    expect(session.issueDetail()?.resource.value).toMatchObject({
      title: issueDetailFixture.title,
      reactions: { heart: 7 },
      viewerReactions: ["heart"],
    })
    expect(session.issueDetail()?.comments.value).toMatchObject({ page: 1, hasMore: false, items: [{ id: 101, reactions: { heart: 8 } }] })
    const pull: ReactionTarget = { kind: "pull", number: 421 }
    await expect(session.addReaction(pull, "heart")).rejects.toThrow("Permission denied")
    expect(session.pullDetail()?.resource.value?.reactions).toEqual({ heart: 0 })
    expect(session.reactionAction(pull).operation).toEqual({ status: "error", message: "Permission denied" })
    expect(session.reactionAction(body).operation.status).toBe("idle")
    fail = false
    await session.addReaction(pull, "heart")
    await session.addReaction({ kind: "comment", parent: "pull", number: 421, id: 1101 }, "heart")
    const untouched = session.pullDetail()!.context.value!.threads[1]
    await session.addReaction({ kind: "review-comment", number: 421, id: "RC1" }, "heart")
    expect(session.pullDetail()?.resource.value?.reactions).toEqual({ heart: 5 })
    expect(session.pullDetail()?.comments.value?.items[0]?.reactions).toEqual({ heart: 5 })
    expect(session.pullDetail()?.context.value?.threads[0]?.comments[0]?.reactions).toEqual({ heart: 3 })
    expect(session.pullDetail()?.context.value?.threads[1]).toBe(untouched)
    expect(session.issueAction(412).body).toBe("Independent draft")
    expect(calls.every((call) => call.repository === "owner/repo")).toBe(true)
    const count = calls.length
    await expect(session.addReaction({ kind: "comment", parent: "issue", number: 412, id: 999 }, "heart")).rejects.toThrow(
      "Load this message",
    )
    expect(calls).toHaveLength(count)
  })

  test("old issue description and duplicate comment pages cannot roll back writes, while newer reads remain authoritative", async () => {
    const oldHeader = deferred<IssueDetail>()
    const oldPage = deferred<{ items: IssueComment[]; hasMore: boolean }>()
    let reads = 0
    let fresh = false
    const session = createRepositorySession(
      reactionLoaders({
        issue: async () =>
          ++reads === 2 ? oldHeader.promise : { ...issueDetailFixture, ...reactionSnapshot(fresh ? 4 : 0), viewerReactions: [] },
        issueComments: async (_repository, _number, page = 1) =>
          page === 2
            ? oldPage.promise
            : { items: [{ ...issueCommentsFixture[0]!, ...reactionSnapshot(fresh ? 2 : 0), viewerReactions: [] }], hasMore: true },
        addReaction: async (_repository, target) => reactionSnapshot(target.kind === "issue" ? 9 : 7),
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(412)
    const refresh = session.loadIssue(412)
    await session.addReaction({ kind: "issue", number: 412 }, "heart")
    expect(session.issueDetail()?.resource.status).toBe("loading")
    oldHeader.resolve({ ...issueDetailFixture, title: "Updated issue title", ...reactionSnapshot(0) })
    await refresh
    expect(session.issueDetail()?.resource.value).toMatchObject({ title: "Updated issue title", reactions: { heart: 9 } })
    const pagination = session.loadMoreIssueComments()
    await session.addReaction({ kind: "comment", parent: "issue", number: 412, id: 101 }, "heart")
    oldPage.resolve({
      items: [{ ...issueCommentsFixture[0]!, body: "Edited comment", ...reactionSnapshot(0) }, issueCommentsFixture[1]!],
      hasMore: false,
    })
    await pagination
    expect(session.issueDetail()?.comments.value).toMatchObject({ page: 2, hasMore: false })
    expect(session.issueDetail()?.comments.value?.items[0]).toMatchObject({
      body: "Edited comment",
      reactions: { heart: 7 },
      viewerReactions: ["heart"],
    })
    fresh = true
    await session.loadIssue(412)
    expect(session.issueDetail()?.resource.value?.reactions).toEqual({ heart: 4 })
    expect(session.issueDetail()?.resource.value?.viewerReactions).toEqual([])
    expect(session.issueDetail()?.comments.value?.items[0]?.reactions).toEqual({ heart: 2 })
    expect(session.issueDetail()?.comments.value?.items[0]?.viewerReactions).toEqual([])
  })

  test("PR refresh, pagination, thread reads and read failures preserve confirmed reactions without replacing other fields", async () => {
    let phase = "initial"
    let header = deferred<PullRequestDetail>()
    const comments = deferred<{ items: IssueComment[]; hasMore: boolean }>()
    const context = deferred<PullContext>()
    const next = deferred<{ items: IssueComment[]; hasMore: boolean }>()
    let server = reactionPull()
    let value = 7
    const comment = { ...issueCommentsFixture[0]!, id: 1101, ...reactionSnapshot(0) }
    const session = createRepositorySession(
      reactionLoaders({
        pull: async () => (phase === "metadata" || phase === "failed" ? header.promise : structuredClone(server)),
        issueComments: async (_repository, _number, page = 1) =>
          phase === "details"
            ? comments.promise
            : phase === "pagination" && page === 2
              ? next.promise
              : { items: [structuredClone(comment)], hasMore: true },
        pullContext: async () => (phase === "details" ? context.promise : reactionContext()),
        addReaction: async (_repository, target) => {
          if (target.kind === "pull") server = { ...server, ...reactionSnapshot(value) }
          return reactionSnapshot(value)
        },
      }),
    )
    await session.load("owner/repo")
    await session.loadPull(421)
    phase = "metadata"
    let refresh = session.loadPull(421)
    await session.addReaction({ kind: "pull", number: 421 }, "heart")
    header.resolve({ ...reactionPull(), title: "Delayed PR title" })
    await refresh
    expect(session.pullDetail()?.resource.value).toMatchObject({ title: "Delayed PR title", reactions: { heart: 7 } })
    phase = "details"
    refresh = session.loadPull(421)
    await Bun.sleep(0) // Let the description read start the independent comment/context requests.
    value = 5
    await session.addReaction({ kind: "comment", parent: "pull", number: 421, id: 1101 }, "heart")
    value = 3
    await session.addReaction({ kind: "review-comment", number: 421, id: "RC1" }, "heart")
    comments.resolve({ items: [{ ...comment, body: "Fresh comment body" }], hasMore: true })
    const oldContext = reactionContext()
    oldContext.threads[0]!.isResolved = true
    context.resolve(oldContext)
    await refresh
    expect(session.pullDetail()?.comments.value?.items[0]).toMatchObject({ body: "Fresh comment body", reactions: { heart: 5 } })
    expect(session.pullDetail()?.context.value?.threads[0]).toMatchObject({ isResolved: true, comments: [{ reactions: { heart: 3 } }] })
    phase = "pagination"
    const pagination = session.loadMorePullComments()
    value = 8
    await session.addReaction({ kind: "comment", parent: "pull", number: 421, id: 1101 }, "heart")
    next.resolve({ items: [{ ...comment, body: "Duplicate from next page" }], hasMore: false })
    await pagination
    expect(session.pullDetail()?.comments.value?.items[0]).toMatchObject({ body: "Duplicate from next page", reactions: { heart: 8 } })
    phase = "failed"
    header = deferred<PullRequestDetail>()
    refresh = session.loadPull(421)
    value = 9
    await session.addReaction({ kind: "pull", number: 421 }, "heart")
    await session.addReaction({ kind: "comment", parent: "pull", number: 421, id: 1101 }, "heart")
    await session.addReaction({ kind: "review-comment", number: 421, id: "RC1" }, "heart")
    header.reject(new Error("PR read unavailable"))
    await refresh
    expect(session.pullDetail()?.resource.status).toBe("error")
    expect(session.pullDetail()?.resource.value?.reactions).toEqual({ heart: 9 })
    expect(session.pullDetail()?.comments.value?.items[0]?.reactions).toEqual({ heart: 9 })
    expect(session.pullDetail()?.context.value?.threads[0]?.comments[0]?.reactions).toEqual({ heart: 9 })
  })

  test("removals share the add request slot, publish their direction, survive stale reads and ignore late results", async () => {
    const removal = deferred<ReactionState>()
    const late = deferred<ReactionState>()
    const calls: { op: "add" | "remove"; target: ReactionTarget; kind: ReactionKind }[] = []
    const oldHeader = deferred<IssueDetail>()
    let reads = 0
    let removals = 0
    const session = createRepositorySession(
      reactionLoaders({
        issue: async (_repository, number) =>
          ++reads === 2 ? oldHeader.promise : { ...structuredClone(issueDetailFixture), number, nodeId: "I412", ...reactionSnapshot(3) },
        addReaction: async (_repository, target, kind) => {
          calls.push({ op: "add", target, kind })
          return reactionSnapshot(4)
        },
        removeReaction: async (_repository, target, kind) => {
          calls.push({ op: "remove", target, kind })
          return ++removals === 1 ? removal.promise : late.promise
        },
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(412)
    const body: ReactionTarget = { kind: "issue", number: 412 }
    const first = session.removeReaction(body, "heart")
    expect(session.removeReaction(body, "heart")).toBe(first)
    await expect(session.addReaction(body, "heart")).rejects.toThrow("already in progress")
    await expect(session.removeReaction(body, "rocket")).rejects.toThrow("already in progress")
    await Bun.sleep(0)
    expect(calls).toEqual([{ op: "remove", target: { ...body, nodeId: "I412" }, kind: "heart" }])
    expect(session.reactionAction(body)).toEqual({ kind: "heart", remove: true, operation: { status: "loading" } })
    // A read started before the removal cannot bring the reaction back.
    const refresh = session.loadIssue(412)
    removal.resolve({ reactions: { heart: 2 }, viewerReactions: [], canReact: true })
    await first
    expect(session.reactionAction(body).operation).toEqual({ status: "idle" })
    expect(session.issueDetail()?.resource.value).toMatchObject({ reactions: { heart: 2 }, viewerReactions: [] })
    oldHeader.resolve({ ...structuredClone(issueDetailFixture), title: "Updated", nodeId: "I412", ...reactionSnapshot(3) })
    await refresh
    expect(session.issueDetail()?.resource.value).toMatchObject({ title: "Updated", reactions: { heart: 2 }, viewerReactions: [] })

    // Adding again is an ordinary request.
    await session.addReaction(body, "heart")
    expect(calls.at(-1)?.op).toBe("add")
    expect(session.issueDetail()?.resource.value).toMatchObject({ reactions: { heart: 4 }, viewerReactions: ["heart"] })

    // A removal finishing after its page was cleared cannot patch the reopened page.
    const pending = session.removeReaction(body, "heart").catch(() => undefined)
    await Bun.sleep(0)
    session.clearIssue()
    await session.loadIssue(412)
    late.resolve({ reactions: {}, viewerReactions: [], canReact: true })
    await pending
    expect(session.issueDetail()?.resource.value?.viewerReactions).toEqual(["heart"])
    expect(session.reactionAction(body).operation.status).toBe("idle")
  })

  test("removing a reaction fails without a remover or permission and leaves state untouched", async () => {
    const session = createRepositorySession(
      reactionLoaders({
        issue: async (_repository, number) => ({ ...structuredClone(issueDetailFixture), number, ...reactionSnapshot(1) }),
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(412)
    const body: ReactionTarget = { kind: "issue", number: 412 }
    await expect(session.removeReaction(body, "heart")).rejects.toThrow("Removing reactions is unavailable.")
    expect(session.reactionAction(body).operation.status).toBe("idle")
    const denied = createRepositorySession(
      reactionLoaders({
        issue: async (_repository, number) => ({ ...structuredClone(issueDetailFixture), number, ...reactionSnapshot(1), canReact: false }),
        removeReaction: async () => {
          throw new Error("Must not be called")
        },
      }),
    )
    await denied.load("owner/repo")
    await denied.loadIssue(412)
    await expect(denied.removeReaction(body, "heart")).rejects.toThrow("permission")
    expect(denied.issueDetail()?.resource.value?.viewerReactions).toEqual(["heart"])
  })

  test("clear, replacement and repository roundtrips ignore late success/failure without clearing a newer request", async () => {
    for (const mode of ["clear", "replace", "repository", "identity"])
      for (const failure of [false, true]) {
        const old = deferred<ReactionState>()
        const current = deferred<ReactionState>()
        let calls = 0
        let identity = 0
        const session = createRepositorySession(
          reactionLoaders({
            issue: async (_repository, number) => ({
              ...issueDetailFixture,
              number,
              nodeId: `I${number}-${identity}`,
              ...reactionSnapshot(0),
            }),
            addReaction: async () => (++calls === 1 ? old.promise : current.promise),
          }),
        )
        await session.load("owner/repo")
        await session.loadIssue(412)
        const target: ReactionTarget = { kind: "issue", number: 412 }
        const pending = session.addReaction(target, "heart").catch(() => undefined)
        await Bun.sleep(0)
        if (mode === "repository") {
          await session.load("owner/other")
          await session.load("owner/repo")
        } else if (mode === "replace") await session.loadIssue(407)
        else if (mode === "identity") identity++
        else session.clearIssue()
        await session.loadIssue(412)
        const newer = session.addReaction(target, "heart")
        await Bun.sleep(0)
        if (failure) old.reject(new Error("Obsolete failure"))
        else old.resolve(reactionSnapshot(99))
        await pending
        expect(session.issueDetail()?.resource.value?.reactions).toEqual({ heart: 0 })
        expect(session.reactionAction(target).operation.status).toBe("loading")
        current.resolve(reactionSnapshot(7))
        await newer
        expect(session.issueDetail()?.resource.value?.reactions).toEqual({ heart: 7 })
        expect(session.reactionAction(target).operation.status).toBe("idle")
      }
  })

  test("posted-comment reactions survive reopening and assignment writes preserve reaction fields and independent drafts", async () => {
    const assignment = deferred<IssueDetail>()
    let server = { ...structuredClone(issueDetailFixture), ...reactionSnapshot(0) }
    const posted = { ...issueCommentsFixture[0]!, id: 999, body: "Posted", createdAt: "2026-10-01T00:00:00Z" }
    let posts = 0
    const session = createRepositorySession(
      reactionLoaders({
        issue: async () => structuredClone(server),
        issueComments: async () => ({ items: [issueCommentsFixture[0]!], hasMore: true }),
        createIssueComment: async () => {
          posts++
          server.commentCount++
          return structuredClone(posted)
        },
        updateIssueAssignees: async (_repository, _number, changes) => {
          server = { ...server, assignees: [...server.assignees.filter((login) => !changes.remove.includes(login)), ...changes.add] }
          return assignment.promise
        },
        addReaction: async (_repository, target) => {
          if (target.kind === "issue") server = { ...server, ...reactionSnapshot(9) }
          return reactionSnapshot(target.kind === "issue" ? 9 : 7)
        },
      }),
    )
    await session.load("owner/repo")
    await session.loadIssue(412)
    session.updateIssueDraft(412, { body: "Posted" })
    await session.submitIssueAction(412, "comment")
    await session.addReaction({ kind: "comment", parent: "issue", number: 412, id: 999 }, "heart")
    session.updateIssueDraft(412, { body: "Independent draft", selectedAssignees: ["max"] })
    const staleAssignment = { ...structuredClone(server), assignees: ["max"] }
    const saving = session.submitIssueAction(412, "assignees")
    await session.addReaction({ kind: "issue", number: 412 }, "heart")
    assignment.resolve(staleAssignment)
    const result = await saving
    expect(result.issue).toMatchObject({ assignees: ["max"], reactions: { heart: 9 } })
    expect(session.issueDetail()?.resource.value?.reactions).toEqual({ heart: 9 })
    await Bun.sleep(0)
    session.clearIssue()
    await session.loadIssue(412)
    expect(session.issueDetail()?.comments.value?.items.find((comment) => comment.id === 999)?.reactions).toEqual({ heart: 7 })
    expect(session.issueAction(412).body).toBe("Independent draft")
    expect(posts).toBe(1)
  })
})

describe("mentionable user search", () => {
  test("normalizes queries, reuses bounded results and invalidates them on refresh", async () => {
    const queries: string[] = []
    let revision = 0
    const session = createRepositorySession(
      loaders({
        mentionableUsers: async (_repo, query, options) => {
          expect(options?.signal).toBeDefined()
          expect(options?.budget).toBeDefined()
          queries.push(query)
          return [`member${revision}`]
        },
      }),
    )
    await session.load("owner/repo")
    expect(await session.searchMentionableUsers!("Al")).toEqual(["member0"])
    expect(await session.searchMentionableUsers!("al")).toEqual(["member0"])
    expect(queries).toEqual(["al"])
    revision++
    await session.refresh()
    expect(await session.searchMentionableUsers!("al")).toEqual(["member1"])
    for (let i = 0; i < 41; i++) await session.searchMentionableUsers!(`prefix${i}`)
    const before = queries.length
    await session.searchMentionableUsers!("prefix0")
    expect(queries.length).toBe(before + 1)
    await expect(session.searchMentionableUsers!("@invalid")).rejects.toThrow("query")
  })

  test("aborted and replaced-repository results cannot populate the cache", async () => {
    const results: ReturnType<typeof deferred<string[]>>[] = []
    const signals: AbortSignal[] = []
    const session = createRepositorySession(
      loaders({
        mentionableUsers: async (_repo, _query, options) => {
          signals.push(options!.signal!)
          const result = deferred<string[]>()
          results.push(result)
          return result.promise
        },
      }),
    )
    await session.load("owner/repo")
    const controller = new AbortController()
    const first = session.searchMentionableUsers!("a", controller.signal)
    controller.abort()
    expect(signals[0]!.aborted).toBe(true)
    results[0]!.resolve(["stale"])
    await expect(first).rejects.toThrow()
    const replacement = session.searchMentionableUsers!("a")
    expect(results).toHaveLength(2)
    await session.load("owner/other")
    expect(signals[1]!.aborted).toBe(true)
    results[1]!.resolve(["old-repository-user"])
    await expect(replacement).rejects.toThrow()
    const latest = session.searchMentionableUsers!("a")
    expect(results).toHaveLength(3)
    results[2]!.resolve(["new-repository-user"])
    expect(await latest).toEqual(["new-repository-user"])
    expect(await session.searchMentionableUsers!("a")).toEqual(["new-repository-user"])
    expect(results).toHaveLength(3)
  })
})

describe("GitHub-backed work find", () => {
  test("only checks workflow setup for an unfiltered empty run list", async () => {
    let checks = 0
    const session = createRepositorySession(
      loaders({
        runs: async () => ({ items: [], hasMore: false }),
        hasWorkflows: async () => {
          if (++checks === 1) throw new Error("Workflow listing unavailable")
          return false
        },
      }),
    )
    await session.load("owner/repo", "actions")
    expect(ready(session).data.runs.status).toBe("ready")
    expect(ready(session).data.runs.value?.hasWorkflows).toBeUndefined()
    await session.setWorkFind!("actions", "branch:main")
    expect(checks).toBe(1)
    expect(ready(session).data.runs.value?.hasWorkflows).toBeUndefined()
    await session.setWorkFind!("actions", "")
    expect(ready(session).data.runs.value?.hasWorkflows).toBe(false)
  })

  test("Actions resolves once per search, reuses filters for paging and retry, and scopes refresh by repository", async () => {
    const calls: [number, number | undefined][] = []
    const queries: string[] = []
    let fail = false
    const session = createRepositorySession(
      loaders({
        runFilter: async (_repo, query) => {
          queries.push(query)
          return { workflowId: 7, params: { branch: "main" }, terms: [query.split(" ").at(-1)!] }
        },
        runs: async (_repo, page = 1, _options, filter) => {
          calls.push([page, filter?.workflowId])
          if (fail) throw new Error("Unavailable")
          return { items: [{ ...workflowRunFixture, id: page }], hasMore: true }
        },
      }),
    )
    await session.load("owner/repo", "actions")
    const query = "workflow:CI branch:main terminal"
    await session.setWorkFind!("actions", query)
    expect(ready(session).data.workFinds?.actions).toBe(query)
    fail = true
    await session.loadMoreRuns()
    expect(ready(session).data.runs).toMatchObject({ status: "error", phase: "pagination" })
    fail = false
    await session.retryResource({ kind: "runs" })
    expect(queries).toEqual([query])
    expect(calls).toEqual([
      [1, undefined],
      [1, 7],
      [2, 7],
      [2, 7],
    ])
    expect(ready(session).data.runs.value?.items.map((item) => item.id)).toEqual([1, 2])
    expect(ready(session).data.runs.value?.filter?.terms).toEqual(["terminal"])
    await session.refresh()
    expect(calls.slice(-2)).toEqual([
      [1, 7],
      [2, 7],
    ])
    expect(queries).toEqual([query, query])
    const refined = query + " build"
    const requests = calls.length
    await session.setWorkFind!("actions", refined)
    expect(calls).toHaveLength(requests)
    expect(ready(session).data.runs.value?.filter?.terms).toEqual(["build"])
    expect(ready(session).data.runs.value?.page).toBe(2)
    await session.load("owner/other", "actions")
    expect(ready(session).data.workFinds?.actions).toBeUndefined()
    expect(calls.at(-1)).toEqual([1, undefined])
    await session.load("owner/repo", "actions")
    expect(ready(session).data.workFinds?.actions).toBe(refined)
    await session.setWorkFind!("actions", "")
    expect(ready(session).data.runs.value?.filter).toBeUndefined()
    expect(calls.at(-1)).toEqual([1, undefined])
  })

  test("Actions discards stale workflow resolutions and page responses when a query changes", async () => {
    const resolution = deferred<{ params: {}; terms: string[] }>()
    const page = deferred<{ items: never[]; hasMore: boolean }>()
    const signals: AbortSignal[] = []
    const session = createRepositorySession(
      loaders({
        runFilter: async (_repo, query, options) => {
          if (query === "old") {
            signals.push(options!.signal!)
            return resolution.promise
          }
          return { params: { branch: query }, terms: [] }
        },
        runs: async (_repo, index, options, filter) => {
          if (index === 2) {
            signals.push(options!.signal!)
            return page.promise
          }
          return { items: [{ ...workflowRunFixture, title: filter?.params.branch ?? "default" }], hasMore: true }
        },
      }),
    )
    await session.load("owner/repo", "actions")
    const old = session.setWorkFind!("actions", "old")
    await session.setWorkFind!("actions", "middle")
    const more = session.loadMoreRuns()
    await session.setWorkFind!("actions", "latest")
    expect(signals.map((s) => s.aborted)).toEqual([true, true])
    resolution.resolve({ params: {}, terms: ["old"] })
    page.reject(new Error("Stale"))
    await Promise.all([old, more])
    expect(ready(session).data.runs).toMatchObject({ status: "ready", value: { page: 1, items: [{ title: "latest" }] } })
  })

  test.each(["issues", "pulls"] as const)("%s retains its query for paging, retries, refresh, and repository roundtrips", async (kind) => {
    const calls: Array<{ state: string; page: number; query?: string }> = []
    let failPage = false
    const session = createRepositorySession(
      loaders({
        [kind]: async (_repo: unknown, state: "open" | "closed", page = 1, _options: unknown, query?: string) => {
          calls.push({ state, page, query })
          if (failPage && page === 2) throw new Error("Search unavailable")
          const original = githubDataFixture[kind][state].value!.items[0]!
          return { items: [{ ...original, number: page }], hasMore: true }
        },
      }),
    )
    await session.load("owner/repo", kind)
    await session.setWorkFind!(kind, "  label:bug  ")
    expect(ready(session).data.workFinds?.[kind]).toBe("label:bug")
    expect(calls.slice(-2)).toEqual([
      { state: "open", page: 1, query: "label:bug" },
      { state: "closed", page: 1, query: "label:bug" },
    ])
    const loadMore = kind === "issues" ? session.loadMoreIssues : session.loadMorePulls
    failPage = true
    await loadMore("open")
    expect(ready(session).data[kind].open.status).toBe("error")
    expect(ready(session).data[kind].open.value!.items.map((item) => item.number)).toEqual([1])
    failPage = false
    await session.retryResource({ kind, state: "open" })
    expect(calls.at(-1)).toEqual({ state: "open", page: 2, query: "label:bug" })
    expect(ready(session).data[kind].open.value!.items.map((item) => item.number)).toEqual([1, 2])
    calls.length = 0
    await session.refresh()
    expect(calls).toHaveLength(3)
    expect(calls.every((call) => call.query === "label:bug")).toBe(true)
    await session.load("owner/other", "detail")
    expect(ready(session).data.workFinds?.[kind]).toBeUndefined()
    await session.load("owner/repo", kind)
    expect(ready(session).data.workFinds?.[kind]).toBe("label:bug")
    await session.setWorkFind!(kind, "")
    expect(ready(session).data.workFinds?.[kind]).toBe("")
    expect(ready(session).data[kind].open.value!.page).toBe(1)
    expect(calls.slice(-2).every((call) => call.query === "")).toBe(true)
  })

  test.each(["issues", "pulls"] as const)("%s cancels replaced searches and rejects old successful or failed pages", async (kind) => {
    const stalePage = deferred<{ items: NonNullable<typeof githubDataFixture.issues.open.value>["items"]; hasMore: boolean }>()
    const signals: AbortSignal[] = []
    let initial = true
    const session = createRepositorySession(
      loaders({
        [kind]: async (_repo: unknown, state: "open" | "closed", page = 1, options: { signal: AbortSignal }, query?: string) => {
          if (initial) return { items: [], hasMore: false }
          if (query === "old") {
            signals.push(options.signal)
            return stalePage.promise
          }
          const original = githubDataFixture[kind][state].value!.items[0]!
          return { items: [{ ...original, number: page + 100 }], hasMore: true }
        },
      }),
    )
    await session.load("owner/repo", kind)
    initial = false
    const first = session.setWorkFind!(kind, "old")
    expect(ready(session).data[kind].open.value).toBeUndefined()
    await session.setWorkFind!(kind, "new")
    expect(signals.every((signal) => signal.aborted)).toBe(true)
    stalePage.resolve({ items: [], hasMore: false })
    await first
    expect(ready(session).data.workFinds?.[kind]).toBe("new")
    expect(ready(session).data[kind].open.value!.items[0]!.number).toBe(101)

    const pending = deferred<{ items: never[]; hasMore: boolean }>()
    let oldSignal: AbortSignal | undefined
    const next = createRepositorySession(
      loaders({
        [kind]: async (_repo: unknown, state: "open" | "closed", page = 1, options: { signal: AbortSignal }, query?: string) => {
          if (query === "before" && page === 2) {
            oldSignal = options.signal
            return pending.promise
          }
          return { items: [], hasMore: true }
        },
      }),
    )
    await next.load("owner/repo", kind)
    await next.setWorkFind!(kind, "before")
    const pagination = kind === "issues" ? next.loadMoreIssues("open") : next.loadMorePulls("open")
    await next.setWorkFind!(kind, "after")
    expect(oldSignal!.aborted).toBe(true)
    pending.reject(new Error("obsolete pagination failure"))
    await pagination
    expect(ready(next).data[kind].open.status).toBe("ready")
    expect(ready(next).data[kind].open.value!.page).toBe(1)
  })

  test.each(["issues", "pulls"] as const)("%s keeps the search total through paging and drops it when the find clears", async (kind) => {
    const session = createRepositorySession(
      loaders({
        [kind]: async (_repo: unknown, state: "open" | "closed", page = 1, _options: unknown, query?: string) => {
          const original = githubDataFixture[kind][state].value!.items[0]!
          return { items: [{ ...original, number: page }], hasMore: true, ...(query ? { total: state === "open" ? 87 : 212 } : {}) }
        },
      }),
    )
    await session.load("owner/repo", kind)
    expect(ready(session).data[kind].open.value!.total).toBeUndefined()
    await session.setWorkFind!(kind, "label:bug")
    expect(ready(session).data[kind].open.value!.total).toBe(87)
    expect(ready(session).data[kind].closed.value!.total).toBe(212)
    await (kind === "issues" ? session.loadMoreIssues("open") : session.loadMorePulls("open"))
    expect(ready(session).data[kind].open.value!.items.map((item) => item.number)).toEqual([1, 2])
    expect(ready(session).data[kind].open.value!.total).toBe(87)
    await session.setWorkFind!(kind, "")
    expect(ready(session).data[kind].open.value!.total).toBeUndefined()
  })

  test("a write keeps an already-found issue in place while the found list refetches", async () => {
    const number = issueDetailFixture.number
    let remote: IssueDetail = { ...issueDetailFixture }
    const refetch = deferred<{ items: IssueDetail[]; hasMore: boolean }>()
    let hold = false
    const session = createRepositorySession(
      loaders({
        issue: async () => remote,
        issues: async (_repository, state, _page, _options, query) =>
          hold && query ? refetch.promise : { items: remote.state === state ? [remote] : [], hasMore: false },
        updateIssueAssignees: async (_repository, _number, changes) => {
          remote = { ...remote, assignees: remote.assignees.filter((login) => !changes.remove.includes(login)) }
          return remote
        },
      }),
    )
    await session.load("owner/repo", "issues")
    await session.setWorkFind!("issues", "label:bug")
    await session.loadIssue(number)
    hold = true
    session.prepareIssueAction(number, "assignees")
    session.updateIssueDraft(number, { selectedAssignees: ["max"] })
    await session.submitIssueAction(number, "assignees")
    expect(ready(session).data.issues.open.value!.items.map((item) => item.number)).toEqual([number])
    expect(ready(session).data.issues.closed.value!.items).toEqual([])
    refetch.resolve({ items: [remote], hasMore: false })
  })

  test("a search error has no rows from the prior query and retry keeps the failed query", async () => {
    let fail = true
    const queries: string[] = []
    const base = loaders()
    const session = createRepositorySession(
      loaders({
        issues: async (repo, state, page, options, query) => {
          if (query) {
            queries.push(query)
            if (fail) throw new Error("Invalid GitHub search query")
          }
          return base.issues(repo, state, page, options)
        },
      }),
    )
    await session.load("owner/repo", "issues")
    await session.setWorkFind!("issues", "label:bug")
    const resource = ready(session).data.issues.open
    expect(resource.status).toBe("error")
    expect(resource.value).toBeUndefined()
    fail = false
    await session.retryResource({ kind: "issues", state: "open" })
    expect(ready(session).data.issues.open.status).toBe("ready")
    expect(queries.at(-1)).toBe("label:bug")
  })
})

for (const parent of ["issue", "pull"] as const) {
  test(`editing a ${parent} updates the open detail and list without reloading the conversation`, async () => {
    const issue = { ...issueDetailFixture, permissions: { ...issueDetailFixture.permissions!, edit: true } }
    const pull = { ...reactionPull(githubDataFixture.pulls.open.value!.items[0]!.number), permissions: { comment: true, edit: true } }
    const item = parent === "pull" ? pull : issue
    let saves = 0
    const session = createRepositorySession(
      loaders({
        issue: async () => issue,
        pull: async () => pull,
        updateIssueText: async (_repo, _target, draft) => {
          saves++
          return { ...draft, updatedAt: item.updatedAt }
        },
      }),
    )
    await session.load(githubDataFixture.repo.nameWithOwner)
    await (parent === "pull" ? session.loadPull : session.loadIssue)(item.number)
    const detail = parent === "pull" ? session.pullDetail : session.issueDetail
    const comments = detail()!.comments
    const kind = parent === "pull" ? "pulls" : "issues"
    const rows = () => ready(session).data[kind].open.value!.items
    const before = rows()
    const target = { parent, number: item.number, repositoryId: githubDataFixture.repo.id, title: item.title, body: item.body }
    const draft = { title: "Edited title", body: "" }
    await expect(session.editIssueText({ ...target, repositoryId: target.repositoryId + 1 }, draft)).rejects.toThrow(
      "Editing is unavailable",
    )
    await session.editIssueText(target, draft)
    expect(saves).toBe(1)
    expect(detail()!.resource.value).toMatchObject(draft)
    expect(detail()!.comments).toBe(comments)
    expect(rows()).toEqual(before.map((row) => (row.number === item.number ? { ...row, title: draft.title } : row)))
  })
}

test.each(["overview", "files"])("the session reuses README content with %s first, but not across blob revisions", async (first) => {
  const repo = githubDataFixture.repo
  const path = "README.md"
  let commit = "c".repeat(40)
  let sha = "a".repeat(40)
  const reads: string[] = []
  const explorer = createCodeExplorer({
    snapshot: async () => ({ commit, tree: "d".repeat(40) }),
    directory: async () => ({ entries: [{ kind: "file", name: path, sha }], truncated: false }),
    preview: async (target, entry) => {
      expect(typeof target === "object" && target.id).toBe(repo.id)
      reads.push(entry.sha)
      return { kind: "text", text: `# ${entry.sha}` }
    },
  })
  const session = createRepositorySession(
    loaders({
      documents: async (repo, ref) => [{ id: path, label: "README", repository: repo.nameWithOwner, path, ref, blobSha: sha }],
      document: async () => {
        throw new Error("unexpected Contents request")
      },
    }),
    undefined,
    {},
    explorer,
  )
  const openFile = async () => {
    await explorer.ensure(repo, repo.defaultBranch)
    await explorer.open(explorer.state().directory.value!.entries[0]!)
    expect(explorer.state().file?.resource.value).toEqual({ kind: "text", text: `# ${sha}` })
  }
  if (first === "files") await openFile()
  await session.load(repo.nameWithOwner)
  await openFile()
  expect(ready(session).data.documents.value![0]!.resource.value).toBe(`# ${sha}`)
  expect(reads).toEqual([sha])
  expect(ready(session).data.documents.value![0]!.ref).toBe(commit)
  commit = "e".repeat(40)
  await session.refresh()
  expect(ready(session).data.documents.value![0]!.ref).toBe(commit)
  expect(explorer.state().snapshot?.commit).toBe(commit)
  expect(reads).toEqual([sha])
  sha = "b".repeat(40)
  await session.switchBranch("next")
  expect(ready(session).data.documents.value![0]!.resource.value).toBe(`# ${sha}`)
  expect(reads).toEqual(["a".repeat(40), sha])
})

test("a full launch with a visible tab starts its lists first without skipping, duplicating or restarting background reads", async () => {
  const calls: string[] = []
  const priorities: (() => boolean)[] = []
  const session = createRepositorySession(
    loaders({
      metadata: async () => {
        throw new Error("Local discovery already verified metadata")
      },
      issues: async (_repo, list, _page, options) => {
        calls.push(`issues:${list}`)
        priorities.push(options!.background!)
        return { items: [], hasMore: false }
      },
      pulls: async (_repo, list, _page, options) => {
        calls.push(`pulls:${list}`)
        priorities.push(options!.background!)
        return { items: [], hasMore: false }
      },
    }),
  )
  session.prioritize!("pulls")
  const repo = githubDataFixture.repo
  await session.load(repo.nameWithOwner, "full", undefined, undefined, undefined, repo)
  expect(calls).toEqual(["pulls:open", "pulls:closed", "issues:open", "issues:closed"])
  expect(priorities.map((p) => p())).toEqual([false, false, true, true])
  session.prioritize!("issues")
  expect(priorities.map((p) => p())).toEqual([true, true, false, false])
  await session.ensure!("issues")
  expect(calls.length).toBe(4)
  expect(ready(session).data.runs.status).toBe("ready")
  await session.load("not/the-same-repo", "detail", undefined, undefined, undefined, repo)
  expect(session.state().status).toBe("error")
})
