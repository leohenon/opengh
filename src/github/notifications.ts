import type { Paginated, WorkStatus } from "../models"
import type { DetailTarget } from "../navigation"
import { repositoryPath } from "./repository-target"
import { githubTransport, GitHubRequestNotSentError, type GitHubTransport } from "./transport"

export type InboxSource = "inbox" | "participating" | "done"
export type NotificationFilter = {
  repository?: string
  unread?: boolean
  since?: string
  before?: string
}
export type NotificationThread = {
  id: string
  repository: string
  title: string
  type: string
  reason: string
  unread: boolean
  updatedAt: string
  url: string
  fallback?: true
  detail?: DetailTarget
  status?: WorkStatus
}

export const notificationPageSize = 50
type ThreadResponse = {
  id?: unknown
  repository?: { full_name?: unknown }
  subject?: { title?: unknown; type?: unknown; url?: unknown }
  reason?: unknown
  unread?: unknown
  updated_at?: unknown
}

function destination(repository: string, type: string, subjectUrl: unknown): Pick<NotificationThread, "url" | "detail" | "fallback"> {
  const base = `https://github.com/${repository}`
  const prefix = `https://api.github.com/repos/${repository}/`
  const path =
    typeof subjectUrl === "string" && subjectUrl.toLowerCase().startsWith(prefix.toLowerCase()) ? subjectUrl.slice(prefix.length) : ""
  const match = /^(issues|pulls|discussions|actions\/runs)\/([1-9]\d*)$/.exec(path)
  if (match && Number.isSafeInteger(Number(match[2]))) {
    const number = Number(match[2])
    if (match[1] === "issues" && type === "Issue") return { url: `${base}/issues/${number}`, detail: { kind: "issue", number } }
    if (match[1] === "pulls" && type === "PullRequest") return { url: `${base}/pull/${number}`, detail: { kind: "pull", number } }
    if (match[1] === "actions/runs") return { url: `${base}/${path}`, detail: { kind: "run", id: number } }
    if (match[1] === "discussions") return { url: `${base}/${path}` }
  }
  const sha = /^commits\/([a-f\d]{40})$/i.exec(path)?.[1]
  if (type === "Commit" && sha) return { url: `${base}/commit/${sha}`, detail: { kind: "commit", sha } }
  if (type === "Release") return { url: `${base}/releases`, fallback: true }
  return { url: `https://github.com/notifications?query=repo%3A${encodeURIComponent(repository)}`, fallback: true }
}

function validThreadId(id: unknown): id is string {
  return typeof id === "string" && /^[1-9]\d*$/.test(id)
}

function thread(value: ThreadResponse): NotificationThread {
  const repository = value?.repository?.full_name
  const subject = value?.subject
  if (
    !validThreadId(value?.id) ||
    typeof repository !== "string" ||
    typeof subject?.title !== "string" ||
    !subject.title.trim() ||
    typeof subject.type !== "string" ||
    !subject.type.trim() ||
    typeof value.reason !== "string" ||
    !value.reason.trim() ||
    typeof value.unread !== "boolean" ||
    typeof value.updated_at !== "string" ||
    !Number.isFinite(Date.parse(value.updated_at))
  )
    throw new Error("Invalid GitHub notification.")
  repositoryPath(repository)
  return {
    id: value.id,
    repository,
    title: subject.title.replace(/\s+/g, " ").trim(),
    type: subject.type,
    reason: value.reason,
    unread: value.unread,
    updatedAt: value.updated_at,
    ...destination(repository, subject.type, subject.url),
  }
}

type Subject = { state?: unknown; isDraft?: unknown }

function workStatus(kind: "pull" | "issue", subject?: Subject | null): WorkStatus | undefined {
  const state = subject?.state
  if (kind === "pull" && state === "MERGED") return { kind, state: "closed", merged: true, draft: false }
  if (state !== "OPEN" && state !== "CLOSED") return
  if (kind === "issue") return { kind, state: state === "OPEN" ? "open" : "closed" }
  if (state === "CLOSED") return { kind, state: "closed", merged: false, draft: false }
  if (typeof subject?.isDraft === "boolean") return { kind, state: "open", merged: false, draft: subject.isDraft }
}

async function loadStatuses(transport: GitHubTransport, items: NotificationThread[], signal: AbortSignal) {
  if (!transport.graphql) return
  const targets = items.flatMap((item) => {
    const kind = item.detail?.kind
    return kind === "pull" || kind === "issue" ? [{ item, kind }] : []
  })
  if (!targets.length) return
  const variables: Record<string, string> = {}
  const fields = targets.map(({ item, kind }, index) => {
    variables[`url${index}`] = item.url
    const fragment = kind === "pull" ? "PullRequest { state isDraft }" : "Issue { state }"
    return `t${index}: resource(url: $url${index}) { ... on ${fragment} }`
  })
  const declarations = Object.keys(variables).map((name) => `$${name}: URI!`)
  type Response = { data?: Record<string, Subject | null>; errors?: { path?: unknown[] }[] }
  let response: Response
  try {
    response = await transport.graphql<Response>(
      `query NotificationStatuses(${declarations.join(", ")}) { ${fields.join(" ")} }`,
      variables,
      { signal },
    )
  } catch {
    signal.throwIfAborted()
    return
  }
  signal.throwIfAborted()
  const data = response?.data
  if (!data || (response.errors !== undefined && !Array.isArray(response.errors))) return
  const failed = new Set<string>()
  for (const error of response.errors ?? []) {
    if (!Array.isArray(error?.path) || typeof error.path[0] !== "string") return
    failed.add(error.path[0])
  }
  targets.forEach(({ item, kind }, index) => {
    const alias = `t${index}`
    if (!failed.has(alias)) item.status = workStatus(kind, data[alias])
  })
}

export function createGitHubNotifications(transport: GitHubTransport) {
  return async (
    source: InboxSource,
    page: number,
    signal: AbortSignal,
    options?: NotificationFilter & { includeStatuses?: boolean },
  ): Promise<Paginated<NotificationThread>> => {
    const query = new URLSearchParams({
      all: String(!options?.unread),
      is_done: String(source === "done"),
      per_page: String(notificationPageSize),
      page: String(page),
    })
    if (source === "participating") query.set("participating", "true")
    for (const key of ["since", "before"] as const) {
      const value = options?.[key]
      if (!value) continue
      const date = new Date(value)
      if (!/^\d{4}-\d{2}-\d{2}(T.+)?$/i.test(value) || !Number.isFinite(date.getTime()))
        throw new Error(`Invalid ${key} date. Use YYYY-MM-DD or an ISO timestamp.`)
      query.set(key, date.toISOString().replace(".000Z", "Z"))
    }
    const path = options?.repository ? `${repositoryPath(options.repository)}/notifications` : "notifications"
    const rows = await transport.json<ThreadResponse[]>(`${path}?${query}`, { signal })
    if (!Array.isArray(rows)) throw new Error("Invalid GitHub notifications response.")
    const items = rows.map(thread)
    if (options?.includeStatuses !== false) await loadStatuses(transport, items, signal)
    return { items, page, hasMore: rows.length === notificationPageSize }
  }
}

export const loadGitHubNotifications = createGitHubNotifications(githubTransport)

export async function markGitHubNotificationRead(id: string, transport: GitHubTransport = githubTransport) {
  if (!validThreadId(id)) throw new GitHubRequestNotSentError("Invalid GitHub notification ID.")
  if (!transport.mutateNoContent) throw new GitHubRequestNotSentError("GitHub notification updates are unavailable.")
  await transport.mutateNoContent(`notifications/threads/${id}`, "PATCH", 205)
}
