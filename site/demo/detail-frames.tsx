import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { CodeRenderable, TextAttributes, type Renderable, type ScrollBoxRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { defaultConfig, type Config } from "../../src/config"
import { createGitHubClient } from "../../src/github/client"
import { createGitHubDiff } from "../../src/github/diff"
import { createMentionableUserLoader } from "../../src/github/mentionable-users"
import { parseReactions } from "../../src/github/reactions"
import type { GitHubTransport } from "../../src/github/transport"
import type { PullContext, PullReviewThread } from "../../src/models"
import type { InitialNavigation } from "../../src/navigation"
import { createRepositorySession, type RepositoryLoaders } from "../../src/repository-session"
import { App } from "../../src/ui/app"
import { MouseSurface } from "../../src/ui/components/mouse-surface"
import { SelectionClipboard } from "../../src/ui/components/selection-clipboard"
import { KeybindingsProvider } from "../../src/ui/keybindings"
import { MotionProvider } from "../../src/ui/motion"
import { ThemeProvider } from "../../src/ui/theme"
import github from "./fixtures/github.json"
import manifest from "./fixtures/manifest.json"

const REPOSITORY = "anomalyco/opentui"
if (process.env.OPENGH_DEMO_NOW) {
  const offset = Date.parse(process.env.OPENGH_DEMO_NOW) - Date.now()
  if (!Number.isFinite(offset)) throw new Error("OPENGH_DEMO_NOW must be an ISO time")
  const now = Date.now.bind(Date)
  Date.now = () => now() + offset
}
// The real app shows the details sidebar from 112 columns and centers a
// 118-column layout (122 with page padding); below 88 the column fills the
// width. The demo shows the widest capture that fits its current width.
export const DETAIL_WIDTHS = [122, 112, 88, 76, 64, 56, 48, 40]
type Mode = "dark" | "light"
type Cell = { col: number; width: number; text: string; fg: string; bg: string; flags: number }

const fixtures = github as Record<string, unknown>
const repository = fixtures[`/repos/${REPOSITORY}`] as { id: number; full_name: string }
const idPrefix = `/repositories/${repository.id}`

function fixtureTransport(): GitHubTransport {
  const resolveFixture = (path: string) => {
    const [route, query = ""] = path.split("?")
    let key = `/${route!.replace(/^\/+/, "")}`
    if (key === idPrefix || key.startsWith(`${idPrefix}/`)) key = `/repos/${repository.full_name}${key.slice(idPrefix.length)}`
    if (!(key in fixtures)) throw new Error(`Not in the captured snapshot: ${key}`)
    if (Number(new URLSearchParams(query).get("page") ?? "1") > 1) return []
    return structuredClone(fixtures[key])
  }
  return {
    async json<T>(path: string) {
      return resolveFixture(path) as T
    },
    async text(path: string) {
      const value = resolveFixture(path)
      return typeof value === "string" ? value : JSON.stringify(value)
    },
  }
}

type RestComment = {
  id: number
  node_id: string
  path: string
  line: number | null
  original_line: number | null
  start_line: number | null
  original_start_line: number | null
  side: "LEFT" | "RIGHT" | null
  position: number | null
  in_reply_to_id?: number | null
  pull_request_review_id: number | null
  user: { login: string } | null
  author_association: string
  body: string
  diff_hunk: string
  created_at: string
  updated_at: string
  html_url: string
  reactions?: unknown
}
type RestPull = {
  head: { sha: string }
  draft: boolean
  mergeable: boolean | null
  mergeable_state: string
  milestone: { title: string; html_url: string; due_on: string | null } | null
}

// The app reads review threads and merge readiness through GraphQL, which the
// public REST snapshot does not include. Build the same PullContext from the
// captured REST review comments and pull request. REST cannot tell whether a
// thread is resolved (shown unresolved), or list projects and closing issues.
function restPullContext(number: number): PullContext {
  const base = `/repos/${REPOSITORY}/pulls/${number}`
  const pull = fixtures[base] as RestPull
  const comments = (fixtures[`${base}/comments`] ?? []) as RestComment[]
  const nodeIds = new Map(comments.map((comment) => [comment.id, comment.node_id]))
  const threads: PullReviewThread[] = comments
    .filter((comment) => comment.in_reply_to_id == null)
    .map((root) => {
      const items = comments
        .filter((comment) => comment.id === root.id || comment.in_reply_to_id === root.id)
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      return {
        kind: "review-thread",
        id: `rest-thread:${root.id}`,
        path: root.path,
        line: root.line ?? undefined,
        originalLine: root.original_line ?? undefined,
        startLine: root.start_line ?? undefined,
        originalStartLine: root.original_start_line ?? undefined,
        diffSide: root.side ?? undefined,
        isResolved: false,
        isOutdated: root.position == null,
        createdAt: items[0]?.created_at,
        comments: items.map((comment) => ({
          id: comment.node_id,
          author: comment.user?.login ?? "ghost",
          authorAssociation: comment.author_association,
          body: comment.body,
          diffHunk: comment.diff_hunk,
          createdAt: comment.created_at,
          updatedAt: comment.updated_at,
          url: comment.html_url,
          reviewId: comment.pull_request_review_id ?? undefined,
          replyToId: comment.in_reply_to_id == null ? undefined : nodeIds.get(comment.in_reply_to_id),
          reactions: parseReactions(comment.reactions),
        })),
      }
    })
  return {
    threads,
    milestone: pull.milestone
      ? { title: pull.milestone.title, url: pull.milestone.html_url, dueAt: pull.milestone.due_on ?? undefined }
      : undefined,
    projects: [],
    closingIssues: [],
    readiness: {
      headSha: pull.head.sha,
      isDraft: pull.draft,
      mergeable: pull.mergeable === true ? "MERGEABLE" : pull.mergeable === false ? "CONFLICTING" : "UNKNOWN",
      mergeStateStatus: pull.mergeable_state.toUpperCase(),
      reviewDecision: null,
      checks: [],
      checksComplete: false,
    },
    warnings: [],
  }
}

function fixtureLoaders(): RepositoryLoaders {
  const transport = fixtureTransport()
  const client = createGitHubClient(transport)
  return {
    addReaction: client.addReaction,
    diff: createGitHubDiff(transport),
    metadata: client.metadata,
    workCounts: client.workCounts,
    documents: client.documents,
    document: client.document,
    branches: client.branches,
    commits: client.commits,
    commitCount: client.commitCount,
    commit: client.commit,
    issue: client.issue,
    issueComments: client.issueComments,
    issueReferences: client.issueReferences,
    createIssueComment: client.createIssueComment,
    updateIssueState: client.updateIssueState,
    updatePullState: client.updatePullState,
    updatePullDraft: client.updatePullDraft,
    mergePull: client.mergePull,
    pullMergeMessage: client.pullMergeMessage,
    updateIssueAssignees: client.updateIssueAssignees,
    assignableUsers: client.assignableUsers,
    mentionableUsers: createMentionableUserLoader(transport),
    markIssueDuplicate: client.markIssueDuplicate,
    issueTimeline: client.issueTimeline,
    issues: client.issues,
    hasIssues: client.hasIssues,
    pull: client.pull,
    pullCommits: client.pullCommits,
    pullContext: async (_repository, number) => restPullContext(number),
    pulls: client.pulls,
    runs: client.runs,
    run: client.run,
    runJobs: client.runJobs,
  }
}

const flagBits: Array<[number, number]> = [
  [TextAttributes.BOLD, 1],
  [TextAttributes.ITALIC, 2],
  [TextAttributes.UNDERLINE, 4],
  [TextAttributes.DIM, 8],
  [TextAttributes.STRIKETHROUGH, 16],
]

function codeBlocks(node: Renderable): CodeRenderable[] {
  return [...(node instanceof CodeRenderable ? [node] : []), ...node.getChildren().flatMap(codeBlocks)]
}

async function settle(view: Awaited<ReturnType<typeof testRender>>) {
  await view.renderOnce()
  // Highlighting can trigger Markdown decoration that creates new code blocks.
  for (let pass = 0; pass < 10; pass++) {
    await Promise.all(codeBlocks(view.renderer.root).map((block) => block.highlightingDone))
    await view.flush()
    if (codeBlocks(view.renderer.root).every((block) => !block.isHighlighting)) return
  }
  throw new Error("Demo detail page did not finish highlighting")
}

async function capture(navigation: InitialNavigation, width: number, mode: Mode) {
  const session = createRepositorySession(fixtureLoaders())
  await session.load(REPOSITORY, "full")
  const ready = () => {
    const state = session.state()
    if (state.status !== "ready") throw new Error("The snapshot repository did not load")
    return state
  }
  ready()
  const config: Config = { ...defaultConfig, theme: "github", colorMode: mode }
  let height = 240
  const view = await testRender(
    () => (
      <KeybindingsProvider overrides={config.keybindings}>
        <ThemeProvider name={config.theme} mode={config.colorMode}>
          <MotionProvider reduced={config.reducedMotion}>
            <MouseSurface>
              <SelectionClipboard onCopy={async () => true} />
              <App
                data={() => ready().data}
                operations={() => ready().operations}
                initialNavigation={navigation}
                focus={false}
                config={config}
                onOpenDocument={(source) => session.openDocument(source)}
                diffs={session.diffs?.()}
                onLoadDiff={session.loadDiff}
                commitDetail={session.commitDetail()}
                onLoadCommit={session.loadCommit}
                getReactionAction={session.reactionAction}
                issueDetail={session.issueDetail()}
                onLoadIssue={session.loadIssue}
                onLoadMoreIssueComments={session.loadMoreIssueComments}
                onRetryIssueReferences={session.retryIssueReferences}
                onCloseIssue={session.clearIssue}
                getCommentDraft={session.commentDraft}
                getIssueAction={session.issueAction}
                pullDetail={session.pullDetail()}
                onLoadPull={session.loadPull}
                onLoadMorePullComments={session.loadMorePullComments}
                onRetryPullReferences={session.retryPullReferences}
                onRetryPullCommits={session.retryPullCommits}
                onRetryPullContext={session.retryPullContext}
                onClosePull={session.clearPull}
                onOpenInBrowser={async () => {}}
                onCopyToClipboard={async () => true}
              />
            </MouseSurface>
          </MotionProvider>
        </ThemeProvider>
      </KeybindingsProvider>
    ),
    { width, height },
  )
  try {
    await settle(view)
    const id = navigation.detail?.kind === "pull" ? "pull-detail-scroll" : "issue-detail-scroll"
    const scroll = () => {
      const value = view.renderer.root.findDescendantById(id) as ScrollBoxRenderable | undefined
      if (!value) throw new Error(`The real ${navigation.detail?.kind} page did not render`)
      return value
    }
    if (scroll().content.height > scroll().viewport.height) {
      height += scroll().content.height - scroll().viewport.height
      view.resize(width, height)
      await settle(view)
    }
    const top = scroll().y
    const rows = Math.min(scroll().content.height, height - top)
    const frame = view.captureSpans()
    const hex = (color: { toInts(): [number, number, number, number] }) => {
      const [r, g, b, a] = color.toInts()
      return a === 0 ? "transparent" : `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`
    }
    return frame.lines.slice(top, top + rows).map((line) => {
      let col = 0
      return line.spans.map((span): Cell => {
        const cell = {
          col,
          width: span.width,
          text: span.text,
          fg: hex(span.fg),
          bg: hex(span.bg),
          flags: flagBits.reduce((sum, [bit, flag]) => (span.attributes & bit ? sum + flag : sum), 0),
        }
        col += span.width
        return cell
      })
    })
  } finally {
    view.renderer.destroy()
  }
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

function splitAt(cell: Cell, at: number): [Cell, Cell] | undefined {
  let width = 0
  let index = 0
  for (const { segment } of segmenter.segment(cell.text)) {
    if (width === at - cell.col) break
    width += Bun.stringWidth(segment)
    index += segment.length
  }
  if (width !== at - cell.col) return undefined
  return [
    { ...cell, width: at - cell.col, text: cell.text.slice(0, index) },
    { ...cell, col: at, width: cell.width - (at - cell.col), text: cell.text.slice(index) },
  ]
}

const palette = new Map<string, number>()
const color = (dark: string, light: string) => {
  const key = `${dark} ${light}`
  if (!palette.has(key)) palette.set(key, palette.size)
  return palette.get(key)!
}

// Dark and light captures have the same text but are segmented by color, and
// several theme roles share one color in only one of the modes. Cut each dark
// run wherever the light colors change, then keep both colors per run.
function combine(dark: Cell[][], light: Cell[][]) {
  if (dark.length !== light.length) throw new Error("Dark and light captures differ in height")
  const spans: Array<[number, number, number, string, number, number, number]> = []
  dark.forEach((runs, row) => {
    const lightRuns = light[row]!
    const lightAt = (col: number) => lightRuns.find((run) => col >= run.col && col < run.col + run.width)!
    for (const run of runs) {
      const pieces: Cell[] = []
      let rest: Cell = run
      for (const other of lightRuns) {
        if (other.col <= rest.col || other.col >= rest.col + rest.width) continue
        const before = lightAt(other.col - 1)
        if (before.fg === other.fg && before.bg === other.bg && before.flags === other.flags) continue
        const parts = splitAt(rest, other.col)
        if (!parts) continue
        pieces.push(parts[0])
        rest = parts[1]
      }
      pieces.push(rest)
      for (const piece of pieces) {
        const twin = lightAt(piece.col)
        const blank = piece.text.trim() === ""
        const background = color(piece.bg, twin.bg)
        if (blank && background === canvas) continue
        spans.push([row, piece.col, piece.width, piece.text, blank ? -1 : color(piece.fg, twin.fg), background, piece.flags])
      }
    }
  })
  const last = spans.reduce((max, span) => Math.max(max, span[0]), 0)
  return { rows: Math.min(dark.length, last + 2), spans }
}

const canvas = color("#0d1117", "#ffffff")
const targets: Array<{ key: string; navigation: InitialNavigation }> = [
  ...manifest.pinned.issues.map((number) => ({
    key: `issues/${number}`,
    navigation: { page: "issues", detail: { kind: "issue", number } } as InitialNavigation,
  })),
  ...manifest.pinned.pulls.map(({ number }) => ({
    key: `pulls/${number}`,
    navigation: { page: "pulls", detail: { kind: "pull", number } } as InitialNavigation,
  })),
]
const output = process.argv[2]
if (!output) throw new Error("Usage: bun site/demo/detail-frames.tsx <output.json>")
const started = performance.now()
const pages: Record<string, Array<{ width: number; rows: number; spans: unknown[] }>> = {}
for (const target of targets) {
  pages[target.key] = []
  for (const width of DETAIL_WIDTHS) {
    const dark = await capture(target.navigation, width, "dark")
    const light = await capture(target.navigation, width, "light")
    pages[target.key]!.push({ width, ...combine(dark, light) })
  }
}
writeFileSync(
  resolve(output),
  JSON.stringify({
    renderedAt: new Date(Date.now()).toISOString(),
    canvas,
    palette: [...palette.keys()].map((key) => key.split(" ")),
    pages,
  }),
)
console.log(
  `Rendered ${targets.length} detail pages at ${DETAIL_WIDTHS.length} widths in ${((performance.now() - started) / 1000).toFixed(1)}s`,
)
process.exit(0)
