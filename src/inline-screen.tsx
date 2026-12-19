import { Match, Switch } from "solid-js"
import { loadConfig, type Config } from "./config"
import type { LaunchDetail } from "./launch-target"
import type { CommitDetail } from "./models"
import type { IssueDetailState, PullDetailState, RunDetailState } from "./repository-state"
import type { createGitHubClient } from "./github/client"
import { allPages, createInlineOperation, INLINE_INCOMPLETE, INLINE_MAX_BYTES, safeOutput, type InlineOperation } from "./inline"
import { isRequestInterrupted } from "./github/request-budget"
import { renderStaticPage } from "./ui/static-page"
import { IssueScreen } from "./ui/pages/issue"
import { PullScreen } from "./ui/pages/pull"
import { CommitScreen } from "./ui/pages/commit"
import { RunScreen } from "./ui/pages/run"

type Client = ReturnType<typeof createGitHubClient>
export type InlineScreenData = InlineScreenContent & { incomplete?: boolean }
type InlineScreenContent =
  | { kind: "incomplete"; repository: string }
  | { kind: "issue"; detail: IssueDetailState; defaultBranch?: string }
  | { kind: "pull"; detail: PullDetailState; defaultBranch?: string }
  | { kind: "commit"; commit: CommitDetail }
  | { kind: "run"; detail: RunDetailState }

const ready = <T,>(value: T) => ({ status: "ready" as const, value })
const page = <T,>(items: T[]) => ready({ items, page: 1, hasMore: false })

export async function loadInlineScreen(
  repository: string,
  target: LaunchDetail,
  client: Client,
  operation?: InlineOperation,
): Promise<InlineScreenData> {
  const owned = operation ? undefined : createInlineOperation()
  const current = operation ?? owned!
  try {
    const data = await loadScreen(repository, target, client, current)
    return current.incomplete ? { ...data, incomplete: true } : data
  } catch (error) {
    if (!isRequestInterrupted(error, current.options)) throw error
    current.markIncomplete()
    return { kind: "incomplete", repository }
  } finally {
    owned?.dispose()
  }
}

async function loadScreen(repository: string, target: LaunchDetail, client: Client, operation: InlineOperation): Promise<InlineScreenData> {
  const options = operation.options
  const detail: Exclude<LaunchDetail, { kind: "number" }> =
    target.kind === "number" ? { kind: await client.issueKind(repository, target.number, options), number: target.number } : target
  if (detail.kind === "issue" || detail.kind === "pull") {
    const number = detail.number
    const comments = allPages((index) => client.issueComments(repository, number, index, options), operation)
    const timeline = operation.optional(() => client.issueTimeline(repository, number, options), { references: [], events: [] })
    const metadata = operation.optional(() => client.metadata(repository, options), undefined)
    if (detail.kind === "issue") {
      const [issue, discussion, activity, repo] = await Promise.all([
        client.issue(repository, number, options),
        comments,
        timeline,
        metadata,
      ])
      return {
        kind: "issue",
        defaultBranch: repo?.defaultBranch,
        detail: {
          number,
          resource: ready(issue),
          comments: page(discussion),
          references: ready(activity.references),
          events: activity.events,
        },
      }
    }
    const [pull, discussion, activity, context, commits, repo] = await Promise.all([
      client.pull(repository, number, options),
      comments,
      timeline,
      operation.optional(() => client.pullContext(repository, number, options), undefined),
      operation.optional(() => client.pullCommits(repository, number, options), []),
      metadata,
    ])
    return {
      kind: "pull",
      defaultBranch: repo?.defaultBranch,
      detail: {
        number,
        resource: ready(pull),
        comments: page(discussion),
        references: ready(activity.references),
        events: activity.events,
        context: context ? ready(context) : { status: "error", phase: "load", message: INLINE_INCOMPLETE },
        commits: ready(commits),
      },
    }
  }
  if (detail.kind === "commit") {
    const sha = detail.sha
    const commit = await client.commit(repository, sha, 1, options)
    let current = commit
    const files = await allPages(async (page) => {
      if (page > 1) current = await client.commit(repository, sha, page, options)
      return current.files
    }, operation)
    return {
      kind: "commit",
      commit: {
        ...commit,
        files: { ...current.files, items: files, hasMore: false },
        filesTruncated: current.filesTruncated || operation.incomplete,
      },
    }
  }
  const run = await client.run(repository, detail.id, options)
  const jobs = await allPages((index) => client.runJobs(repository, run.id, run.attempt, index, options), operation)
  return { kind: "run", detail: { id: run.id, resource: ready(run), jobs: page(jobs) } }
}

export function InlineScreen(props: { data: InlineScreenData; config: Config }) {
  return (
    <Switch>
      <Match when={props.data.kind === "incomplete" && props.data}>
        {(data) => (
          <text>
            {safeOutput(data().repository)}
            {"\n"}
            {INLINE_INCOMPLETE}
          </text>
        )}
      </Match>
      <Match when={props.data.kind === "issue" && props.data}>
        {(data) => (
          <IssueScreen
            inlineMetadata
            number={data().detail.number}
            detail={data().detail}
            defaultBranch={data().defaultBranch}
            interactive={false}
            showScrollbar={false}
            pageWidth={props.config.pageWidth}
          />
        )}
      </Match>
      <Match when={props.data.kind === "pull" && props.data}>
        {(data) => (
          <PullScreen
            inlineMetadata
            number={data().detail.number}
            detail={data().detail}
            defaultBranch={data().defaultBranch}
            interactive={false}
            showScrollbar={false}
            pageWidth={props.config.pageWidth}
          />
        )}
      </Match>
      <Match when={props.data.kind === "commit" && props.data}>
        {(data) => (
          <CommitScreen
            sha={data().commit.sha}
            resource={ready(data().commit)}
            interactive={false}
            showScrollbar={false}
            pageWidth={props.config.pageWidth}
          />
        )}
      </Match>
      <Match when={props.data.kind === "run" && props.data}>
        {(data) => (
          <RunScreen
            id={data().detail.id}
            inline
            detail={data().detail}
            active={false}
            interactive={false}
            showScrollbar={false}
            pageWidth={props.config.pageWidth}
          />
        )}
      </Match>
    </Switch>
  )
}

export async function renderInlineScreen(repository: string, target: LaunchDetail, client: Client, width: number, color: boolean) {
  const operation = createInlineOperation()
  try {
    const [data, config] = await Promise.all([loadInlineScreen(repository, target, client, operation), loadConfig()])
    const inlineConfig: Config = { ...config, pageWidth: "wide" }
    // Bound the tree before OpenTUI/Markdown can allocate renderables for it.
    const serialized = JSON.stringify(data)
    if (Buffer.byteLength(serialized) > INLINE_MAX_BYTES) {
      // Keep the primary description without building a giant terminal tree.
      const resource = data.kind === "issue" || data.kind === "pull" ? data.detail.resource.value : undefined
      const preview = resource ? `${resource.title}\n\n${resource.body}` : data.kind === "commit" ? data.commit.fullMessage : ""
      const bounded = Buffer.from(safeOutput(preview))
        .subarray(0, INLINE_MAX_BYTES)
        .toString("utf8")
        .replace(/\ufffd$/, "")
      return `${safeOutput(repository)}\n\n${bounded}\n\n${INLINE_INCOMPLETE}\nhttps://github.com/${repository}\n`
    }
    const sanitized: InlineScreenData = JSON.parse(serialized, (_key, value) => (typeof value === "string" ? safeOutput(value) : value))
    const output = await renderStaticPage(() => <InlineScreen data={sanitized} config={inlineConfig} />, {
      width,
      config: inlineConfig,
      color,
    })
    const warning = operation.incomplete && !output.includes(INLINE_INCOMPLETE) ? `${INLINE_INCOMPLETE}\n` : ""
    return (
      output +
      warning +
      (operation.incomplete || output.includes(INLINE_INCOMPLETE) ? `https://github.com/${safeOutput(repository)}\n` : "")
    )
  } finally {
    operation.dispose()
  }
}
