import { expect, spyOn, test } from "bun:test"
import { repositoryFromDirectory } from "../src/github/repository"
import { markGitHubNotificationRead } from "../src/github/notifications"
import {
  createRequestBudget,
  MAX_DETAIL_BYTES,
  MAX_DETAIL_REQUESTS,
  RequestBudgetLimitError,
  ResponseLimitError,
} from "../src/github/request-budget"
import { GitHubRequestScheduler } from "../src/github/request-scheduler"
import { GitHubApiError, GitHubRequestNotSentError, createGitHubTransport } from "../src/github/transport"

test("network errors use simple messages without request URLs", () => {
  const url = "https://api.github.com/repos/owner/repo/pulls/9"
  for (const detail of ["net/http: TLS handshake timeout", "context deadline exceeded", "Request timed out"])
    expect(new GitHubApiError("pulls/9", `Get "${url}": ${detail}`).message).toBe("GitHub request timed out.")
  for (const detail of ["dial tcp: lookup api.github.com: no such host", "connection refused", "connection reset by peer"])
    expect(new GitHubApiError("pulls/9", `Get "${url}": ${detail}`).message).toBe("Could not connect to GitHub.")
})

function result(output = "", error = "", code = 0) {
  return {
    stdout: new Response(output).body!,
    stderr: new Response(error).body!,
    exited: Promise.resolve(code),
    kill() {},
  } as unknown as Bun.Subprocess
}

test("repository discovery preserves CLI failures and rejects non-GitHub.com remotes", async () => {
  const spawn = spyOn(Bun, "spawn").mockImplementation(() =>
    result(
      JSON.stringify({
        nameWithOwner: "owner/repo",
        url: "https://github.com/owner/repo",
      }),
    ),
  )
  try {
    expect(await repositoryFromDirectory("/repo")).toBe("owner/repo")
    expect(spawn.mock.calls[0]?.[0]).toEqual(["gh", "repo", "view", "--json", "nameWithOwner,url"])
    spawn.mockImplementation(() => result("", "Bad credentials (HTTP 401)", 1))
    await expect(repositoryFromDirectory("/repo")).rejects.toBeInstanceOf(GitHubApiError)
    spawn.mockImplementation(() =>
      result(
        JSON.stringify({
          nameWithOwner: "owner/repo",
          url: "https://github.example.com/owner/repo",
        }),
      ),
    )
    await expect(repositoryFromDirectory("/repo")).rejects.toThrow("Only GitHub.com repositories are supported")
  } finally {
    spawn.mockRestore()
  }
})

test("API requests pin GitHub.com and distinguish authentication and permissions", async () => {
  const keys = [
    "GH_HOST",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_DEBUG",
    "DEBUG",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "GH_REPO",
  ] as const
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  process.env.GH_HOST = "github.example.com"
  process.env.GH_DEBUG = "api"
  process.env.DEBUG = "api"
  process.env.GH_ENTERPRISE_TOKEN = "enterprise-test-token"
  process.env.GITHUB_ENTERPRISE_TOKEN = "enterprise-test-token"
  process.env.GH_REPO = "github.example.com/other/repo"
  delete process.env.GH_TOKEN
  delete process.env.GITHUB_TOKEN
  const githubTransport = createGitHubTransport()
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => result('{"id":1,"login":"viewer"}'))
  try {
    expect(await githubTransport.json<{ id: number; login: string }>("user")).toEqual({ id: 1, login: "viewer" })
    expect(spawn.mock.calls[0]?.[0]).toEqual(["gh", "api", "--hostname", "github.com", "user", "--include"])
    const env = (spawn.mock.calls[0]?.[1] as { env: NodeJS.ProcessEnv }).env
    expect(env.GH_HOST).toBe("github.com")
    expect(env.GH_PROMPT_DISABLED).toBe("1")
    for (const key of keys.slice(3)) expect(env[key]).toBeUndefined()
    for (const [message, code, guidance] of [
      ["Bad credentials (HTTP 401)", 1, "gh auth login --hostname github.com"],
      ["Authentication required", 4, "gh auth login --hostname github.com"],
      ["Resource not accessible by personal access token (HTTP 403)", 1, "token permissions"],
    ] as const) {
      spawn.mockImplementation(() => result("", message, code))
      await expect(githubTransport.json("user")).rejects.toThrow(guidance)
    }
    process.env.GH_TOKEN = "invalid-test-token"
    spawn.mockImplementation(() => result("", "Bad credentials (HTTP 401)", 1))
    await expect(githubTransport.json("user")).rejects.toThrow("Update or unset GH_TOKEN")
  } finally {
    spawn.mockRestore()
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test("a missing gh executable gives installation and login instructions", async () => {
  const githubTransport = createGitHubTransport()
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => {
    throw Object.assign(new Error("Executable not found"), { code: "ENOENT" })
  })
  const which = spyOn(Bun, "which").mockReturnValue(null)
  try {
    await expect(githubTransport.json("user")).rejects.toThrow("GitHub CLI (gh) was not found on PATH")
    await expect(repositoryFromDirectory("/repo")).rejects.toThrow("gh auth login --hostname github.com")
  } finally {
    spawn.mockRestore()
    which.mockRestore()
  }
})

test("marking a thread as read verifies the viewer and requires GitHub's empty 205 response", async () => {
  const transport = createGitHubTransport()
  let status = 205
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) =>
    result((args as string[])[4] === "user" ? '{"id":1,"login":"viewer"}' : `HTTP/2.0 ${status}\r\nContent-Length: 0\r\n\r\n`),
  )
  try {
    await expect(markGitHubNotificationRead("../1", transport)).rejects.toThrow("Invalid GitHub notification ID")
    expect(spawn).not.toHaveBeenCalled()
    await markGitHubNotificationRead("123", transport)
    expect(spawn.mock.calls.map(([args]) => (args as string[])[4])).toEqual(["user", "user", "notifications/threads/123"])
    expect(spawn.mock.calls.at(-1)?.[0]).toEqual([
      "gh",
      "api",
      "--hostname",
      "github.com",
      "notifications/threads/123",
      "--include",
      "--method",
      "PATCH",
    ])
    status = 304
    await expect(markGitHubNotificationRead("123", transport)).rejects.toThrow("did not confirm")
    status = 403
    await expect(markGitHubNotificationRead("123", transport)).rejects.toThrow("token permissions")
  } finally {
    spawn.mockRestore()
  }
})

test("unsafe API endpoints never reach the network", async () => {
  const transport = createGitHubTransport()
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => result())
  try {
    for (const path of [
      "https://evil.invalid/api",
      "http://localhost/api",
      "//evil.invalid/api",
      "--hostname=evil.invalid",
      "repos/a/../issues",
      "repos/a/%2e%2e/issues",
      "repos/a/%2f..%2fissues",
      "repos\\a\\b",
      "repos/a/b#fragment",
    ]) {
      await expect(transport.json(path)).rejects.toThrow("endpoint")
      await expect(transport.mutate!(path, "POST", { body: "private" })).rejects.toThrow("endpoint")
    }
    expect(spawn).not.toHaveBeenCalled()
  } finally {
    spawn.mockRestore()
  }
})

test("response, diagnostic, and shared byte limits kill oversized requests", async () => {
  const transport = createGitHubTransport()
  let diagnostic = false
  let kills = 0
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) => {
    const endpoint = (args as string[])[4]
    return {
      ...result(endpoint === "user" ? '{"id":1,"login":"viewer"}' : "123456", diagnostic ? "x".repeat(65537) : ""),
      kill() {
        kills++
      },
    } as unknown as Bun.Subprocess
  })
  const budget = createRequestBudget()
  try {
    await expect(transport.text("repos/owner/repo", undefined, { maxBytes: 5 })).rejects.toThrow("viewing limit")
    diagnostic = true
    await expect(transport.text("repos/owner/repo")).rejects.toThrow("diagnostic output")
    diagnostic = false
    budget.consumeBytes(MAX_DETAIL_BYTES - 5)
    await expect(transport.text("repos/owner/repo", undefined, { budget })).rejects.toThrow("16 MiB")
    expect(budget.signal.aborted).toBe(true)
    expect(kills).toBeGreaterThanOrEqual(3)
  } finally {
    budget.dispose()
    spawn.mockRestore()
  }
})

test("fresh account probes honor cancellation and GraphQL variables stay in stdin", async () => {
  const transport = createGitHubTransport()
  const controller = new AbortController()
  const reason = new Error("Cancelled probe")
  const endpoints: string[] = []
  let hold = false
  let finish!: (code: number) => void
  const exited = new Promise<number>((resolve) => {
    finish = resolve
  })
  let started!: () => void
  const probing = new Promise<void>((resolve) => {
    started = resolve
  })
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) => {
    const endpoint = (args as string[])[4]!
    endpoints.push(endpoint)
    if (endpoint === "user" && hold) {
      started()
      return {
        ...result('{"id":1,"login":"viewer"}'),
        exited,
        kill() {
          finish(143)
        },
      } as unknown as Bun.Subprocess
    }
    return result(endpoint === "user" ? '{"id":1,"login":"viewer"}' : '{"ok":true}')
  })
  try {
    await transport.json("repos/owner/repo")
    await transport.graphql!("query Private($body: String!) { viewer { login } }", { body: "private-test-content" })
    const [args, options] = spawn.mock.calls.at(-1)!
    expect((args as string[]).join(" ")).not.toContain("private-test-content")
    const input = (options as { stdin: Uint8Array }).stdin
    expect(JSON.parse(new TextDecoder().decode(input)).variables.body).toBe("private-test-content")
    hold = true
    const cancelled = transport.mutate!("repositories/123/issues/1/comments", "POST", { body: "private" }, { signal: controller.signal })
    const rejected = cancelled.then(
      () => {
        throw new Error("Cancelled request unexpectedly succeeded")
      },
      (error) => {
        expect(error).toBeInstanceOf(GitHubRequestNotSentError)
        expect(error.message).toContain(reason.message)
      },
    )
    await probing
    controller.abort(reason)
    await rejected
    expect(endpoints).not.toContain("repositories/123/issues/1/comments")
  } finally {
    finish(143)
    spawn.mockRestore()
  }
})

test("reads do not wait for the identity probe, and cancelling one does not kill it", async () => {
  const transport = createGitHubTransport()
  const controller = new AbortController()
  const reason = new Error("Diff cancelled")
  let finishProbe!: () => void
  const exited = new Promise<number>((resolve) => {
    finishProbe = () => resolve(0)
  })
  let kills = 0
  const endpoints: string[] = []
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) => {
    const endpoint = (args as string[])[4]!
    endpoints.push(endpoint)
    if (endpoint === "user")
      return {
        ...result('{"id":1,"login":"viewer"}'),
        exited,
        kill() {
          kills++
        },
      } as unknown as Bun.Subprocess
    return result(endpoint.endsWith("/comments") ? '{"ok":true}' : "patch")
  })
  let write: Promise<unknown> | undefined
  try {
    const cancelled = transport.text("repos/owner/repo/commits/old", undefined, { signal: controller.signal })
    controller.abort(reason)
    await expect(cancelled).rejects.toBe(reason)
    // Reads do not wait for the probe.
    expect(await transport.text("repos/owner/repo/commits/new")).toBe("patch")
    expect(endpoints).toEqual(["user", "repos/owner/repo/commits/new"])
    expect(kills).toBe(0)
    // Writes wait for it.
    write = transport.mutate!("repos/owner/repo/issues/1/comments", "POST", { body: "private" })
    await Bun.sleep(10)
    expect(endpoints).not.toContain("repos/owner/repo/issues/1/comments")
    finishProbe()
    expect(await write).toEqual({ ok: true })
    expect(endpoints.slice(2)).toEqual(["user", "repos/owner/repo/issues/1/comments"])
  } finally {
    finishProbe()
    await write?.catch(() => {})
    spawn.mockRestore()
  }
})

test("a token that cannot read the account still browses, but cannot write", async () => {
  const transport = createGitHubTransport(new GitHubRequestScheduler())
  const endpoints: string[] = []
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) => {
    const endpoint = (args as string[])[4]!
    endpoints.push(endpoint)
    return endpoint === "user" ? result("", "Resource not accessible by integration (HTTP 403)", 1) : result('{"ok":true}')
  })
  try {
    expect(await transport.json<{ ok: boolean }>("repos/owner/repo")).toEqual({ ok: true })
    await Bun.sleep(0)
    expect(await transport.json<{ ok: boolean }>("repos/owner/repo/pulls")).toEqual({ ok: true })
    // A failed probe is not repeated per read.
    expect(endpoints).toEqual(["user", "repos/owner/repo", "repos/owner/repo/pulls"])
    await expect(transport.mutate!("repos/owner/repo/issues/1/comments", "POST", { body: "x" })).rejects.toBeInstanceOf(
      GitHubRequestNotSentError,
    )
    expect(endpoints).not.toContain("repos/owner/repo/issues/1/comments")
  } finally {
    spawn.mockRestore()
  }
})

test("read-only GraphQL skips redundant probes but changed accounts cannot send REST or GraphQL mutations", async () => {
  const scheduler = new GitHubRequestScheduler()
  const transport = createGitHubTransport(scheduler)
  let authenticated = false
  let account = 1
  const endpoints: string[] = []
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) => {
    const endpoint = (args as string[])[4]!
    endpoints.push(endpoint)
    if (!authenticated) return result("", "Bad credentials (HTTP 401)", 1)
    return result(JSON.stringify(endpoint === "user" ? { id: account, login: `viewer${account}` } : { ok: true }))
  })
  try {
    await expect(transport.json("repos/owner/repo")).rejects.toBeInstanceOf(GitHubApiError)
    authenticated = true
    expect(await transport.json<{ ok: boolean }>("repos/owner/repo")).toEqual({ ok: true })
    endpoints.length = 0
    account = 2
    for (const query of ["query { viewer { login } }", "  { viewer { login } }"])
      expect(await transport.graphql!<{ ok: boolean }>(query, {})).toEqual({ ok: true })
    expect(endpoints).toEqual(["graphql", "graphql"])
    endpoints.length = 0
    await expect(transport.mutate!("repos/owner/repo/issues/1/comments", "POST", { body: "private" })).rejects.toBeInstanceOf(
      GitHubRequestNotSentError,
    )
    for (const query of [
      "mutation { harmlessPlaceholder }",
      "# comment\nmutation { harmlessPlaceholder }",
      "query Read { viewer { login } } mutation Write { harmlessPlaceholder }",
    ])
      await expect(transport.graphql!(query, {})).rejects.toThrow("account changed")
    expect(endpoints).toEqual(["user", "user", "user", "user"])
    account = 1
    expect(await transport.mutate!<{ ok: boolean }>("repos/owner/repo/issues/1/comments", "POST", { body: "private" })).toEqual({
      ok: true,
    })
    expect(await transport.graphql!<{ ok: boolean }>("mutation { harmlessPlaceholder }", {})).toEqual({ ok: true })
    expect(endpoints.slice(4)).toEqual(["user", "repos/owner/repo/issues/1/comments", "user", "graphql"])
    await transport.graphql!("query { viewer { login } }", { query: "mutation { harmlessPlaceholder }" })
    const [args, options] = spawn.mock.calls.at(-1)!
    expect(args).not.toContain("query=mutation { harmlessPlaceholder }")
    const body = JSON.parse(new TextDecoder().decode((options as { stdin: Uint8Array }).stdin))
    expect(body.query).toBe("query { viewer { login } }")
    expect(body.variables.query).toBe("mutation { harmlessPlaceholder }")

    const release = Promise.withResolvers<void>(),
      started = Promise.withResolvers<void>()
    let active = 0
    const occupied = Array.from({ length: 4 }, () =>
      scheduler.run("read", () => {
        if (++active === 4) started.resolve()
        return release.promise
      }),
    )
    await started.promise
    endpoints.length = 0
    const queued = transport.mutate!("repos/owner/repo/issues/1/comments", "POST", { body: "private" }).catch((error) => error)
    try {
      await Promise.resolve()
      expect(endpoints).toEqual([])
      account = 2
    } finally {
      release.resolve()
    }
    await Promise.all(occupied)
    expect(await queued).toBeInstanceOf(GitHubRequestNotSentError)
    expect(endpoints).toEqual(["user"])
    spawn.mockImplementation(() => result("", "Request timed out", 1))
    await expect(transport.mutate!("repos/owner/repo/issues/1/comments", "POST", { body: "private" })).rejects.toBeInstanceOf(
      GitHubRequestNotSentError,
    )
  } finally {
    spawn.mockRestore()
  }
})

test("pre-dispatch budget failures are unsent only for writes", async () => {
  const transport = createGitHubTransport(new GitHubRequestScheduler())
  const budget = createRequestBudget()
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => result('{"id":1,"login":"viewer"}'))
  try {
    expect(() => budget.consumeBytes(MAX_DETAIL_BYTES + 1)).toThrow(RequestBudgetLimitError)
    await expect(transport.mutate!("repos/o/r/issues", "POST", {}, { budget })).rejects.toBeInstanceOf(GitHubRequestNotSentError)
    await expect(transport.json("repos/o/r", { budget })).rejects.toBe(budget.signal.reason)
    expect(spawn).not.toHaveBeenCalled()
  } finally {
    budget.dispose()
    spawn.mockRestore()
  }
})

test("request exhaustion after identity verification is unsent, response limits after dispatch are ambiguous", async () => {
  const transport = createGitHubTransport(new GitHubRequestScheduler())
  const budget = createRequestBudget()
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) =>
    result((args as string[])[4] === "user" ? '{"id":1,"login":"viewer"}' : '{"ok":true}'),
  )
  try {
    await transport.json("repos/o/r")
    spawn.mockClear()
    for (let i = 0; i < MAX_DETAIL_REQUESTS - 1; i++) budget.takeRequest()
    await expect(transport.mutate!("repos/o/r/issues", "POST", {}, { budget })).rejects.toBeInstanceOf(GitHubRequestNotSentError)
    expect(budget.signal.reason).toBeInstanceOf(RequestBudgetLimitError)
    expect(spawn.mock.calls.map((call) => (call[0] as string[])[4])).toEqual(["user"])
    await expect(transport.mutate!("repos/o/r/issues", "POST", {}, { maxBytes: 1 })).rejects.toBeInstanceOf(ResponseLimitError)
    expect((spawn.mock.calls.at(-1)![0] as string[])[4]).toBe("repos/o/r/issues")
  } finally {
    budget.dispose()
    spawn.mockRestore()
  }
})

test("queued and acquired-slot cancellations are unsent but dispatched task failures are not", async () => {
  const scheduler = new GitHubRequestScheduler()
  const release = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let active = 0,
    dispatched = 0
  const occupied = Array.from({ length: 4 }, () =>
    scheduler.run("read", () => {
      if (++active === 4) started.resolve()
      return release.promise
    }),
  )
  await started.promise
  try {
    for (const write of [false, true]) {
      const controller = new AbortController()
      const reason = new Error("cancelled while queued")
      const queued = scheduler
        .run(
          "queued",
          async () => {
            dispatched++
          },
          controller.signal,
          write,
        )
        .catch((error) => error)
      controller.abort(reason)
      const error = await queued
      if (write) expect(error).toBeInstanceOf(GitHubRequestNotSentError)
      else expect(error).toBe(reason)
    }
  } finally {
    release.resolve()
    await Promise.all(occupied)
  }
  const controller = new AbortController()
  const acquired = scheduler.run(
    "acquired",
    async () => {
      dispatched++
    },
    controller.signal,
    true,
  )
  controller.abort(new Error("cancelled before task"))
  await expect(acquired).rejects.toBeInstanceOf(GitHubRequestNotSentError)
  expect(dispatched).toBe(0)
  const reason = new RequestBudgetLimitError("response exhausted")
  await expect(
    scheduler.run(
      "write",
      async () => {
        throw reason
      },
      undefined,
      true,
    ),
  ).rejects.toBe(reason)
  expect(await scheduler.run("next", async () => "available")).toBe("available")
})

function apiResult(body: unknown, headers: Record<string, string> = {}, status = 200, error = "", code = 0) {
  const text = typeof body === "string" ? body : JSON.stringify(body)
  return result(
    `HTTP/2.0 ${status}\r\n${Object.entries(headers)
      .map(([key, value]) => `${key}: ${value}\r\n`)
      .join("")}\r\n${text}`,
    error,
    code,
  )
}

test("API response headers are removed without changing raw or jq output and size limits", async () => {
  const transport = createGitHubTransport(new GitHubRequestScheduler())
  const patch = "diff --git a/file b/file\n+hello\n\n"
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) =>
    (args as string[])[4] === "user" ? apiResult({ id: 1, login: "viewer" }) : apiResult(patch, { "X-Ratelimit-Remaining": "100" }),
  )
  try {
    expect(await transport.text("repos/o/r/commits/sha", "application/vnd.github.diff", { maxBytes: Buffer.byteLength(patch) })).toBe(patch)
    await expect(transport.text("repos/o/r/commits/sha", undefined, { maxBytes: 1 })).rejects.toThrow("viewing limit")
    spawn.mockImplementation(() => apiResult('{"head":"abc","base":"def"}\n'))
    expect(await transport.text("repos/o/r/pulls/1", undefined, { jq: "{head: .head.sha, base: .base.sha}" })).toBe(
      '{"head":"abc","base":"def"}\n',
    )
    expect(spawn.mock.calls.at(-1)![0]).toContain("--jq")
  } finally {
    spawn.mockRestore()
  }
})

test("exhausted budgets pause polling and GraphQL across transports until reset", async () => {
  const scheduler = new GitHubRequestScheduler()
  const transport = createGitHubTransport(scheduler)
  const other = createGitHubTransport(scheduler)
  let now = 1_800_000_000_000
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => apiResult({ id: 1, login: "viewer" }))
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response("page"), { preconnect() {} }))
  try {
    await transport.json("repos/o/r")
    spawn.mockImplementation(() =>
      apiResult(
        { ok: true },
        {
          "X-Ratelimit-Remaining": "0",
          "X-Ratelimit-Reset": String(now / 1000 + 120),
        },
      ),
    )
    expect(await transport.json<{ ok: boolean }>("repos/o/r/actions/runs/1")).toEqual({ ok: true })
    const sent = spawn.mock.calls.length
    for (let poll = 0; poll < 3; poll++) {
      now += 5000
      await expect(transport.json("repos/o/r/actions/runs/1")).rejects.toThrow("paused until")
    }
    await expect(other.graphql!("query { viewer { login } }", {})).rejects.toThrow("paused until")
    await expect(transport.mutate!("repos/o/r/issues/1/comments", "POST", { body: "hello" })).rejects.toThrow("paused until")
    expect(spawn.mock.calls.length).toBe(sent)
    expect(fetch).not.toHaveBeenCalled()
    now = 1_800_000_121_001
    spawn.mockImplementation(() => apiResult({ ok: true }, { "x-ratelimit-remaining": "10" }))
    expect(await transport.json<{ ok: boolean }>("repos/o/r/actions/runs/1")).toEqual({ ok: true })
    expect(spawn.mock.calls.length).toBe(sent + 1)
  } finally {
    clock.mockRestore()
    spawn.mockRestore()
    fetch.mockRestore()
  }
})

test("an exhausted search quota pauses only search, while a core cooldown also pauses search", async () => {
  const scheduler = new GitHubRequestScheduler()
  const transport = createGitHubTransport(scheduler)
  let now = 1_800_000_000_000
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => apiResult({ id: 1, login: "viewer" }))
  const search = "search/issues?q=repo%3Ao%2Fr%20is%3Aissue%20state%3Aopen%20bug&per_page=30&page=1"
  try {
    await transport.json("repos/o/r")
    const reset = { "X-Ratelimit-Remaining": "0", "X-Ratelimit-Reset": String(now / 1000 + 60) }
    spawn.mockImplementation(() => apiResult({ total_count: 0, incomplete_results: false, items: [] }, reset))
    await transport.json(search)
    await expect(transport.json(search)).rejects.toThrow("GitHub search is paused until")
    spawn.mockImplementation(() => apiResult({ ok: true }))
    expect(await transport.json<{ ok: boolean }>("repos/o/r/issues")).toEqual({ ok: true })
    spawn.mockImplementation(() => apiResult({ ok: true }, { ...reset, "X-Ratelimit-Reset": String(now / 1000 + 120) }))
    await transport.json("repos/o/r/pulls")
    now += 61_001
    await expect(transport.json(search)).rejects.toThrow("GitHub requests are paused until")
    now += 60_000
    spawn.mockImplementation(() => apiResult({ total_count: 0, incomplete_results: false, items: [] }))
    expect(await transport.json<unknown>(search)).toEqual({ total_count: 0, incomplete_results: false, items: [] })
    spawn.mockImplementation(() => apiResult({ message: "Secondary rate limit exceeded" }, { "Retry-After": "90" }, 403, "", 1))
    await expect(transport.json(search)).rejects.toThrow("wait before retrying")
    await expect(transport.json("repos/o/r/issues")).rejects.toThrow("GitHub requests are paused until")
  } finally {
    clock.mockRestore()
    spawn.mockRestore()
  }
})

test("rate-limit failures honor Retry-After, distinguish permission errors, and back off without replaying requests", async () => {
  let now = 1_800_000_000_000
  const clock = spyOn(Date, "now").mockImplementation(() => now)
  const spawn = spyOn(Bun, "spawn")
  try {
    const cases: { body: unknown; status: number; headers: Record<string, string>; seconds: number }[] = [
      { body: {}, status: 429, headers: { "Retry-After": "90" }, seconds: 90 },
      { body: {}, status: 429, headers: { "Retry-After": new Date(now + 90_000).toUTCString() }, seconds: 90 },
      { body: { message: "Secondary rate limit exceeded" }, status: 403, headers: {}, seconds: 60 },
      {
        body: { message: "API rate limit exceeded" },
        status: 403,
        headers: { "X-Ratelimit-Remaining": "0", "X-Ratelimit-Reset": String(now / 1000 + 120) },
        seconds: 121,
      },
      { body: { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }, status: 200, headers: {}, seconds: 60 },
    ]
    for (const limited of cases) {
      const transport = createGitHubTransport(new GitHubRequestScheduler())
      spawn.mockImplementation(() => apiResult({ id: 1, login: "viewer" }))
      await transport.json("repos/o/r")
      // An ordinary permission error must not start a cooldown.
      spawn.mockImplementation(() => apiResult({ message: "Resource not accessible" }, {}, 403, "Forbidden (HTTP 403)", 1))
      await expect(transport.json("repos/o/r/private")).rejects.toThrow("token permissions")
      const start = now
      spawn.mockImplementation(() => apiResult(limited.body, limited.headers, limited.status, "", limited.status === 200 ? 0 : 1))
      await expect(transport.graphql!("query { viewer { login } }", {})).rejects.toThrow("wait before retrying")
      const sent = spawn.mock.calls.length
      now += limited.seconds * 1000 - 1
      await expect(transport.json("repos/o/r")).rejects.toThrow("paused until")
      expect(spawn.mock.calls.length).toBe(sent)
      now = start + limited.seconds * 1000 + 1
      spawn.mockImplementation(() => apiResult({ ok: true }))
      expect(await transport.json<{ ok: boolean }>("repos/o/r")).toEqual({ ok: true })
      expect(spawn.mock.calls.length).toBe(sent + 1)
      now = 1_800_000_000_000
    }
    const transport = createGitHubTransport(new GitHubRequestScheduler())
    spawn.mockImplementation(() => apiResult({ id: 1, login: "viewer" }))
    await transport.json("repos/o/r")
    spawn.mockImplementation(() => result("", "API rate limit exceeded (HTTP 403)", 1))
    for (const wait of [60_000, 120_000]) {
      await expect(transport.json("repos/o/r")).rejects.toThrow("wait before retrying")
      const sent = spawn.mock.calls.length
      now += wait - 1
      await expect(transport.json("repos/o/r")).rejects.toThrow("paused until")
      expect(spawn.mock.calls.length).toBe(sent)
      now++
    }
  } finally {
    clock.mockRestore()
    spawn.mockRestore()
  }
})

test("the default shared queue caps REST, GraphQL and probes at four", async () => {
  const first = createGitHubTransport(),
    second = createGitHubTransport()
  const release = Promise.withResolvers<void>()
  const firstBatch = Promise.withResolvers<void>()
  let started = 0,
    active = 0,
    maximum = 0
  const held = () => {
    started++
    maximum = Math.max(maximum, ++active)
    if (started === 4) firstBatch.resolve()
    return release.promise.finally(() => {
      active--
    })
  }
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) => {
    const path = (args as string[])[4]!
    return {
      ...apiResult(path === "user" ? { id: 1, login: "viewer" } : { ok: true }, {}, path === "repos/o/bad" ? 500 : 200),
      exited: held().then(() => (path === "repos/o/bad" ? 1 : 0)),
    } as unknown as Bun.Subprocess
  })
  const pending = [
    first.json("repos/o/bad"),
    second.graphql!("query { viewer { login } }", {}),
    first.text("repos/o/r/contents/README.md"),
    second.json("repos/o/r/commits"),
    ...Array.from({ length: 6 }, () => first.json("repos/o/r")),
  ]
  const completed = Promise.allSettled(pending)
  try {
    await firstBatch.promise
    expect(started).toBe(4)
    release.resolve()
    const results = await completed
    expect(results.filter((item) => item.status === "rejected")).toHaveLength(1)
    expect(maximum).toBe(4)
    expect(active).toBe(0)
  } finally {
    release.resolve()
    await completed
    spawn.mockRestore()
  }
})

test("a newly observed cooldown rejects queued writes as not sent and discards queued polls", async () => {
  const scheduler = new GitHubRequestScheduler()
  const release = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let active = 0
  const occupied = Array.from({ length: 4 }, () =>
    scheduler.run("read", () => {
      if (++active === 4) started.resolve()
      return release.promise
    }),
  )
  await started.promise
  let sent = 0
  const controller = new AbortController()
  const cancelled = scheduler
    .run(
      "cancelled",
      async () => {
        sent++
      },
      controller.signal,
    )
    .catch((error) => error)
  controller.abort(new Error("cancelled"))
  expect((await cancelled).message).toBe("cancelled")
  const write = scheduler.run(
    "write",
    async () => {
      sent++
    },
    undefined,
    true,
  )
  const read = scheduler.run("poll", async () => {
    sent++
  })
  const rejectedWrite = write.catch((error) => error)
  const rejectedRead = read.catch((error) => error)
  scheduler.observe(new Headers({ "retry-after": "120" }), true)
  release.resolve()
  await Promise.all(occupied)
  expect(await rejectedWrite).toBeInstanceOf(GitHubRequestNotSentError)
  expect((await rejectedRead).message).toContain("paused until")
  expect(sent).toBe(0)
})

test("failed response streams retain their slots until gh actually exits", async () => {
  const transport = createGitHubTransport(new GitHubRequestScheduler())
  const release = Promise.withResolvers<number>(),
    killed = Promise.withResolvers<void>()
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => apiResult({ id: 1, login: "viewer" }))
  let kills = 0
  let pending: Promise<unknown>[] = []
  let next: Promise<string> | undefined
  try {
    await transport.json("repos/o/r")
    spawn.mockImplementation(
      () =>
        ({
          ...result(),
          stdout: new ReadableStream({
            start(controller) {
              controller.error(new Error("stream failed"))
            },
          }),
          exited: release.promise,
          kill() {
            if (++kills === 4) killed.resolve()
          },
        }) as unknown as Bun.Subprocess,
    )
    pending = Array.from({ length: 4 }, () => transport.text("repos/o/r/commits/failed").catch((error) => error))
    await killed.promise
    const sent = spawn.mock.calls.length
    spawn.mockImplementation(() => apiResult("next"))
    next = transport.text("repos/o/r/commits/next")
    await Promise.resolve()
    await Promise.resolve()
    expect(spawn.mock.calls.length).toBe(sent)
    release.resolve(1)
    for (const error of await Promise.all(pending)) expect((error as Error).message).toBe("stream failed")
    expect(await next).toBe("next")
    expect(spawn.mock.calls.length).toBe(sent + 1)
  } finally {
    release.resolve(1)
    await Promise.allSettled([...pending, ...(next ? [next] : [])])
    spawn.mockRestore()
  }
})

test("a read GitHub drops once is retried, but writes and lasting failures are not", async () => {
  const transport = createGitHubTransport(new GitHubRequestScheduler())
  const endpoints: string[] = []
  let failures: string[] = []
  const spawn = spyOn(Bun, "spawn").mockImplementation((args) => {
    const endpoint = (args as string[])[4]!
    endpoints.push(endpoint)
    if (endpoint === "user") return result('{"id":1,"login":"viewer"}')
    const failure = failures.shift()
    return failure ? result("", failure, 1) : result('{"ok":true}')
  })
  try {
    for (const failure of ['Post "https://api.github.com/graphql": EOF', "gh: HTTP 504", "HTTP 502: Bad Gateway"]) {
      failures = [failure]
      endpoints.length = 0
      expect(await transport.json<{ ok: boolean }>("repos/owner/repo")).toEqual({ ok: true })
      expect(endpoints.filter((endpoint) => endpoint === "repos/owner/repo")).toHaveLength(2)
    }
    // Only one retry: a lasting failure still surfaces.
    failures = ["gh: HTTP 504", "gh: HTTP 504"]
    endpoints.length = 0
    await expect(transport.json("repos/owner/repo")).rejects.toBeInstanceOf(GitHubApiError)
    expect(endpoints.filter((endpoint) => endpoint === "repos/owner/repo")).toHaveLength(2)
    // Ordinary errors are not retried.
    failures = ["Not Found (HTTP 404)"]
    endpoints.length = 0
    await expect(transport.json("repos/owner/repo")).rejects.toBeInstanceOf(GitHubApiError)
    expect(endpoints.filter((endpoint) => endpoint === "repos/owner/repo")).toHaveLength(1)
    // A write GitHub may already have applied is never repeated.
    failures = ["gh: HTTP 504"]
    endpoints.length = 0
    await expect(transport.mutate!("repos/owner/repo/issues/1/comments", "POST", { body: "hi" })).rejects.toBeInstanceOf(GitHubApiError)
    expect(endpoints.filter((endpoint) => endpoint.endsWith("/comments"))).toHaveLength(1)
  } finally {
    spawn.mockRestore()
  }
})

test("REST errors include GitHub's reasons from the response body", async () => {
  const transport = createGitHubTransport(new GitHubRequestScheduler())
  const rejected = (errors: unknown[]) => () =>
    apiResult({ message: "Validation Failed", errors }, {}, 422, "gh: Validation Failed (HTTP 422)", 1)
  let respond = rejected([
    { resource: "PullRequest", code: "custom", message: "A pull request already exists for owner:topic." },
    { resource: "PullRequest", code: "custom", message: "A pull request already exists for owner:topic." },
    { resource: "PullRequest", field: "base", code: "invalid" },
  ])
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => respond())
  const failure = async () => {
    const error: unknown = await transport.json("repos/owner/repo/compare/main...topic").catch((caught: unknown) => caught)
    if (!(error instanceof GitHubApiError)) throw new Error("Expected a GitHubApiError")
    return error
  }
  try {
    const error = await failure()
    expect(error.status).toBe(422)
    expect(error.message).toBe("gh: Validation Failed (HTTP 422) — A pull request already exists for owner:topic.")
    respond = rejected([{ resource: "PullRequest", code: "missing" }])
    expect((await failure()).message).toBe("gh: Validation Failed (HTTP 422)")
  } finally {
    spawn.mockRestore()
  }
})

test("a tab switch promotes queued reads without consuming an extra slot or reordering foreground writes", async () => {
  const scheduler = new GitHubRequestScheduler()
  const gate = Promise.withResolvers<void>()
  const busy = Array.from({ length: 4 }, () => scheduler.run("busy", () => gate.promise))
  let visible = "issues"
  const order: string[] = []
  const queue = (name: string, write = false) =>
    scheduler.run(
      name,
      async () => {
        order.push(name)
      },
      undefined,
      write,
      write ? undefined : () => visible !== name,
    )
  const requests = [queue("issues"), queue("write", true), queue("pulls"), queue("other")]
  visible = "pulls"
  expect(order).toEqual([])
  gate.resolve()
  await Promise.all([...busy, ...requests])
  expect(order).toEqual(["write", "pulls", "issues", "other"])
})
