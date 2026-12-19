import { expect, test } from "bun:test"
import { createGitHubNotifications } from "../src/github/notifications"
import type { RequestOptions } from "../src/github/transport"

const thread = {
  id: "124",
  repository: { full_name: "cli/cli" },
  subject: { type: "PullRequest", title: "Improve auth", url: "https://api.github.com/repos/cli/cli/pulls/42" },
  reason: "review_requested",
  updated_at: "2026-10-11T00:00:00Z",
  unread: true,
}

test("notifications request read and unread threads in the selected folder, one page at a time", async () => {
  const paths: string[] = []
  const signal = new AbortController().signal
  const load = createGitHubNotifications({
    async json<T>(path: string, options?: RequestOptions) {
      expect(options?.signal).toBe(signal)
      paths.push(path)
      return Array.from({ length: 50 }, (_, i) => ({ ...thread, id: String(i + 1) })) as T
    },
    async text() {
      throw new Error("Unexpected request")
    },
  })
  const result = await load("inbox", 2, signal)
  expect(result.hasMore).toBe(true)
  expect(result.page).toBe(2)
  expect(result.items[0]).toMatchObject({
    repository: "cli/cli",
    title: "Improve auth",
    unread: true,
    reason: "review_requested",
    url: "https://github.com/cli/cli/pull/42",
    detail: { kind: "pull", number: 42 },
  })
  await load("participating", 1, signal)
  await load("done", 1, signal)
  expect(paths).toEqual([
    "notifications?all=true&is_done=false&per_page=50&page=2",
    "notifications?all=true&is_done=false&per_page=50&page=1&participating=true",
    "notifications?all=true&is_done=true&per_page=50&page=1",
  ])
})

test("notification filters scope the endpoint and encode dates without trusting repository input", async () => {
  const paths: string[] = []
  const signal = new AbortController().signal
  const load = createGitHubNotifications({
    async json<T>(path: string) {
      paths.push(path)
      return [] as T
    },
    async text() {
      throw new Error("Unexpected request")
    },
  })
  await load("participating", 2, signal, { repository: "cli/cli", unread: true, since: "2026-10-01", before: "2026-10-12T01:00:00+01:00" })
  await load("done", 1, signal, { repository: "cli/cli" })
  await expect(load("inbox", 1, signal, { repository: "../cli" })).rejects.toThrow("Invalid repository")
  await expect(load("inbox", 1, signal, { since: "yesterday" })).rejects.toThrow("Invalid since")
  expect(paths).toEqual([
    "repos/cli/cli/notifications?all=false&is_done=false&per_page=50&page=2&participating=true&since=2026-10-01T00%3A00%3A00Z&before=2026-10-12T00%3A00%3A00Z",
    "repos/cli/cli/notifications?all=true&is_done=true&per_page=50&page=1",
  ])
})

test("one status query distinguishes closed, merged, draft and open PRs across repositories", async () => {
  const signal = new AbortController().signal
  const states = ["CLOSED", "MERGED", "OPEN", "OPEN", "CLOSED", "MERGED", "UNKNOWN"]
  let queries = 0
  const load = createGitHubNotifications({
    async json<T>() {
      return states.map((_, i) => {
        const repo = `cli/repo${i}`
        const issue = i === 4
        return {
          ...thread,
          id: String(i + 1),
          repository: { full_name: repo },
          subject: {
            title: "Title",
            type: issue ? "Issue" : "PullRequest",
            url: `https://api.github.com/repos/${repo}/${issue ? "issues" : "pulls"}/42`,
          },
        }
      }) as T
    },
    async text() {
      throw new Error("Unexpected request")
    },
    async graphql<T>(query: string, variables: Record<string, string>, options?: RequestOptions) {
      queries++
      expect(options?.signal).toBe(signal)
      expect(query).toContain("... on PullRequest { state isDraft }")
      expect(query).toContain("... on Issue { state }")
      expect(variables.url0).toBe("https://github.com/cli/repo0/pull/42")
      expect(variables.url4).toBe("https://github.com/cli/repo4/issues/42")
      return {
        data: Object.fromEntries(states.map((state, i) => [`t${i}`, { state, isDraft: i === 0 || i === 2 }])),
        errors: [{ path: ["t5"], message: "Not accessible" }],
      } as T
    },
  })
  const page = await load("inbox", 1, signal)
  await load("participating", 1, signal, { includeStatuses: false })
  expect(queries).toBe(1)
  expect(page.items.map((item) => item.status)).toEqual([
    { kind: "pull", state: "closed", merged: false, draft: false },
    { kind: "pull", state: "closed", merged: true, draft: false },
    { kind: "pull", state: "open", merged: false, draft: true },
    { kind: "pull", state: "open", merged: false, draft: false },
    { kind: "issue", state: "closed" },
    undefined,
    undefined,
  ])
})

test("optional status lookup failures keep notifications usable but never swallow cancellation", async () => {
  const controller = new AbortController()
  let abort = false
  const load = createGitHubNotifications({
    async json<T>() {
      return [thread] as T
    },
    async text() {
      throw new Error("Unexpected request")
    },
    async graphql() {
      if (abort) controller.abort(new Error("Cancelled"))
      throw new Error("Missing permissions")
    },
  })
  const page = await load("inbox", 1, controller.signal)
  expect(page.items[0]?.title).toBe(thread.subject.title)
  expect(page.items[0]?.status).toBeUndefined()
  abort = true
  await expect(load("inbox", 1, controller.signal)).rejects.toThrow("Cancelled")
})

test("notifications reject malformed data and never trust arbitrary subject URLs", async () => {
  let response: unknown
  const load = createGitHubNotifications({
    async json<T>() {
      return response as T
    },
    async text() {
      throw new Error("Unexpected request")
    },
  })
  const inbox = () => load("inbox", 1, new AbortController().signal)
  for (const value of [null, {}, [null], [{ ...thread, unread: null }], [{ ...thread, repository: { full_name: "../cli" } }]]) {
    response = value
    await expect(inbox()).rejects.toThrow()
  }
  response = [null, "https://example.org/pulls/2", "https://api.github.com/repos/other/cli/pulls/2"].map((url) => ({
    ...thread,
    subject: { ...thread.subject, url },
  }))
  for (const item of (await inbox()).items) {
    expect(item.detail).toBeUndefined()
    expect(item.fallback).toBe(true)
    expect(item.url).toStartWith("https://github.com/notifications?")
  }
})
