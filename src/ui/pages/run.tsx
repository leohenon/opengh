import { MouseButton, TextAttributes, type ScrollBoxRenderable, type TextRenderable } from "@opentui/core"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { useKeyActions } from "../keybindings"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { defaultConfig, type PageWidth } from "../../config"
import type { WorkflowJob, WorkflowRunDetail, WorkflowRunSummary } from "../../models"
import type { RunDetailState } from "../../repository-state"
import { ListLine } from "../components/list-line"
import { SelectableList } from "../components/selectable-list"
import { ResourceStateView } from "../components/resource-state"
import { detailContentWidth } from "../detail-layout"
import { ago, exactDate, fitMiddle } from "../format"
import { useIcons } from "../icon-style"
import { iconPrefix } from "../icons"
import { createScrollbarVisibility } from "../scrollbar-visibility"
import { useTheme } from "../theme"
import { wrapAtWhitespace } from "../whitespace-wrap"
import { runColor, runIcon, runState } from "../workflow-status"

const MAX_FAILED_POLLS = 6
const MAX_SETTLING_POLLS = 3

function duration(start: string | null, end: string | null, running: boolean) {
  if (!start || (!end && !running)) return ""
  const elapsed = (end ? Date.parse(end) : Date.now()) - Date.parse(start)
  if (!Number.isFinite(elapsed) || elapsed < 0) return ""
  const seconds = Math.floor(elapsed / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function Marker(props: { icon: string; fg: string }) {
  return (
    <Show when={props.icon}>
      <text flexShrink={0} fg={props.fg}>
        {iconPrefix(props.icon)}
      </text>
    </Show>
  )
}

function outcome(state: string, elapsed: string) {
  return ` ${`· ${state}${elapsed ? ` · ${elapsed}` : ""}`.replaceAll(" ", "\u00a0")}`
}

function stateLabel(run: Pick<WorkflowRunSummary, "status" | "conclusion">) {
  const state = runState(run)
  if (state === "in progress") return "Running"
  if (state === "failure") return "Failed"
  if (state === "success") return "Passed"
  return state.charAt(0).toUpperCase() + state.slice(1)
}

function jobDuration(job: WorkflowJob) {
  return duration(job.startedAt, job.completedAt, job.status === "in_progress")
}

function RunMetadata(props: { run: WorkflowRunDetail }) {
  const { colors } = useTheme()
  const renderer = useRenderer()
  const run = () => props.run
  const repositoryUrl = () => run().url.replace(/\/actions\/runs\/\d+.*$/, "")
  return (
    <>
      <text width="100%" fg={colors.muted}>
        Attempt {run().attempt} · Created {exactDate(run().createdAt)}
      </text>
      <Show when={run().startedAt}>
        {(started) => (
          <text width="100%" fg={colors.muted}>
            Started {exactDate(started())}
          </text>
        )}
      </Show>
      <text width="100%" fg={colors.muted}>
        Updated {exactDate(run().updatedAt)}
      </text>
      <Show when={run().workflowPath}>
        <text ref={(node) => wrapAtWhitespace(renderer, node, "/")} width="100%" fg={colors.muted}>
          <a
            href={`${repositoryUrl()}/blob/${encodeURIComponent(run().sha)}/${run().workflowPath.split("/").map(encodeURIComponent).join("/")}`}
          >
            {run().workflowPath}
          </a>
        </text>
      </Show>
    </>
  )
}

function RunContext(props: { run: WorkflowRunDetail }) {
  const { colors } = useTheme()
  const renderer = useRenderer()
  const run = () => props.run
  const repositoryUrl = () => run().url.replace(/\/actions\/runs\/\d+.*$/, "")
  return (
    <text ref={(node) => wrapAtWhitespace(renderer, node, "/-")} width="100%" fg={colors.muted}>
      {run().event}
      <Show when={run().actor}>
        {(actor) => (
          <>
            {" "}
            · <a href={`https://github.com/${actor()}`}>{actor()}</a>
          </>
        )}
      </Show>
      <Show when={run().branch}>
        {(branch) => (
          <>
            {" "}
            · <a href={`${repositoryUrl()}/tree/${encodeURIComponent(branch())}`}>{branch()}</a>
          </>
        )}
      </Show>
      <Show when={run().sha}>
        {(sha) => (
          <>
            {" "}
            · <a href={`${repositoryUrl()}/commit/${sha()}`}>{sha().slice(0, 7)}</a>
          </>
        )}
      </Show>
    </text>
  )
}

function RunJob(props: { job: WorkflowJob; url: string; inline?: boolean; focused?: boolean }) {
  const { colors } = useTheme()
  const icons = useIcons()
  const renderer = useRenderer()
  const wrap = (node: TextRenderable) => wrapAtWhitespace(renderer, node)
  const job = () => props.job
  const url = () => `${props.url}/job/${job().id}`
  return (
    <box flexDirection="column" width="100%" minWidth={0} flexShrink={0} marginTop={props.inline ? 1 : 0}>
      <box flexDirection="row" width="100%" minWidth={0}>
        <Marker icon={runIcon(job(), icons().workflow)} fg={runColor(job(), colors)} />
        <box flexDirection="column" flexGrow={1} flexBasis={0} minWidth={0}>
          <text ref={wrap} width="100%" fg={colors.text} attributes={TextAttributes.BOLD}>
            <Show when={props.inline} fallback={job().name}>
              <a href={url()}>{job().name}</a>
            </Show>
            <Show when={props.inline}>
              <span style={{ fg: runColor(job(), colors) }}>{outcome(runState(job()), jobDuration(job()))}</span>
            </Show>
          </text>
          <Show
            when={props.inline}
            fallback={
              <text width="100%" fg={colors.muted}>
                <span style={{ fg: runColor(job(), colors) }}>{stateLabel(job())}</span>
                {jobDuration(job()) && ` · ${jobDuration(job())}`}
              </text>
            }
          >
            <text ref={wrap} width="100%" fg={colors.muted}>
              Runner: {job().runner || "Not assigned"}
            </text>
          </Show>
        </box>
      </box>
      <Show when={!props.inline}>
        <box
          marginTop={1}
          height={2}
          flexShrink={0}
          flexDirection="row"
          justifyContent="space-between"
          border={["bottom"]}
          borderColor={colors.border}
        >
          <text fg={props.focused ? colors.blue : colors.text} attributes={TextAttributes.BOLD}>
            {props.focused ? "▌ Steps" : "Steps"}
          </text>
          <text fg={colors.muted}>Time</text>
        </box>
      </Show>
      <box flexDirection="column" width="100%" minWidth={0} paddingLeft={props.inline ? 2 : 0}>
        <For each={job().steps} fallback={<text fg={colors.muted}>No steps.</text>}>
          {(step) => {
            const marker = () => runIcon(step, icons().workflow)
            const elapsed = () => duration(step.startedAt, step.completedAt, step.status === "in_progress")
            return (
              <box flexDirection="row" width="100%" minWidth={0}>
                <Marker icon={marker()} fg={runColor(step, colors)} />
                <text ref={wrap} flexGrow={1} flexBasis={0} minWidth={0} fg={colors.text}>
                  {step.name}
                  <span style={{ fg: runColor(step, colors) }}>
                    {props.inline
                      ? outcome(runState(step), elapsed())
                      : marker() && step.status === "completed" && step.conclusion === "success"
                        ? ""
                        : ` · ${stateLabel(step)}`}
                  </span>
                </text>
                <Show when={!props.inline}>
                  <text flexShrink={0} fg={colors.muted}>
                    {elapsed().padStart(9)}
                  </text>
                </Show>
              </box>
            )
          }}
        </For>
      </box>
    </box>
  )
}

const SIDEBAR_WIDTH = 29

export function RunScreen(props: {
  id: number
  summary?: WorkflowRunSummary
  detail: RunDetailState
  active: boolean
  onRefresh?: () => Promise<void>
  onLoadMore?: () => void
  onReadingChange?: (reading: boolean) => void
  interactive: boolean
  inline?: boolean
  showScrollbar: boolean
  pageWidth?: PageWidth
}) {
  const { colors } = useTheme()
  const icons = useIcons()
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const split = () => !props.inline && dimensions().width >= 86
  const centered = () => (props.pageWidth ?? defaultConfig.pageWidth) === "centered"
  const contentWidth = () => detailContentWidth(props.pageWidth, split() ? SIDEBAR_WIDTH : 0)
  const run = () => props.detail.resource.value
  const jobs = () => props.detail.jobs.value
  let scroll: ScrollBoxRenderable | undefined
  const bindScrollbar = createScrollbarVisibility(() => props.showScrollbar)
  // Failed refreshes back off from 5 s to 60 s, then stop until a manual refresh.
  // Steps can lag behind a finished run, but a cancelled run may never complete them.
  const [failedPolls, setFailedPolls] = createSignal(0)
  const [settlingPolls, setSettlingPolls] = createSignal(0)
  createEffect(
    on(
      () => props.id,
      () => {
        setFailedPolls(0)
        setSettlingPolls(0)
      },
    ),
  )
  createEffect(() => {
    if (props.detail.resource.status === "ready" && props.detail.jobs.status === "ready") setFailedPolls(0)
  })
  const runFinished = () =>
    props.detail.resource.value?.status === "completed" &&
    props.detail.jobs.status === "ready" &&
    props.detail.jobs.value.items.every((job) => job.status === "completed")
  const polling = createMemo(
    () =>
      props.active &&
      Boolean(props.onRefresh) &&
      props.detail.resource.value !== undefined &&
      failedPolls() < MAX_FAILED_POLLS &&
      (!runFinished() ||
        (settlingPolls() < MAX_SETTLING_POLLS &&
          props.detail.jobs.value?.items.some((job) => job.steps.some((step) => step.status !== "completed")) === true)),
  )

  createEffect(() => {
    if (!polling()) return
    let skip = 0
    // The session prevents overlapping loads and preserves data on refresh failures.
    const timer = setInterval(() => {
      if (skip > 0) return void skip--
      const settling = runFinished()
      void props.onRefresh?.().then(() => {
        if (settling) setSettlingPolls((count) => count + 1)
        if (props.detail.resource.status !== "error" && props.detail.jobs.status !== "error") return
        const failures = failedPolls() + 1
        skip = Math.min(2 ** failures, 12) - 1
        setFailedPolls(failures)
      })
    }, 5000)
    onCleanup(() => clearInterval(timer))
  })

  const [cursor, setCursor] = createSignal<number>()
  const [reading, setReading] = createSignal(false)
  createEffect(() => props.onReadingChange?.(reading()))
  const selectedJob = createMemo<WorkflowJob | undefined>((previous) => {
    const items = jobs()?.items ?? []
    return (
      items.find((job) => job.id === cursor()) ??
      items.find((job) => job.id === previous?.id) ??
      items.find((job) => job.conclusion === "failure" || job.conclusion === "timed_out") ??
      items.find((job) => job.status === "in_progress") ??
      items[0]
    )
  })
  const selectedKey = () => selectedJob()?.id
  const navVisible = () => !props.inline && Boolean(run()) && (split() || !reading())
  const bodyVisible = () => props.inline || !run() || split() || reading()
  const jobsHeading = createMemo(() => {
    const page = jobs()
    if (!page) return props.detail.jobs.status === "loading" ? "Jobs · Loading…" : "Jobs"
    const total = page.items.length
    const completed = page.items.filter((job) => job.status === "completed").length
    if (page.hasMore) return `Jobs · ${completed} done / ${total} loaded`
    if (!total) return "Jobs · 0"
    return `Jobs · ${completed}/${total} completed`
  })
  const jobCounts = createMemo(() => {
    const counts = new Map<string, number>()
    for (const job of jobs()?.items ?? []) {
      const state = stateLabel(job).toLowerCase()
      counts.set(state, (counts.get(state) ?? 0) + 1)
    }
    return Array.from(counts, ([status, count]) => `${count} ${status}`).join(" · ")
  })
  createEffect(on(selectedKey, () => scroll?.scrollTo(0), { defer: true }))
  useKeyActions(
    {
      "navigation.activate": () => {
        if (!selectedJob() || reading()) return false
        setReading(true)
      },
      "navigation.back": () => {
        if (!reading()) return false
        setReading(false)
      },
    },
    { when: () => props.interactive },
  )
  useKeyActions(
    {
      "navigation.up": () => scroll!.scrollBy(-1),
      "navigation.down": () => scroll!.scrollBy(1),
      "navigation.last": () => scroll!.scrollTo(Math.max(0, scroll!.scrollHeight - scroll!.viewport.height)),
      "navigation.first": () => scroll!.scrollTo(0),
      "navigation.halfPageUp": () => scroll!.scrollBy(-Math.max(1, Math.floor(scroll!.viewport.height / 2))),
      "navigation.halfPageDown": () => scroll!.scrollBy(Math.max(1, Math.floor(scroll!.viewport.height / 2))),
      "navigation.pageUp": () => scroll!.scrollBy(-scroll!.viewport.height),
      "navigation.pageDown": () => scroll!.scrollBy(scroll!.viewport.height),
    },
    { when: () => props.interactive && reading() && Boolean(scroll) },
  )

  return (
    <box
      flexGrow={1}
      minHeight={0}
      flexDirection="column"
      alignItems={centered() ? "center" : "stretch"}
      backgroundColor={colors.canvas}
      paddingX={2}
    >
      <box width="100%" maxWidth={contentWidth()} flexDirection="column" flexShrink={0} paddingTop={1}>
        <text ref={(node) => wrapAtWhitespace(renderer, node)} width="100%" fg={colors.text} attributes={TextAttributes.BOLD}>
          {run()?.title || props.summary?.title || `Workflow run ${props.id}`}
        </text>
        <Show when={run()}>
          {(value) => (
            <text ref={(node) => wrapAtWhitespace(renderer, node, "/-")} width="100%" fg={colors.muted}>
              <span style={{ fg: runColor(value(), colors) }}>
                {iconPrefix(runIcon(value(), icons().workflow))}
                {stateLabel(value())}
              </span>
              {` · ${[`${value().name} #${value().number}`, duration(value().startedAt, value().status === "completed" ? value().updatedAt : null, value().status === "in_progress"), ago(value().createdAt)].filter(Boolean).join(" · ")}`}
            </text>
          )}
        </Show>
      </box>
      <box width="100%" maxWidth={contentWidth()} height={1} flexShrink={0} border={["bottom"]} borderColor={colors.border} />
      <box width="100%" maxWidth={contentWidth()} flexDirection="row" flexGrow={1} minHeight={0}>
        <Show when={!props.inline}>
          <box
            visible={navVisible()}
            width={split() ? SIDEBAR_WIDTH : "100%"}
            flexShrink={0}
            minHeight={0}
            flexDirection="column"
            paddingRight={split() ? 1 : 0}
            border={split() ? ["right"] : false}
            borderColor={colors.border}
          >
            <text fg={colors.muted} marginTop={1} width="100%" flexShrink={0}>
              {jobsHeading()}
            </text>
            <SelectableList
              items={jobs()?.items ?? []}
              itemKey={(job) => job.id}
              selectedItemKey={selectedKey()}
              onSelect={(job) => setCursor(job.id)}
              onMouseFocus={() => setReading(false)}
              onActivate={split() ? undefined : () => setReading(true)}
              dimSelection={reading()}
              onEndReached={() => {
                if (props.detail.jobs.status === "ready" && props.detail.jobs.value.hasMore) props.onLoadMore?.()
              }}
              endThreshold={1}
              active={props.interactive && navVisible() && !reading()}
              mouseActive={props.interactive && navVisible()}
              rowHeight={1}
              empty={jobs() ? "No jobs" : ""}
              showScrollbar={props.showScrollbar}
            >
              {(job, active) => {
                return (
                  <box flexGrow={1} flexBasis={0} minWidth={0}>
                    <ListLine fg={colors.text} attributes={active() ? TextAttributes.BOLD : TextAttributes.NONE}>
                      {(width) => {
                        const entry = job()
                        const marker = runIcon(entry, icons().workflow)
                        const status = marker ? iconPrefix(marker) : `${stateLabel(entry)} · `
                        return (
                          <>
                            <span style={{ fg: runColor(entry, colors) }}>{status}</span>
                            {fitMiddle(entry.name, width - Bun.stringWidth(status))}
                          </>
                        )
                      }}
                    </ListLine>
                  </box>
                )
              }}
            </SelectableList>
          </box>
        </Show>
        <scrollbox
          visible={bodyVisible()}
          id="run-detail-scroll"
          focusable={false}
          onMouseDown={(event) => {
            if (props.interactive && selectedJob() && event.button === MouseButton.LEFT) setReading(true)
          }}
          onMouseScroll={(event) => event.stopPropagation()}
          ref={(value) => {
            scroll = value
            bindScrollbar(value)
          }}
          flexGrow={1}
          flexBasis={0}
          minWidth={0}
          minHeight={0}
          scrollY
          scrollX={false}
          contentOptions={{ paddingTop: 1, paddingBottom: 1, paddingLeft: split() ? 2 : 0 }}
        >
          <ResourceStateView resource={props.detail.resource} hideError>
            {(value) => (
              <Show
                when={props.inline}
                fallback={
                  <ResourceStateView resource={props.detail.jobs} loadingLabel="Loading jobs…" hideError>
                    {() => (
                      <Show when={selectedJob()}>
                        {(job) => <RunJob job={job()} url={value().url} focused={reading() && props.interactive} />}
                      </Show>
                    )}
                  </ResourceStateView>
                }
              >
                <box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
                  <RunContext run={value()} />
                  <box marginTop={1} flexDirection="column">
                    <text fg={colors.text} attributes={TextAttributes.BOLD}>
                      Jobs{jobCounts() ? ` · ${jobCounts()}${jobs()?.hasMore ? " (loaded)" : ""}` : ""}
                    </text>
                    <ResourceStateView resource={props.detail.jobs} loadingLabel="Loading jobs…" hideError>
                      {(loaded) => (
                        <For each={loaded().items} fallback={<text fg={colors.muted}>No jobs.</text>}>
                          {(job) => <RunJob job={job} url={value().url} inline />}
                        </For>
                      )}
                    </ResourceStateView>
                  </box>
                  <box flexDirection="column" marginTop={1}>
                    <text fg={colors.text} attributes={TextAttributes.BOLD}>
                      Run metadata
                    </text>
                    <RunMetadata run={value()} />
                  </box>
                </box>
              </Show>
            )}
          </ResourceStateView>
        </scrollbox>
      </box>
    </box>
  )
}
