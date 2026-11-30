import { expect, spyOn, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import type { RunDetailState } from "../src/repository-state"
import { defaultConfig } from "../src/config"
import { App } from "../src/ui/app"
import { KeybindingsProvider } from "../src/ui/keybindings"
import { renderStaticPage } from "../src/ui/static-page"
import { IconProvider } from "../src/ui/icon-style"
import { RunScreen } from "../src/ui/pages/run"
import { ThemeProvider } from "../src/ui/theme"
import { githubDataFixture, repositoryOperationsFixture } from "./fixtures/github-data"
import { workflowJobFixture, workflowRunFixture } from "./fixtures/workflow-run"

test("Actions opens run details, retains them across tabs, and restores the selected run", async () => {
  const [detail, setDetail] = createSignal<RunDetailState>()
  const opened: number[] = []
  const browser: (string | number | undefined)[] = []
  const copies: string[] = []
  let jobPages = 0
  const view = await testRender(
    () => (
      <App
        data={githubDataFixture}
        operations={repositoryOperationsFixture}
        runDetail={detail()}
        onLoadRun={async (id) => {
          opened.push(id)
          setDetail({
            id,
            resource: { status: "ready", value: { ...workflowRunFixture, id } },
            jobs: { status: "ready", value: { items: [workflowJobFixture], page: 1, hasMore: false } },
          })
        }}
        onCloseRun={() => setDetail(undefined)}
        onLoadMoreRunJobs={async () => {
          jobPages++
        }}
        onOpenInBrowser={async (target) => {
          browser.push(target)
        }}
        onCopyToClipboard={async (value) => {
          copies.push(value)
          return true
        }}
      />
    ),
    { width: 110, height: 36 },
  )
  try {
    await view.flush()
    view.mockInput.pressKey("5")
    await view.flush()
    view.mockInput.pressKey("j")
    await view.flush()
    view.mockInput.pressEnter()
    await view.flush()
    expect(opened).toEqual([9809])
    const frame = view.captureCharFrame()
    expect(frame).toContain("Build terminal UI")
    expect(frame).toContain("Build and test")
    expect(frame).toContain("Jobs · 1/1 completed")
    expect(frame).toContain("Run unit tests")
    expect(frame).not.toContain("Summary")
    view.mockInput.pressKey("j")
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toContain("Run unit tests")
    view.mockInput.pressKey("o")
    view.mockInput.pressKey("y")
    await view.flush()
    expect(browser).toEqual(["actions/runs/9809"])
    expect(copies).toEqual([`${githubDataFixture.repo.url}/actions/runs/9809`])
    view.mockInput.pressKey("1")
    await view.flush()
    view.mockInput.pressKey("5")
    await view.flush()
    expect(opened).toHaveLength(1)
    expect(view.captureCharFrame()).toContain("Run unit tests")
    view.resize(45, 24)
    await view.flush()
    expect(view.captureCharFrame()).toContain("Run unit tests")
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await view.flush()
    expect(view.captureCharFrame()).not.toContain("Run unit tests")
    expect(view.captureCharFrame()).toContain("▌ ✓ Build and test")
    expect(detail()?.id).toBe(9809)
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await view.flush()
    expect(detail()).toBeUndefined()
    view.mockInput.pressEnter()
    await view.flush()
    expect(opened).toEqual([9809, 9809])
    view.mockInput.pressKey("r")
    await view.flush()
    expect(opened).toEqual([9809, 9809, 9809])
    setDetail((current) => ({
      ...current!,
      resource: { status: "error", phase: "load", message: "Run refresh failed", value: current!.resource.value },
      jobs: { status: "error", phase: "pagination", message: "Jobs page failed", value: current!.jobs.value },
    }))
    await view.flush()
    view.mockInput.pressKey("r")
    await view.flush()
    expect(opened).toEqual([9809, 9809, 9809, 9809])
    expect(jobPages).toBe(0)
  } finally {
    view.renderer.destroy()
  }
})

test("run detail refreshes stay quiet while retaining content and footer hints", async () => {
  const value = { ...workflowRunFixture, status: "in_progress", conclusion: "" }
  const jobs = { items: [workflowJobFixture], page: 1, hasMore: false }
  const [detail, setDetail] = createSignal<RunDetailState>({
    id: 9812,
    resource: { status: "ready", value },
    jobs: { status: "ready", value: jobs },
  })
  const [operations, setOperations] = createSignal(repositoryOperationsFixture)
  const view = await testRender(
    () => (
      <App
        data={githubDataFixture}
        operations={operations()}
        runDetail={detail()}
        config={{ ...defaultConfig, showStatusBarHints: true }}
      />
    ),
    { width: 110, height: 36 },
  )
  const footer = () => view.captureCharFrame().split("\n").filter(Boolean).at(-1)!.trim()
  try {
    await view.flush()
    view.mockInput.pressKey("5")
    await view.flush()
    view.mockInput.pressEnter()
    await view.flush()
    expect(footer()).toContain("enter read detail")
    view.mockInput.pressKey("j")
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toContain("Run unit tests")
    const hints = footer()
    expect(hints).toContain("esc jobs")
    expect(hints).toContain("r refresh")
    for (const part of ["resource", "jobs"] as const) {
      setDetail({
        id: 9812,
        resource: part === "resource" ? { status: "loading", phase: "load", value } : { status: "ready", value },
        jobs: { status: "loading", phase: "load", value: jobs },
      })
      setOperations({ ...repositoryOperationsFixture, refresh: { status: "loading" } })
      await view.flush()
      await Bun.sleep(250)
      await view.flush()
      expect(view.captureCharFrame()).not.toContain("Refreshing")
      expect(view.captureCharFrame()).toContain("Run unit tests")
      expect(footer()).toBe(hints.replace(" · r refresh", ""))
    }
    setOperations(repositoryOperationsFixture)
    setDetail({ id: 9812, resource: { status: "ready", value }, jobs: { status: "loading", phase: "pagination", value: jobs } })
    await view.flush()
    await Bun.sleep(250)
    await view.flush()
    expect(footer()).toContain("Loading more")
  } finally {
    view.renderer.destroy()
  }
})

test("active run details poll every five seconds, pause off-tab, and stop on completion or close", async () => {
  const timers = new Map<ReturnType<typeof setInterval>, () => void>()
  const interval = globalThis.setInterval
  const clear = globalThis.clearInterval
  const start = spyOn(globalThis, "setInterval").mockImplementation(((...args: Parameters<typeof setInterval>) => {
    const [callback, delay, ...rest] = args
    const timer = interval(callback, delay === 5000 ? 2 ** 30 : delay, ...rest)
    if (delay === 5000) timers.set(timer, () => callback(...rest))
    return timer
  }) as typeof setInterval)
  const stop = spyOn(globalThis, "clearInterval").mockImplementation(((timer: Parameters<typeof clearInterval>[0]) => {
    if (typeof timer === "object") timers.delete(timer)
    clear(timer)
  }) as typeof clearInterval)
  const [detail, setDetail] = createSignal<RunDetailState>()
  let loads = 0
  let complete = false
  let jobsComplete = false
  const view = await testRender(
    () => (
      <App
        data={githubDataFixture}
        operations={repositoryOperationsFixture}
        runDetail={detail()}
        onLoadRun={async (id) => {
          loads++
          setDetail({
            id,
            resource: {
              status: "ready",
              value: {
                ...workflowRunFixture,
                id,
                status: complete ? "completed" : "in_progress",
                conclusion: complete ? "success" : "",
              },
            },
            jobs: {
              status: "ready",
              value: { items: [{ ...workflowJobFixture, status: jobsComplete ? "completed" : "in_progress" }], page: 1, hasMore: false },
            },
          })
        }}
        onCloseRun={() => setDetail(undefined)}
      />
    ),
    { width: 110, height: 36 },
  )
  const tick = async () => {
    for (const callback of [...timers.values()]) callback()
    await view.flush()
  }
  try {
    await view.flush()
    view.mockInput.pressKey("5")
    await view.flush()
    view.mockInput.pressEnter()
    await view.flush()
    expect(loads).toBe(1)
    expect(timers.size).toBe(1)
    await tick()
    expect(loads).toBe(2)
    view.mockInput.pressKey("1")
    await view.flush()
    expect(timers.size).toBe(0)
    await tick()
    expect(loads).toBe(2)
    view.mockInput.pressKey("5")
    await view.flush()
    expect(timers.size).toBe(1)
    complete = true
    await tick()
    expect(loads).toBe(3)
    expect(timers.size).toBe(1) // The run endpoint can finish before the jobs endpoint catches up.
    jobsComplete = true
    await tick()
    expect(loads).toBe(4)
    expect(timers.size).toBe(0)
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await view.flush()
    complete = false
    view.mockInput.pressEnter()
    await view.flush()
    expect(timers.size).toBe(1)
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await view.flush()
    expect(timers.size).toBe(0)
    view.mockInput.pressEnter()
    await view.flush()
    expect(timers.size).toBe(1)
    view.renderer.destroy()
    expect(timers.size).toBe(0)
  } finally {
    if (!view.renderer.isDestroyed) view.renderer.destroy()
    for (const timer of timers.keys()) clear(timer)
    start.mockRestore()
    stop.mockRestore()
  }
})

async function renderPolledRun(load: (id: number) => RunDetailState) {
  const timers = new Map<ReturnType<typeof setInterval>, () => void>()
  const interval = globalThis.setInterval
  const clear = globalThis.clearInterval
  const start = spyOn(globalThis, "setInterval").mockImplementation(((...args: Parameters<typeof setInterval>) => {
    const [callback, delay, ...rest] = args
    const timer = interval(callback, delay === 5000 ? 2 ** 30 : delay, ...rest)
    if (delay === 5000) timers.set(timer, () => callback(...rest))
    return timer
  }) as typeof setInterval)
  const stop = spyOn(globalThis, "clearInterval").mockImplementation(((timer: Parameters<typeof clearInterval>[0]) => {
    if (typeof timer === "object") timers.delete(timer)
    clear(timer)
  }) as typeof clearInterval)
  const [detail, setDetail] = createSignal<RunDetailState>()
  const state = { loads: 0 }
  const view = await testRender(
    () => (
      <App
        data={githubDataFixture}
        operations={repositoryOperationsFixture}
        runDetail={detail()}
        onLoadRun={async (id) => {
          state.loads++
          setDetail(load(id))
        }}
        onCloseRun={() => setDetail(undefined)}
      />
    ),
    { width: 110, height: 36 },
  )
  await view.flush()
  view.mockInput.pressKey("5")
  await view.flush()
  view.mockInput.pressEnter()
  await view.flush()
  return {
    state,
    timers,
    async tick() {
      for (const callback of [...timers.values()]) callback()
      await view.flush()
    },
    dispose() {
      if (!view.renderer.isDestroyed) view.renderer.destroy()
      for (const timer of timers.keys()) clear(timer)
      start.mockRestore()
      stop.mockRestore()
    },
  }
}

test("failing run refreshes back off and then stop polling", async () => {
  const value = { ...workflowRunFixture, status: "in_progress", conclusion: "" }
  const run = await renderPolledRun((id) => ({
    id,
    resource: { status: "error", phase: "load", message: "Run unavailable", value },
    jobs: { status: "error", phase: "load", message: "Run unavailable" },
  }))
  try {
    expect(run.state.loads).toBe(1)
    const refreshedAt: number[] = []
    for (let tick = 1; tick <= 60 && run.timers.size; tick++) {
      const before = run.state.loads
      await run.tick()
      if (run.state.loads > before) refreshedAt.push(tick)
    }
    // 5 s, then 10, 20, 40 and 60 s apart, then no more.
    expect(refreshedAt).toEqual([1, 3, 7, 15, 27, 39])
    expect(run.timers.size).toBe(0)
  } finally {
    run.dispose()
  }
})

test("a finished run whose steps never complete stops polling", async () => {
  const job = { ...workflowJobFixture, steps: [{ ...workflowJobFixture.steps[0]!, status: "pending", conclusion: "" }] }
  const run = await renderPolledRun((id) => ({
    id,
    resource: { status: "ready", value: { ...workflowRunFixture, id, conclusion: "cancelled" } },
    jobs: { status: "ready", value: { items: [{ ...job, conclusion: "cancelled" }], page: 1, hasMore: false } },
  }))
  try {
    for (let tick = 0; tick < 10 && run.timers.size; tick++) await run.tick()
    expect(run.state.loads).toBe(4)
    expect(run.timers.size).toBe(0)
  } finally {
    run.dispose()
  }
})

test("retained run errors stay in the status bar without toasts across automatic retries, until success or a manual retry", async () => {
  const notices: (() => void)[] = []
  const timeout = globalThis.setTimeout
  const start = spyOn(globalThis, "setTimeout").mockImplementation(((...args: Parameters<typeof setTimeout>) => {
    const [callback, delay, ...rest] = args
    if (delay === 5000) notices.push(() => callback(...rest))
    return timeout(callback, delay, ...rest)
  }) as typeof setTimeout)
  const value = { ...workflowRunFixture, status: "in_progress", conclusion: "" }
  const jobs = { items: [workflowJobFixture], page: 1, hasMore: false }
  const [detail, setDetail] = createSignal<RunDetailState>()
  let failure: "resource" | "jobs" | undefined
  let loads = 0
  const refresh = async (id: number) => {
    loads++
    const previousJobs = detail()?.jobs ?? { status: "ready" as const, value: jobs }
    setDetail({ id, resource: { status: "loading", phase: "load", value }, jobs: { status: "loading", phase: "load", value: jobs } })
    await Promise.resolve()
    if (failure === "resource") {
      setDetail({ id, resource: { status: "error", phase: "load", message: "Run unavailable", value }, jobs: previousJobs })
      return
    }
    setDetail({ id, resource: { status: "ready", value }, jobs: { status: "loading", phase: "load", value: jobs } })
    await Promise.resolve()
    setDetail({
      id,
      resource: { status: "ready", value },
      jobs:
        failure === "jobs"
          ? { status: "error", phase: "load", message: "Jobs unavailable", value: jobs }
          : { status: "ready", value: jobs },
    })
  }
  const view = await testRender(
    () => (
      <App
        data={githubDataFixture}
        operations={repositoryOperationsFixture}
        runDetail={detail()}
        onLoadRun={refresh}
        onCloseRun={() => setDetail(undefined)}
      />
    ),
    { width: 110, height: 36 },
  )
  try {
    await view.flush()
    view.mockInput.pressKey("5")
    await view.flush()
    view.mockInput.pressEnter()
    await view.flush()
    // Detail errors live in the status bar, not in toasts, so a retained error is shown exactly once.
    const errors = () =>
      view
        .captureCharFrame()
        .split("\n")
        .filter((line) => line.includes("unavailable"))
        .map((line) => line.trim())
    for (const [part, message] of [
      ["resource", "Run unavailable"],
      ["jobs", "Jobs unavailable"],
    ] as const) {
      const shown = [`× ${message} · r retry`]
      failure = part
      await refresh(9812)
      await view.flush()
      expect(errors()).toEqual(shown)
      await refresh(9812)
      await view.flush()
      expect(errors()).toEqual(shown)
      const before = loads
      view.mockInput.pressKey("r")
      await view.flush()
      expect(loads).toBe(before + 1)
      expect(errors()).toEqual(shown)
      failure = undefined
      await refresh(9812)
      await view.flush()
      expect(errors()).toEqual([])
      failure = part
      await refresh(9812)
      await view.flush()
      expect(errors()).toEqual(shown)
      failure = undefined
      await refresh(9812)
      await view.flush()
      expect(errors()).toEqual([])
    }
    expect(notices).toHaveLength(0)
  } finally {
    view.renderer.destroy()
    start.mockRestore()
  }
})

test("run details wrap names at whitespace, paths after separators, and keep outcomes whole under their text", async () => {
  const run = {
    ...workflowRunFixture,
    branch: "octocat/fix/turbopack-sourcemap-names-for-scope-hoisted-modules-102474",
    workflowPath: ".github/workflows/build_and_test_with_a_long_name/reusable-build-and-test-workflow.yml",
  }
  const job = {
    ...workflowJobFixture,
    name: "test integration (3/7, linux, node 22) / build-and-test / run-tests-with-retries.sh",
    runner: "ubuntu-latest-16-core-self-hosted.runner-group/pool-7",
    steps: [
      {
        ...workflowJobFixture.steps[0]!,
        name: "Run actions/checkout@v4 with fetch-depth 25 and sparse checkout of packages/next/src/server and test/e2e directories",
      },
      {
        ...workflowJobFixture.steps[0]!,
        number: 2,
        name: "node run-tests.js --timings -g 3/7 -c ${TEST_CONCURRENCY} --type integration test/integration/app-dir/index.test.ts",
      },
    ],
  }
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <KeybindingsProvider>
          <RunScreen
            id={run.id}
            inline
            detail={{
              id: run.id,
              resource: { status: "ready", value: run },
              jobs: { status: "ready", value: { items: [job], page: 1, hasMore: false } },
            }}
            active={false}
            interactive={false}
            showScrollbar={false}
          />
        </KeybindingsProvider>
      </ThemeProvider>
    ),
    { width: 100, height: 30 },
  )
  try {
    const rows = async () => {
      await view.renderOnce()
      await view.flush()
      return view
        .captureCharFrame()
        .split("\n")
        .map((row) => row.trimEnd())
    }
    expect(await rows()).toEqual(
      expect.arrayContaining([
        "  ✓ test integration (3/7, linux, node 22) / build-and-test / run-tests-with-retries.sh",
        "    · success · 1m 0s",
        "    Runner: ubuntu-latest-16-core-self-hosted.runner-group/pool-7",
        "    ✓ Run actions/checkout@v4 with fetch-depth 25 and sparse checkout of packages/next/src/server",
        "      and test/e2e directories · success · 1m 0s",
        "    ✓ node run-tests.js --timings -g 3/7 -c ${TEST_CONCURRENCY} --type integration",
        "      test/integration/app-dir/index.test.ts · success · 1m 0s",
      ]),
    )
    expect(view.captureCharFrame()).not.toMatch(/[\u00a0\ufdd0-\ufdef\ufffd]/)
    view.resize(60, 40)
    expect(await rows()).toEqual(
      expect.arrayContaining([
        expect.stringContaining("octocat/fix/"),
        expect.stringContaining("hoisted-modules-102474 ·"),
        expect.stringContaining("abcdef1"),
        "  .github/workflows/build_and_test_with_a_long_name/",
        "  reusable-build-and-test-workflow.yml",
        "  ✓ test integration (3/7, linux, node 22) /",
        "    build-and-test / run-tests-with-retries.sh",
        "    · success · 1m 0s",
        "    Runner:",
        "    ubuntu-latest-16-core-self-hosted.runner-group/pool-7",
      ]),
    )
  } finally {
    view.renderer.destroy()
  }
})

test("job previews follow the cursor and clicks, retaining selection through refresh and pagination", async () => {
  const failed = { ...workflowJobFixture, conclusion: "failure", steps: [{ ...workflowJobFixture.steps[0]!, conclusion: "failure" }] }
  const lint = { ...workflowJobFixture, id: 124, name: "Lint", steps: [{ ...workflowJobFixture.steps[0]!, name: "Run linter" }] }
  const run = { ...workflowRunFixture, conclusion: "failure" }
  const initial = { items: [lint, failed], page: 1, hasMore: true }
  const [jobs, setJobs] = createSignal<RunDetailState["jobs"]>({ status: "ready", value: initial })
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <KeybindingsProvider>
          <RunScreen
            id={run.id}
            detail={{ id: run.id, resource: { status: "ready", value: run }, jobs: jobs() }}
            active
            interactive
            showScrollbar
            onLoadMore={() => setJobs((current) => ({ status: "loading", phase: "pagination", value: current.value! }))}
          />
        </KeybindingsProvider>
      </ThemeProvider>
    ),
    { width: 110, height: 26 },
  )
  const frame = () => view.captureCharFrame()
  const click = async (label: string) => {
    const rows = frame().split("\n")
    const y = rows.findIndex((row) => row.includes(label))
    expect(y).toBeGreaterThanOrEqual(0)
    await view.mockMouse.click(rows[y]!.indexOf(label) + 1, y)
    await view.flush()
  }
  try {
    await view.flush()
    expect(frame()).toContain("Jobs · 2 done / 2 loaded")
    expect(frame()).not.toContain("2/2 completed")
    expect(frame()).not.toContain("Summary")
    expect(frame()).toContain("Run unit tests")
    expect(frame()).not.toContain("Run linter")
    expect(frame()).not.toMatch(/View on GitHub|Actions \/|Back to jobs|View failed job|Load more jobs/)
    expect(frame()).toContain("Failed · CI #42 · 1m 0s")
    view.mockInput.pressKey("k")
    await view.flush()
    expect(frame()).toContain("Run linter")
    view.mockInput.pressKey("j")
    await view.flush()
    expect(frame()).toContain("Run unit tests")
    expect(frame()).not.toContain("Run linter")
    expect(jobs().status).toBe("loading")
    setJobs({
      status: "ready",
      value: { ...initial, items: [lint, { ...failed, steps: [...failed.steps, { ...failed.steps[0]!, number: 2, name: "Post build" }] }] },
    })
    await view.flush()
    expect(frame()).toContain("Post build")
    await click("Lint")
    expect(frame()).toContain("Run linter")
    expect(frame()).not.toContain("Run unit tests")
    view.mockInput.pressKey("j")
    await view.flush()
    expect(frame()).toContain("Run unit tests")
    const pending = { ...lint, id: 125, name: "Type check", status: "in_progress", conclusion: "" }
    const loaded = [lint, failed, { ...lint, id: 126, conclusion: "skipped" }, { ...lint, id: 127, conclusion: "cancelled" }]
    setJobs({ status: "ready", value: { items: [...loaded, pending], page: 2, hasMore: false } })
    await view.flush()
    expect(frame()).toContain("Jobs · 4/5 completed")
    setJobs({
      status: "ready",
      value: { items: [...loaded, { ...pending, status: "completed", conclusion: "success" }], page: 2, hasMore: false },
    })
    await view.flush()
    expect(frame()).toContain("Jobs · 5/5 completed")
    expect(frame()).toContain("Type check")
    expect(frame()).toContain("Run unit tests")
    expect(frame()).not.toContain("Load more jobs")
  } finally {
    await view.dispose()
  }
})

test("run detail keeps the time column aligned, moves the focus accent and labels iconless outcomes", async () => {
  const [icons, setIcons] = createSignal<"none" | "unicode">("unicode")
  const run = { ...workflowRunFixture, status: "queued", conclusion: "", startedAt: null }
  const step = workflowJobFixture.steps[0]!
  const job = {
    ...workflowJobFixture,
    name: "dynamo-unittest / matrix linux cpu / shard 14",
    steps: [
      step,
      { ...step, number: 2, name: "Compile", status: "in_progress", conclusion: "", completedAt: null },
      { ...step, number: 3, name: "Publish", conclusion: "skipped" },
    ],
  }
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <IconProvider style={icons()}>
          <RunScreen
            id={run.id}
            detail={{
              id: run.id,
              resource: { status: "ready", value: run },
              jobs: { status: "ready", value: { items: [job], page: 1, hasMore: false } },
            }}
            active
            interactive
            showScrollbar={false}
          />
        </IconProvider>
      </ThemeProvider>
    ),
    { width: 92, height: 25 },
  )
  const frame = () => view.captureCharFrame()
  const row = (name: string) =>
    frame()
      .split("\n")
      .find((line) => line.includes(name))!
      .trimEnd()
  try {
    await view.flush()
    expect(frame()).toContain("Queued · CI #42 · ")
    expect(frame()).not.toMatch(/ · —|Runner:/)
    expect(frame()).toMatch(/dynamo[^\n]*\.\.\.[^\n]*shard 14/)
    expect(frame()).toContain(job.name)
    expect(row("Run unit tests")).not.toContain("Passed")
    expect(row("Publish")).toContain("Skipped")
    expect(row("Compile")).toContain("Running")
    expect(row("Run unit tests").length).toBe(row("Steps").length)
    expect(row("Publish").length).toBe(row("Run unit tests").length)
    view.mockInput.pressEnter()
    await view.flush()
    expect(frame()).toContain("▌ Steps")
    expect(frame()).not.toContain("▌ ✓ dynamo")
    setIcons("none")
    await view.flush()
    expect(row("Run unit tests")).toContain("Passed")
    view.mockInput.pressEscape()
    await Bun.sleep(30)
    await view.flush()
    expect(frame()).not.toContain("▌ Steps")
  } finally {
    await view.dispose()
  }
})

test("static run output includes steps from every job beyond the first viewport", async () => {
  const jobs = Array.from({ length: 20 }, (_, id) => ({
    ...workflowJobFixture,
    id,
    steps: [{ ...workflowJobFixture.steps[0]!, name: `step for job ${id}` }],
  }))
  const output = await renderStaticPage(
    () => (
      <RunScreen
        id={workflowRunFixture.id}
        inline
        active={false}
        interactive={false}
        showScrollbar={false}
        detail={{
          id: workflowRunFixture.id,
          resource: { status: "ready", value: workflowRunFixture },
          jobs: { status: "ready", value: { items: jobs, page: 1, hasMore: false } },
        }}
      />
    ),
    { width: 80, config: defaultConfig, color: false },
  )
  expect(output).toContain("step for job 0")
  expect(output).toContain("step for job 19")
})
