import type {
  AssignableUser,
  CommitChecks,
  CommitDetail,
  CommitSummary,
  ForcePushCommit,
  IssueComment,
  CommentEditTarget,
  IssueCloser,
  IssueDetail,
  IssueEditTarget,
  IssueText,
  IssueCommitReference,
  IssueIssueReference,
  IssueReference,
  IssueStateEvent,
  IssueTimeline,
  IssueTimelineEvent,
  IssueSummary,
  PullForcePushEvent,
  PullReviewEvent,
  PullReviewState,
  PullReviewDismissedEvent,
  ReviewTarget,
  ListState,
  NewPull,
  PullComparison,
  PullRepositories,
  PullRepository,
  PullRequestDetail,
  PullRequestTemplate,
  PullMergeMethod,
  PullMergeMessage,
  PullRequestSummary,
  Repo,
  WorkflowRunSummary,
  RunFilter,
  WorkflowRunDetail,
  WorkflowJob,
} from "../models"
import { pullMergeBlocker } from "../pull-merge"
import type { AssigneeChanges } from "../assignee-changes"
import { repositoryName, repositoryPath, repositorySelector, type RepositoryReference, type RepositoryTarget } from "./repository-target"
import { createGitHubDocuments } from "./documents"
import { resolveRunFilter } from "./run-filter"
import { createGitHubIssueTemplates } from "./issue-templates"
import { createIssueComments, issueComment, type IssueCommentResponse, type IssueCommentStorage } from "./issue-comments"
import { createGitHubPullContext } from "./pull-context"
import { createGitHubReactions, parseReactions, parseReactionState, reactionFields } from "./reactions"
import { parseTextReferences } from "./text-references"
import { githubTransport, isDefiniteRejection, type GitHubTransport, type RequestOptions } from "./transport"
import { GitHubApiError } from "./errors"
import { createRequestBudget, isRequestInterrupted as interrupted, MAX_AUTOMATIC_PAGES, RequestBudgetLimitError } from "./request-budget"

function detailLimit() {
  return new RequestBudgetLimitError("Details exceeded the loading limit")
}

function repositoryIssues(repository: Repo) {
  if (!Number.isSafeInteger(repository.id) || repository.id <= 0) throw new Error("Repository ID must be a positive safe integer.")
  return `repositories/${repository.id}/issues`
}

const PAGE_SIZE = 30
const SEARCH_RESULT_LIMIT = 1000
const BRANCH_PAGE_SIZE = 100

type Page<T> = { items: T[]; hasMore: boolean; total?: number }

export type { AssigneeChanges } from "../assignee-changes"

// The update may have partly applied; detail holds GitHub's state after the last successful request.
export class AssigneeUpdateError extends Error {
  constructor(
    message: string,
    readonly detail?: IssueDetail,
  ) {
    super(message)
  }
}

const mentions = (logins: readonly string[]) => logins.map((login) => `@${login}`).join(", ")

type RepositoryResponse = {
  id: number
  node_id: string
  full_name: string
  parent?: { full_name: string } | null
  html_url: string
  description: string | null
  visibility?: string | null
  default_branch: string
  stargazers_count: number
  forks_count: number
  subscribers_count: number
  open_issues_count: number
  has_issues?: boolean
  permissions?: { admin?: boolean }
  language: string | null
  license: { spdx_id: string | null } | null
  updated_at: string
}

type UserResponse = { login: string } | null

type IssueResponse = {
  node_id?: string
  number: number
  state: string
  title: string
  user: UserResponse
  created_at: string
  pull_request?: { merged_at?: string | null } | null
  draft?: boolean
  merged?: boolean
  merged_at?: string | null
}

type IssueDetailResponse = IssueResponse & {
  reactions?: unknown
  id?: number
  html_url: string
  body: string | null
  updated_at: string
  closed_at: string | null
  state_reason: string | null
  locked: boolean
  labels: (string | { name: string })[]
  assignees: { login: string }[]
  milestone: { title: string; due_on: string | null; html_url?: string } | null
  comments: number
}

type IssueTimelineResponse = {
  id?: number
  node_id?: string
  event?: string
  actor?: UserResponse
  created_at?: string
  submitted_at?: string | null
  user?: UserResponse
  state?: string
  body?: string | null
  author_association?: string
  html_url?: string
  dismissed_review?: { review_id?: number | string; state?: string; dismissal_message?: string | null } | null
  requested_reviewer?: UserResponse
  requested_team?: unknown
  review_requester?: UserResponse
  commit_id?: string | null
  commit_url?: string | null
  sha?: string
  message?: string
  author?: unknown
  committer?: unknown
  source?: {
    issue?: {
      number?: number
      title?: string
      html_url?: string
      state?: string
      draft?: boolean
      repository?: { full_name?: string } | null
      pull_request?: { merged_at?: string | null } | null
    } | null
  } | null
} | null

type PullResponse = IssueResponse & {
  merged_at: string | null
  draft?: boolean
}

type PullDetailResponse = PullResponse & {
  locked: boolean
  html_url: string
  body: string | null
  updated_at: string
  closed_at: string | null
  base: { ref: string; sha?: string }
  head: { ref: string; sha?: string; repo: { full_name: string } | null }
  reactions?: unknown
  additions: number
  deletions: number
  changed_files: number
  commits: number
  comments: number
  review_comments: number
  labels: (string | { name: string })[]
  assignees: { login: string }[]
  requested_reviewers: { login: string }[]
  requested_teams: { name: string; html_url?: string }[]
  mergeable: boolean | null
  mergeable_state: string
}

type CommitResponse = {
  sha: string
  node_id?: string
  author: UserResponse
  commit: {
    message: string
    author: { name: string | null; date: string } | null
    committer?: { name?: string | null; date: string } | null
  }
}

type CommitDetailResponse = CommitResponse & {
  committer: UserResponse
  commit: {
    committer?: { name: string | null; date: string } | null
  }
  stats: { additions: number; deletions: number }
  files: {
    filename: string
    previous_filename?: string
    status: string
    additions: number
    deletions: number
  }[]
}

type BranchResponse = { name: string }

type WorkflowRunResponse = {
  id: number
  name?: string | null
  display_title?: string
  status: string | null
  conclusion: string | null
  created_at: string
}

type WorkflowRunDetailResponse = WorkflowRunResponse & {
  html_url: string
  run_number: number
  run_attempt: number
  event: string
  head_branch: string | null
  head_sha: string
  actor: UserResponse
  run_started_at: string | null
  updated_at: string
  path: string
}

type WorkflowJobResponse = {
  id: number
  name: string
  status: string
  conclusion: string | null
  started_at: string | null
  completed_at: string | null
  runner_name: string | null
  steps?: {
    number: number
    name: string
    status: string
    conclusion: string | null
    started_at: string | null
    completed_at: string | null
  }[]
}

type WorkflowRunsResponse = {
  total_count?: number
  workflow_runs?: WorkflowRunResponse[]
}

function workflowRunSummary(item: WorkflowRunResponse): WorkflowRunSummary {
  if (
    !Number.isSafeInteger(item?.id) ||
    item.id <= 0 ||
    (item.name != null && typeof item.name !== "string") ||
    (item.display_title !== undefined && typeof item.display_title !== "string") ||
    (item.status !== null && typeof item.status !== "string") ||
    (item.conclusion !== null && typeof item.conclusion !== "string") ||
    typeof item.created_at !== "string"
  )
    throw new Error("GitHub returned an invalid workflow run.")
  return {
    id: item.id,
    name: item.name ?? "Workflow",
    title: item.display_title ?? item.name ?? `Run #${item.id}`,
    status: item.status ?? "unknown",
    conclusion: item.conclusion ?? "",
    createdAt: item.created_at,
  }
}

function firstLine(value: string | null | undefined, fallback: string) {
  return value?.split("\n")[0]?.trim() || fallback
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function reviewState(value: unknown): PullReviewState | undefined {
  if (typeof value !== "string") return
  const state = value.toLowerCase()
  if (state === "approved" || state === "changes_requested" || state === "commented" || state === "dismissed") return state
}

function reviewTarget(item: NonNullable<IssueTimelineResponse>): ReviewTarget | undefined {
  if (typeof item.requested_reviewer?.login === "string" && item.requested_reviewer.login.trim()) {
    return { kind: "user", login: item.requested_reviewer.login }
  }
  const team = record(item.requested_team)
  if (typeof team?.name !== "string" || !team.name.trim()) return
  const organization = typeof team.organization === "string" ? team.organization : record(team.organization)?.login
  return {
    kind: "team",
    name: team.name,
    ...(typeof team.slug === "string" && team.slug.trim() ? { slug: team.slug } : {}),
    ...(typeof organization === "string" && organization.trim() ? { organization } : {}),
  }
}

function issueCloser(value: unknown): IssueCloser | undefined {
  const closer = record(value)
  if (!closer) return
  const repository = record(closer.repository)?.nameWithOwner
  const title = closer.__typename === "PullRequest" ? closer.title : closer.messageHeadline
  if (
    typeof repository !== "string" ||
    !/^[a-z\d_.-]+\/[a-z\d_.-]+$/i.test(repository) ||
    repository.split("/").some((part) => part === "." || part === "..") ||
    typeof title !== "string" ||
    !title.trim() ||
    typeof closer.url !== "string"
  )
    return
  let result: IssueCloser
  if (closer.__typename === "PullRequest") {
    if (typeof closer.number !== "number" || !Number.isSafeInteger(closer.number) || closer.number <= 0) return
    result = { kind: "pull", number: closer.number, title, url: closer.url, repository }
  } else if (closer.__typename === "Commit") {
    if (typeof closer.oid !== "string" || !/^[a-f\d]{40}$/i.test(closer.oid)) return
    result = { kind: "commit", sha: closer.oid.toLowerCase(), title, url: closer.url, repository }
  } else return
  let url: URL
  try {
    url = new URL(result.url)
  } catch {
    return
  }
  const path = result.kind === "pull" ? `pull/${result.number}` : `commit/${result.sha}`
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.toLowerCase() !== `/${repository}/${path}`.toLowerCase()
  )
    return
  return result
}

function forcePushCommit(value: unknown): ForcePushCommit | undefined {
  const commit = record(value)
  if (typeof commit?.oid !== "string" || !/^[a-f\d]{40}$/i.test(commit.oid) || typeof commit.url !== "string") return
  let url: URL
  try {
    url = new URL(commit.url)
  } catch {
    return
  }
  const match = url.pathname.match(/^\/([a-z\d_.-]+)\/([a-z\d_.-]+)\/commit\/([a-f\d]{40})$/i)
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !match ||
    match[1] === "." ||
    match[1] === ".." ||
    match[2] === "." ||
    match[2] === ".." ||
    match[3]!.toLowerCase() !== commit.oid.toLowerCase()
  )
    return
  return { sha: commit.oid.toLowerCase(), url: commit.url }
}

function issueSummary(item: IssueResponse): IssueSummary {
  return {
    number: item.number,
    state: item.state === "closed" ? "closed" : "open",
    title: item.title,
    author: item.user?.login ?? "ghost",
    createdAt: item.created_at,
  }
}

const WORK_QUALIFIER = /"[^"]*"|\b(repo|owner|org|user|type|state|is|sort)\s*:\s*("[^"]*"|[^\s"()]*)/gi
const LIST_IS_VALUES = new Set(["issue", "pr", "pull-request", "open", "closed"])

function workFindQuery(query: string): string {
  if (/\\"/.test(query) || (query.match(/"/g)?.length ?? 0) % 2 !== 0)
    throw new Error("Find queries require balanced double quotes without escaped quotes.")
  for (const [, key, value = ""] of query.matchAll(WORK_QUALIFIER)) {
    if (!key) continue
    const name = key.toLowerCase()
    if (name === "sort") throw new Error("sort: is not supported in Find; results are sorted newest first.")
    if (name === "is" && !LIST_IS_VALUES.has(value.replaceAll('"', "").trim().toLowerCase())) continue
    throw new Error(
      "Remove repo:, owner:, org:, user:, type:, state:, is:issue/pr, and is:open/closed from the query; repository, type, and state are set by the current list.",
    )
  }
  // OR would escape the repo: scope. GitHub ignores lowercase operators.
  if (/(?:^|[\s()])(?:AND|OR|NOT)(?=[\s()]|$)/.test(query.replace(/"[^"]*"/g, " ")))
    throw new Error("Boolean operators (AND, OR, NOT) are not supported in Find. Quote them to search for the literal text.")
  return query.trim()
}

function workSearchItem(value: unknown, kind: "issue" | "pr", repository: string): IssueResponse {
  const item = record(value)
  const user = record(item?.user)
  const pull = record(item?.pull_request)
  if (
    !item ||
    typeof item.number !== "number" ||
    !Number.isSafeInteger(item.number) ||
    item.number <= 0 ||
    (item.state !== "open" && item.state !== "closed") ||
    typeof item.title !== "string" ||
    !item.title.trim() ||
    typeof item.repository_url !== "string" ||
    (item.user !== null && (typeof user?.login !== "string" || !user.login.trim())) ||
    typeof item.created_at !== "string" ||
    !Number.isFinite(Date.parse(item.created_at)) ||
    (item.draft !== undefined && typeof item.draft !== "boolean") ||
    (item.pull_request != null && !pull) ||
    (kind === "pr" ? !pull : !!pull) ||
    (pull?.merged_at != null && (typeof pull.merged_at !== "string" || !Number.isFinite(Date.parse(pull.merged_at))))
  )
    throw new Error("GitHub returned an invalid work search item.")
  // A row has only a number, so a foreign result would open the wrong item.
  if (!item.repository_url.toLowerCase().endsWith(`/repos/${repository.toLowerCase()}`))
    throw new Error("GitHub search returned results from another repository. Remove repository scope from the query.")
  return value as IssueResponse
}

function issueDetail(item: IssueDetailResponse, allowPullRequest = false): IssueDetail {
  if (!allowPullRequest && "pull_request" in item) throw new Error(`Issue #${item.number} is a pull request.`)
  const reactions = parseReactions(item.reactions)
  return {
    ...issueSummary(item),
    ...(typeof item.node_id === "string" && item.node_id.trim() ? { nodeId: item.node_id } : {}),
    url: item.html_url,
    body: item.body ?? "",
    updatedAt: item.updated_at,
    ...(item.closed_at != null ? { closedAt: item.closed_at } : {}),
    ...(item.state_reason != null ? { stateReason: item.state_reason } : {}),
    locked: item.locked,
    labels: item.labels.map((label) => (typeof label === "string" ? label : label.name)),
    assignees: item.assignees.map((assignee) => assignee.login),
    ...(item.milestone
      ? {
          milestone: {
            title: item.milestone.title,
            ...(item.milestone.html_url ? { url: item.milestone.html_url } : {}),
            ...(item.milestone.due_on != null ? { dueAt: item.milestone.due_on } : {}),
          },
        }
      : {}),
    commentCount: item.comments,
    ...(reactions ? { reactions } : {}),
  }
}

function commitSummary(item: CommitResponse): CommitSummary {
  return {
    sha: item.sha,
    message: firstLine(item.commit.message, "No commit message."),
    author: item.author?.login ?? item.commit.author?.name ?? "ghost",
    date: item.commit.author?.date ?? "",
    ...(typeof item.commit.committer?.date === "string" && Number.isFinite(Date.parse(item.commit.committer.date))
      ? { committedAt: item.commit.committer.date }
      : {}),
  }
}

const unavailableChecks = { state: "unavailable" } as const

function parseCommitChecks(node: unknown, commit: CommitSummary): CommitChecks | null {
  const result = record(node)
  if (result?.__typename !== "Commit" || result.id !== commit.nodeId || result.oid !== commit.sha) return unavailableChecks
  if (result.statusCheckRollup === null) return null
  const rollup = record(result.statusCheckRollup)
  const contexts = record(rollup?.contexts)
  const total = contexts?.totalCount
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) return unavailableChecks
  if (total === 0) return null

  const state = rollup?.state
  const status =
    state === "SUCCESS"
      ? "success"
      : state === "FAILURE" || state === "ERROR"
        ? "failure"
        : state === "PENDING" || state === "EXPECTED"
          ? "pending"
          : undefined
  if (!status) return unavailableChecks

  let counted = 0
  let passed = 0
  for (const [groups, passing] of [
    [contexts?.checkRunCountsByState, ["SUCCESS", "SKIPPED", "NEUTRAL"]],
    [contexts?.statusContextCountsByState, ["SUCCESS"]],
  ] as const) {
    if (groups === null) continue
    if (!Array.isArray(groups)) return unavailableChecks
    for (const group of groups) {
      const entry = record(group)
      const count = entry?.count
      if (typeof entry?.state !== "string" || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
        return unavailableChecks
      counted += count
      if (passing.some((state) => state === entry.state)) passed += count
    }
  }
  if (counted !== total) return unavailableChecks
  return { state: status, passed, total }
}

// Map endpoints into domain models here; transport owns execution/errors, the session owns async state.
export function createGitHubClient(transport: GitHubTransport, commentStorage?: IssueCommentStorage) {
  const { documents, document } = createGitHubDocuments(transport)
  const issueTemplates = createGitHubIssueTemplates(transport)
  const { pullContext, pullMergeability } = createGitHubPullContext(transport)
  const { addReaction, removeReaction, bodyReactions, commentReactions } = createGitHubReactions(transport)
  const metadata = async (repository: string, options?: RequestOptions): Promise<Repo> => {
    const repo = await transport.json<RepositoryResponse>(`repos/${repository}`, options)
    options?.budget?.consumeItems(1)
    if (!Number.isSafeInteger(repo.id) || repo.id <= 0) throw new Error("Repository ID must be a positive safe integer.")
    if (typeof repo.node_id !== "string" || !repo.node_id.trim()) throw new Error("Repository node ID must not be blank.")
    // The Actions policy endpoint requires token access to repository administration settings.
    let actionsEnabled: boolean | undefined
    if (repo.permissions?.admin === true) {
      const policy = await transport
        .json<{ enabled?: unknown }>(`repositories/${repo.id}/actions/permissions`, options)
        .catch(() => undefined)
      options?.signal?.throwIfAborted()
      if (typeof policy?.enabled === "boolean") actionsEnabled = policy.enabled
    }
    return {
      id: repo.id,
      nodeId: repo.node_id,
      nameWithOwner: repo.full_name,
      parentRepository: repo.parent?.full_name,
      url: repo.html_url,
      description: repo.description ?? "No description provided.",
      visibility: repo.visibility?.toUpperCase() ?? "PUBLIC",
      defaultBranch: repo.default_branch,
      ...(typeof repo.has_issues === "boolean" ? { issuesEnabled: repo.has_issues } : {}),
      ...(actionsEnabled === undefined ? {} : { actionsEnabled }),
      stars: repo.stargazers_count,
      forks: repo.forks_count,
      watchers: repo.subscribers_count,
      language: repo.language ?? "Unknown",
      license: repo.license?.spdx_id ?? "None",
      updatedAt: repo.updated_at,
    }
  }

  const branches = async (
    repository: RepositoryReference,
    fallbackBranch: string,
    page = 1,
    options?: RequestOptions,
  ): Promise<Page<string>> => {
    const items = await transport.json<BranchResponse[]>(
      `${repositoryPath(repository)}/branches?per_page=${BRANCH_PAGE_SIZE}&page=${page}`,
      options,
    )
    options?.budget?.consumeItems(items.length)
    return {
      items: items.length || page > 1 ? items.map((branch) => branch.name) : [fallbackBranch],
      hasMore: items.length === BRANCH_PAGE_SIZE,
    }
  }

  const branchHead = async (repository: RepositoryReference, branch: string, options?: RequestOptions): Promise<string | undefined> => {
    let item: { commit?: { sha?: unknown } }
    try {
      item = await transport.json<{ commit?: { sha?: unknown } }>(
        `${repositoryPath(repository)}/branches/${branch.split("/").map(encodeURIComponent).join("/")}`,
        options,
      )
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return undefined
      throw error
    }
    options?.budget?.consumeItems(1)
    const sha = item.commit?.sha
    if (typeof sha !== "string" || !/^[a-f\d]{40}$/i.test(sha)) throw new Error(`GitHub returned an invalid commit for ${branch}`)
    return sha.toLowerCase()
  }

  const refCommit = async (repository: RepositoryReference, ref: string, options?: RequestOptions): Promise<string | undefined> => {
    let items: Array<{ sha?: unknown }>
    try {
      items = await transport.json<Array<{ sha?: unknown }>>(
        `${repositoryPath(repository)}/commits?per_page=1&sha=${encodeURIComponent(ref)}`,
        options,
      )
    } catch (error) {
      if (error instanceof GitHubApiError && (error.status === 404 || error.status === 422)) return undefined
      throw error
    }
    options?.budget?.consumeItems(1)
    const sha = items[0]?.sha
    if (sha === undefined) return undefined
    if (typeof sha !== "string" || !/^[a-f\d]{40}$/i.test(sha)) throw new Error(`GitHub returned an invalid commit for ${ref}`)
    return sha.toLowerCase()
  }

  const tagExists = async (repository: RepositoryReference, tag: string, options?: RequestOptions): Promise<boolean> => {
    try {
      await transport.json<unknown>(
        `${repositoryPath(repository)}/git/ref/tags/${tag.split("/").map(encodeURIComponent).join("/")}`,
        options,
      )
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return false
      throw error
    }
    options?.budget?.consumeItems(1)
    return true
  }

  const commits = async (
    repository: RepositoryReference,
    branch: string,
    page = 1,
    options?: RequestOptions,
  ): Promise<Page<CommitSummary>> => {
    const branchQuery = branch ? `&sha=${encodeURIComponent(branch)}` : ""
    const items = await transport.json<CommitResponse[]>(
      `${repositoryPath(repository)}/commits?per_page=${PAGE_SIZE}&page=${page}${branchQuery}`,
      options,
    )
    options?.budget?.consumeItems(items.length)
    return {
      items: items.map((item) => ({
        ...commitSummary(item),
        ...(typeof item.node_id === "string" && item.node_id.trim() ? { nodeId: item.node_id } : {}),
      })),
      hasMore: items.length === PAGE_SIZE,
    }
  }

  const commitChecks = async (items: readonly CommitSummary[], options?: RequestOptions): Promise<Map<string, CommitChecks | null>> => {
    const results = new Map<string, CommitChecks | null>(items.map((item) => [item.sha, unavailableChecks]))
    if (!transport.graphql) return results

    // Use IDs from the loaded rows so a moving branch cannot shift the check results.
    const commits = items.filter((item): item is CommitSummary & { nodeId: string } => !!item.nodeId)
    for (let start = 0; start < commits.length; start += PAGE_SIZE) {
      const batch = commits.slice(start, start + PAGE_SIZE)
      const variables = Object.fromEntries(batch.map((item, index) => [`id${index}`, item.nodeId]))
      const ids = Object.keys(variables).map((key) => `$${key}`)
      try {
        const response = record(
          await transport.graphql<unknown>(
            `query CommitChecks(${ids.map((id) => `${id}: ID!`).join(", ")}) {
              nodes(ids: [${ids.join(", ")}]) { __typename id ... on Commit { oid statusCheckRollup {
                state contexts(first: 1) { totalCount checkRunCountsByState { state count } statusContextCountsByState { state count } }
              } } }
            }`,
            variables,
            options,
          ),
        )
        const nodes = record(response?.data)?.nodes
        if (
          (response?.errors != null && (!Array.isArray(response.errors) || response.errors.length > 0)) ||
          !Array.isArray(nodes) ||
          nodes.length !== batch.length
        )
          throw new Error("GitHub returned invalid commit checks")
        options?.budget?.consumeItems(nodes.length)
        batch.forEach((item, position) => results.set(item.sha, parseCommitChecks(nodes[position], item)))
      } catch {
        // An unavailable batch does not affect the other commit rows.
        options?.budget?.signal.throwIfAborted()
      }
      options?.signal?.throwIfAborted()
    }
    return results
  }

  const commitCount = async (repository: RepositoryReference, branch: string, options?: RequestOptions): Promise<number> => {
    const selector = repositorySelector(repository)
    if (!branch.trim()) throw new Error("Branch for commit count must not be blank.")
    const failure = `Commit count for ${repositoryName(repository)} branch ${branch} could not be verified.`
    if (!transport.graphql) throw new Error(failure)
    const response = record(
      await transport.graphql<unknown>(
        `query(${selector.declarations}, $ref: String!) { ${selector.select("ref(qualifiedName: $ref) { target { __typename ... on Commit { history { totalCount } } } }")} }`,
        { ...selector.variables, ref: `refs/heads/${branch}` },
        options,
      ),
    )
    if (response?.errors != null && (!Array.isArray(response.errors) || response.errors.length)) {
      const messages = Array.isArray(response.errors)
        ? response.errors
            .map((error) => record(error)?.message)
            .filter((message): message is string => typeof message === "string" && !!message.trim())
        : []
      throw new Error(messages.join(" · ") || failure)
    }
    const target = record(record(record(record(response?.data)?.repository)?.ref)?.target)
    const count = record(target?.history)?.totalCount
    if (target?.__typename !== "Commit" || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
      throw new Error(failure)
    }
    return count
  }

  const textReferences = async (
    repository: RepositoryReference,
    text: string,
    source: { actor: string; createdAt: string; number?: number; sha?: string },
    markdown = false,
    options?: RequestOptions,
  ): Promise<IssueReference[]> => {
    const name = repositoryName(repository)
    const sameRepository = (target: string) => target.toLowerCase() === name.toLowerCase()
    const isSelfCommit = (target: string, sha: string) =>
      sameRepository(target) && source.sha !== undefined && source.sha.toLowerCase().startsWith(sha.toLowerCase())
    // Optional enrichment gets at most 20 requests, even without a shared detail budget.
    const candidates = parseTextReferences(text, name, markdown)
      .filter((ref) =>
        ref.kind === "issue" ? !(sameRepository(ref.repository) && ref.number === source.number) : !isSelfCommit(ref.repository, ref.sha),
      )
      .slice(0, 20)
    const results: (IssueReference | undefined)[] = new Array(candidates.length)
    let next = 0
    const workers = await Promise.allSettled(
      Array.from({ length: Math.min(4, candidates.length) }, async () => {
        while (next < candidates.length) {
          options?.signal?.throwIfAborted()
          options?.budget?.signal.throwIfAborted()
          const index = next++
          const ref = candidates[index]!
          const target = sameRepository(ref.repository) ? repository : ref.repository
          try {
            const shared = { repository: ref.repository, actor: source.actor, createdAt: source.createdAt }
            if (ref.kind === "commit") {
              const item = await transport.json<CommitResponse>(`${repositoryPath(target)}/commits/${ref.sha}`, options)
              options?.budget?.consumeItems(1)
              if (!/^[a-f\d]{40}$/i.test(item.sha) || isSelfCommit(ref.repository, item.sha)) continue
              const sha = item.sha.toLowerCase()
              results[index] = {
                ...shared,
                kind: "commit",
                sha,
                id: `outgoing:${ref.repository}:commit:${sha}`,
                title: firstLine(item.commit.message, "No commit message."),
                url: `https://github.com/${ref.repository}/commit/${sha}`,
              }
            } else {
              const item = await transport.json<IssueResponse>(`${repositoryPath(target)}/issues/${ref.number}`, options)
              options?.budget?.consumeItems(1)
              const kind = item.pull_request != null ? "pull" : "issue"
              const common = {
                ...shared,
                number: item.number,
                title: item.title,
                id: `outgoing:${ref.repository}:${kind}:${item.number}`,
                url: `https://github.com/${ref.repository}/${kind === "pull" ? "pull" : "issues"}/${item.number}`,
                state: item.state === "closed" ? ("closed" as const) : ("open" as const),
              }
              results[index] =
                kind === "pull"
                  ? {
                      ...common,
                      kind,
                      merged: item.merged === true || item.merged_at != null || item.pull_request?.merged_at != null,
                      draft: item.draft === true,
                    }
                  : { ...common, kind }
            }
          } catch (error) {
            if (interrupted(error, options)) throw error
            // Deleted, private, ambiguous, or unavailable targets must not hide the source detail.
          }
        }
        return undefined
      }),
    )
    const failure = workers.find((worker) => worker.status === "rejected")
    if (failure?.status === "rejected") throw failure.reason
    // Short and full SHAs can resolve to the same commit.
    const unique = new Map<string, IssueReference>()
    for (const ref of results) if (ref && !unique.has(ref.id)) unique.set(ref.id, ref)
    return [...unique.values()]
  }

  const commit = async (repository: RepositoryReference, sha: string, page = 1, options?: RequestOptions): Promise<CommitDetail> => {
    const item = await transport.json<CommitDetailResponse>(
      `${repositoryPath(repository)}/commits/${encodeURIComponent(sha)}?per_page=100&page=${page}`,
      options,
    )
    options?.budget?.consumeItems(1 + item.files.length)
    const summary = commitSummary(item)
    const references =
      page === 1
        ? await textReferences(
            repository,
            item.commit.message,
            {
              sha: item.sha,
              actor: summary.author,
              createdAt: summary.date,
            },
            false,
            options,
          )
        : []
    return {
      ...summary,
      ...(references.length ? { references } : {}),
      fullMessage: item.commit.message,
      ...(item.commit.committer
        ? {
            committer: {
              name: item.committer?.login ?? item.commit.committer.name ?? "ghost",
              date: item.commit.committer.date,
            },
          }
        : {}),
      additions: item.stats.additions,
      deletions: item.stats.deletions,
      files: {
        items: item.files.map((file) => ({
          path: file.filename,
          ...(file.previous_filename !== undefined ? { previousPath: file.previous_filename } : {}),
          status: file.status,
          additions: file.additions,
          deletions: file.deletions,
        })),
        page,
        hasMore: item.files.length === 100 && page * 100 < 3000,
      },
      filesTruncated: item.files.length === 100 && page * 100 >= 3000,
    }
  }

  const searchWork = async (
    repository: RepositoryReference,
    kind: "issue" | "pr",
    state: ListState,
    page: number,
    options: RequestOptions | undefined,
    find: string,
  ): Promise<Page<IssueResponse>> => {
    const name = repositoryName(repository)
    repositoryPath(name)
    const query = `repo:${name} is:${kind} state:${state} ${workFindQuery(find)}`
    if (!Number.isSafeInteger(page) || page < 1) throw new Error("Search page must be a positive safe integer.")
    const offset = (page - 1) * PAGE_SIZE
    if (offset >= SEARCH_RESULT_LIMIT) return { items: [], hasMore: false }
    const response = record(
      await transport.json<unknown>(
        `search/issues?q=${encodeURIComponent(query)}&per_page=${PAGE_SIZE}&page=${page}&sort=created&order=desc`,
        options,
      ),
    )
    if (
      typeof response?.total_count !== "number" ||
      !Number.isSafeInteger(response.total_count) ||
      response.total_count < 0 ||
      typeof response.incomplete_results !== "boolean" ||
      !Array.isArray(response.items)
    )
      throw new Error("GitHub returned an invalid work search response.")
    options?.budget?.consumeItems(response.items.length)
    if (response.incomplete_results) throw new Error("GitHub search results are incomplete. Narrow the query and try again.")
    const items = response.items.map((item) => workSearchItem(item, kind, name))
    return {
      // The search index lags writes.
      items: items.slice(0, SEARCH_RESULT_LIMIT - offset).filter((item) => item.state === state),
      hasMore: items.length === PAGE_SIZE && offset + PAGE_SIZE < Math.min(response.total_count, SEARCH_RESULT_LIMIT),
      total: response.total_count,
    }
  }

  const issues = async (
    repository: RepositoryReference,
    state: ListState,
    page = 1,
    options?: RequestOptions,
    query?: string,
  ): Promise<Page<IssueSummary>> => {
    if (query?.trim()) {
      const result = await searchWork(repository, "issue", state, page, options, query)
      return { ...result, items: result.items.map(issueSummary) }
    }
    const items = await transport.json<IssueResponse[]>(
      `${repositoryPath(repository)}/issues?state=${state}&per_page=${PAGE_SIZE}&page=${page}`,
      options,
    )
    options?.budget?.consumeItems(items.length)
    return {
      items: items.filter((item) => !item.pull_request).map(issueSummary),
      hasMore: items.length === PAGE_SIZE,
    }
  }

  const workCounts = async (repository: RepositoryReference, options?: RequestOptions): Promise<{ issues: number; pulls: number }> => {
    const selector = repositorySelector(repository)
    const failure = "Open issue and pull request counts could not be verified."
    if (!transport.graphql) throw new Error(failure)
    const response = record(
      await transport.graphql<unknown>(
        `query(${selector.declarations}) { ${selector.select("issues(states: OPEN) { totalCount } pullRequests(states: OPEN) { totalCount }")} }`,
        selector.variables,
        options,
      ),
    )
    if (response?.errors != null && (!Array.isArray(response.errors) || response.errors.length)) {
      const messages = Array.isArray(response.errors)
        ? response.errors
            .map((error) => record(error)?.message)
            .filter((message): message is string => typeof message === "string" && !!message.trim())
        : []
      throw new Error(messages.join(" · ") || failure)
    }
    const repo = record(record(response?.data)?.repository)
    const issues = record(repo?.issues)?.totalCount
    const pulls = record(repo?.pullRequests)?.totalCount
    if (
      typeof issues !== "number" ||
      !Number.isSafeInteger(issues) ||
      issues < 0 ||
      typeof pulls !== "number" ||
      !Number.isSafeInteger(pulls) ||
      pulls < 0
    )
      throw new Error(failure)
    return { issues, pulls }
  }

  const hasIssues = async (repository: RepositoryReference, state: ListState, options?: RequestOptions): Promise<boolean> => {
    if (!transport.graphql) throw new Error("Issue availability could not be verified.")
    const selector = repositorySelector(repository)
    const response = await transport.graphql<{
      data?: { repository?: { issues?: { totalCount?: number } } | null }
      errors?: { message?: string }[]
    }>(
      `query(${selector.declarations}, $state: IssueState!) { ${selector.select("issues(states: [$state]) { totalCount }")} }`,
      { ...selector.variables, state: state.toUpperCase() },
      options,
    )
    if (response.errors?.length)
      throw new Error(
        response.errors
          .map((error) => error.message)
          .filter(Boolean)
          .join(" · ") || "Issue availability could not be verified.",
      )
    const count = response.data?.repository?.issues?.totalCount
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) throw new Error("Issue availability could not be verified.")
    return count > 0
  }

  const withIssuePermissions = async (
    repository: RepositoryReference,
    number: number,
    detail: IssueDetail,
    options?: RequestOptions,
  ): Promise<IssueDetail> => {
    // Unknown permissions must not expose actions; reading the issue still works.
    if (!transport.graphql || !Number.isSafeInteger(number) || number <= 0) return detail
    const selector = repositorySelector(repository)
    try {
      const response = await transport.graphql<{
        data?: {
          repository?: {
            isArchived: boolean
            viewerPermission: string | null
            issue?: {
              viewerCanUpdate: boolean
              viewerCanClose: boolean
              viewerCanReopen: boolean
              viewerCanAssign: boolean
              reactionGroups?: unknown
              viewerCanReact?: unknown
            } | null
          } | null
        }
        errors?: unknown[]
      }>(
        `query(${selector.declarations}) { ${selector.select(`isArchived viewerPermission issue(number: ${number}) { viewerCanClose viewerCanReopen viewerCanAssign viewerCanUpdate ${reactionFields} }`)} }`,
        selector.variables,
        options,
      )
      const repo = response.data?.repository
      if (repo?.issue) options?.budget?.consumeItems(1)
      if (response.errors?.length || !repo?.issue) return detail
      const writable = repo.isArchived === false
      const maintainer = ["WRITE", "MAINTAIN", "ADMIN"].includes(repo.viewerPermission ?? "")
      detail.permissions = {
        // GitHub exposes no issue-level comment capability. This is an eligibility
        // hint, not authorization; issue-creation permission is not a valid proxy.
        comment: writable && (!detail.locked || maintainer),
        edit: writable && repo.issue.viewerCanUpdate === true,
        close: writable && repo.issue.viewerCanClose === true,
        reopen: writable && repo.issue.viewerCanReopen === true,
        duplicate: writable && maintainer && repo.issue.viewerCanClose === true,
        assignees: writable && repo.issue.viewerCanAssign === true,
      }
      const reactions = parseReactionState(repo.issue)
      if (reactions) detail = { ...detail, ...reactions }
    } catch (error) {
      if (interrupted(error, options)) throw error
      // Keep reading available, but retain login/restart guidance for the UI.
      detail.permissionsError = error instanceof Error ? error.message : "Issue action permissions could not be verified."
    }
    return detail
  }

  const issueKind = async (repository: RepositoryReference, number: number, options?: RequestOptions): Promise<"issue" | "pull"> => {
    const item = await transport.json<IssueResponse>(`${repositoryPath(repository)}/issues/${number}`, options)
    options?.budget?.consumeItems(1)
    return item.pull_request ? "pull" : "issue"
  }

  const issue = async (repository: RepositoryReference, number: number, options?: RequestOptions): Promise<IssueDetail> => {
    const item = await transport.json<IssueDetailResponse>(`${repositoryPath(repository)}/issues/${number}`, options)
    options?.budget?.consumeItems(1)
    const detail = issueDetail(item)
    const references = await textReferences(
      repository,
      detail.body,
      {
        number: detail.number,
        actor: detail.author,
        createdAt: detail.createdAt,
      },
      true,
      options,
    )
    return withIssuePermissions(repository, number, { ...detail, ...(references.length ? { references } : {}) }, options)
  }

  const issueComments = async (
    repository: RepositoryReference,
    number: number,
    page = 1,
    options?: RequestOptions,
  ): Promise<Page<IssueComment>> => {
    const items = await transport.json<IssueCommentResponse[]>(
      `${repositoryPath(repository)}/issues/${number}/comments?per_page=100&page=${page}`,
      options,
    )
    options?.budget?.consumeItems(items.length)
    const reactions = await commentReactions(items, options)
    return {
      items: items.map((item) => ({ ...issueComment(item), ...reactions.get(item.node_id ?? "") })),
      hasMore: items.length === 100,
    }
  }

  const postIssueComment = createIssueComments(transport, commentStorage)
  const createIssueComment: typeof postIssueComment = async (...args) => {
    const comment = await postIssueComment(...args)
    if (!comment.nodeId) return comment
    const states = await commentReactions([{ node_id: comment.nodeId }]).catch(() => undefined)
    return { ...comment, ...states?.get(comment.nodeId) }
  }

  const updateCommentBody = async (repository: RepositoryTarget, target: CommentEditTarget, body: string) => {
    if (!transport.mutate) throw new Error("GitHub transport does not support mutations.")
    if (
      target.repositoryId !== repository.id ||
      !Number.isSafeInteger(target.id) ||
      target.id <= 0 ||
      !Number.isSafeInteger(target.number) ||
      target.number <= 0 ||
      !target.nodeId
    )
      throw new Error("Invalid conversation comment target.")
    if (!body.trim()) throw new Error("The comment must not be blank.")
    const path = `${repositoryPath(repository)}/issues/comments/${target.id}`
    const parse = (response: unknown) => {
      const item = record(response)
      if (
        !item ||
        item.id !== target.id ||
        item.node_id !== target.nodeId ||
        typeof item.issue_url !== "string" ||
        item.issue_url.toLowerCase() !== `https://api.github.com/repos/${repository.nameWithOwner.toLowerCase()}/issues/${target.number}` ||
        typeof item.body !== "string" ||
        typeof item.updated_at !== "string" ||
        !Number.isFinite(Date.parse(item.updated_at))
      )
        throw new Error("GitHub did not return the expected conversation comment.")
      return { body: item.body, updatedAt: item.updated_at }
    }
    const read = async () => parse(await transport.json(path))
    const fresh = await read()
    if (fresh.body === body) return fresh
    if (fresh.body !== target.body) throw new Error("This comment changed on GitHub. Copy your edits and refresh before saving.")
    try {
      const saved = parse(await transport.mutate(path, "PATCH", { body }))
      if (saved.body === body) return saved
    } catch (error) {
      if (isDefiniteRejection(error)) throw error
    }
    const saved = await read().catch(() => undefined)
    if (saved?.body === body) return saved
    throw new Error("Couldn't confirm the edit on GitHub. Your changes are still in the editor.")
  }

  const createIssue = async (repository: Repo, title: string, body: string): Promise<IssueDetail> => {
    if (!transport.mutate) throw new Error("GitHub transport does not support mutations.")
    if (!title.trim()) throw new Error("Issue title is required.")
    let created: IssueDetail
    try {
      created = issueDetail(await transport.mutate<IssueDetailResponse>(repositoryIssues(repository), "POST", { title, body }))
    } catch (error) {
      if (isDefiniteRejection(error)) throw error
      throw new Error("Couldn't confirm the issue was created. Check the issue list before trying again.")
    }
    return withIssuePermissions(repository, created.number, created)
  }

  const updateIssueText = async (repository: Repo, target: IssueEditTarget, draft: IssueText) => {
    if (!transport.mutate) throw new Error("GitHub transport does not support mutations.")
    if (repository.id !== target.repositoryId || !Number.isSafeInteger(target.number) || target.number < 1)
      throw new Error("Invalid edit target.")
    if (!draft.title.trim() || /[\r\n]/.test(draft.title)) throw new Error("Enter a nonblank, single-line title.")
    const path = `${repositoryPath(repository)}/${target.parent === "pull" ? "pulls" : "issues"}/${target.number}`
    const parse = (response: unknown) => {
      const item = record(response)
      if (
        !item ||
        item.number !== target.number ||
        (target.parent === "issue" && item.pull_request != null) ||
        typeof item.title !== "string" ||
        (item.body !== null && typeof item.body !== "string") ||
        typeof item.updated_at !== "string"
      )
        throw new Error("GitHub returned invalid edit details.")
      return { title: item.title, body: item.body ?? "", updatedAt: item.updated_at }
    }
    const read = async () => parse(await transport.json(path))
    const current = await read()
    const changes: Partial<IssueText> = {}
    for (const field of ["title", "body"] as const) {
      if (target[field] === draft[field] || current[field] === draft[field]) continue
      if (current[field] !== target[field])
        throw new Error(`The ${field === "body" ? "description" : "title"} changed on GitHub. Copy your edits and refresh before saving.`)
      changes[field] = draft[field]
    }
    if (!Object.keys(changes).length) return current
    const matches = (saved: IssueText) =>
      (changes.title === undefined || saved.title === changes.title) && (changes.body === undefined || saved.body === changes.body)
    try {
      const saved = parse(await transport.mutate(path, "PATCH", changes))
      if (matches(saved)) return saved
    } catch (error) {
      if (isDefiniteRejection(error)) throw error
    }
    const saved = await read().catch(() => undefined)
    if (saved && matches(saved)) return saved
    throw new Error("Couldn't confirm the edit on GitHub. Your changes are still in the editor.")
  }

  const updateIssueState = async (
    repository: Repo,
    number: number,
    state: ListState,
    reason?: "completed" | "not_planned",
  ): Promise<IssueDetail> => {
    if (!transport.mutate) throw new Error("GitHub transport does not support mutations.")
    const item = await transport.mutate<IssueDetailResponse>(`${repositoryIssues(repository)}/${number}`, "PATCH", {
      state,
      ...(state === "closed" ? { state_reason: reason ?? "completed" } : {}),
    })
    return withIssuePermissions(repository, number, issueDetail(item))
  }

  // GraphQL includes display names; REST returns logins only, so it is the fallback.
  const assignableUsers = async (
    repository: RepositoryReference,
    page = 1,
    options?: RequestOptions,
    after?: string,
  ): Promise<Page<AssignableUser> & { cursor?: string }> => {
    if (!transport.graphql) {
      const users = await transport.json<{ login: string }[]>(`${repositoryPath(repository)}/assignees?per_page=100&page=${page}`, options)
      options?.budget?.consumeItems(users.length)
      return { items: users.map((user) => ({ login: user.login })), hasMore: users.length === 100 }
    }
    const failure = `Assignable users for ${repositoryName(repository)} could not be loaded.`
    const selector = repositorySelector(repository)
    const response = record(
      await transport.graphql<unknown>(
        `query(${selector.declarations}, $after: String) { ${selector.select("assignableUsers(first: 100, after: $after) { nodes { login name } pageInfo { hasNextPage endCursor } }")} }`,
        { ...selector.variables, ...(after ? { after } : {}) },
        options,
      ),
    )
    if (response?.errors != null && (!Array.isArray(response.errors) || response.errors.length)) {
      const messages = Array.isArray(response.errors)
        ? response.errors
            .map((error) => record(error)?.message)
            .filter((message): message is string => typeof message === "string" && !!message.trim())
        : []
      throw new Error(messages.join(" · ") || failure)
    }
    const connection = record(record(record(response?.data)?.repository)?.assignableUsers)
    const pageInfo = record(connection?.pageInfo)
    if (!Array.isArray(connection?.nodes) || typeof pageInfo?.hasNextPage !== "boolean") throw new Error(failure)
    const items = connection.nodes.flatMap((node) => {
      const user = record(node)
      if (typeof user?.login !== "string" || !user.login) return []
      return [typeof user.name === "string" && user.name.trim() ? { login: user.login, name: user.name.trim() } : { login: user.login }]
    })
    const cursor = typeof pageInfo.endCursor === "string" && pageInfo.endCursor ? pageInfo.endCursor : undefined
    options?.budget?.consumeItems(items.length)
    return { items, hasMore: pageInfo.hasNextPage && cursor !== undefined, cursor }
  }

  // Sends only the changes, so assignees someone else changed meanwhile are left alone.
  // `current` is the last known assignee list; without it, removals always go first.
  const updateIssueAssignees = async (
    repository: Repo,
    number: number,
    changes: AssigneeChanges,
    current?: readonly string[],
  ): Promise<IssueDetail> => {
    if (!transport.mutate) throw new Error("GitHub transport does not support mutations.")
    if (!changes.add.length && !changes.remove.length) throw new Error("There are no assignee changes to save.")
    // GitHub manages PR assignees through the issues endpoint too.
    const path = `${repositoryIssues(repository)}/${number}/assignees`
    const result = async (item: IssueDetailResponse) => {
      const detail = issueDetail(item, true)
      if (detail.number !== number) throw new Error("GitHub returned a different issue.")
      return "pull_request" in item ? detail : withIssuePermissions(repository, number, detail)
    }
    const add = { method: "POST" as const, logins: changes.add, done: "Added", verb: "adding" }
    const remove = { method: "DELETE" as const, logins: changes.remove, done: "Removed", verb: "removing" }
    // Add first, so a failed second request never leaves fewer assignees than before. Remove first only
    // when adding would exceed GitHub's 10-assignee limit (or the current assignees are unknown).
    const combined = new Set([...(current ?? []), ...changes.add].map((login) => login.toLowerCase()))
    const steps = current === undefined || combined.size > 10 ? [remove, add] : [add, remove]
    let item: IssueDetailResponse | undefined
    let first: (typeof steps)[number] | undefined
    for (const step of steps) {
      if (!step.logins.length) continue
      try {
        item = await transport.mutate<IssueDetailResponse>(path, step.method, { assignees: step.logins })
      } catch (error) {
        if (!item || !first) throw error
        const reason = error instanceof Error ? error.message : String(error)
        throw new AssigneeUpdateError(
          `${first.done} ${mentions(first.logins)}, but ${step.verb} ${mentions(step.logins)} failed: ${reason}`,
          await result(item).catch(() => undefined),
        )
      }
      first ??= step
    }
    const detail = await result(item!)
    const assigned = new Set(detail.assignees.map((login) => login.toLowerCase()))
    const missing = changes.add.filter((login) => !assigned.has(login.toLowerCase()))
    const remaining = changes.remove.filter((login) => assigned.has(login.toLowerCase()))
    if (missing.length || remaining.length) {
      throw new AssigneeUpdateError(
        [
          missing.length ? `GitHub did not assign ${mentions(missing)}.` : "",
          remaining.length ? `GitHub did not unassign ${mentions(remaining)}.` : "",
          "Check their access to the repository and your permissions on GitHub before retrying.",
        ]
          .filter(Boolean)
          .join(" "),
        detail,
      )
    }
    return detail
  }

  const markIssueDuplicate = async (repository: Repo, number: number, canonicalNumber: number): Promise<IssueDetail> => {
    if (!Number.isSafeInteger(number) || number <= 0 || !Number.isSafeInteger(canonicalNumber) || canonicalNumber <= 0) {
      throw new Error("Issue numbers must be positive safe integers.")
    }
    if (number === canonicalNumber) throw new Error("An issue cannot be a duplicate of itself.")
    if (!transport.mutate) throw new Error("GitHub transport does not support mutations.")
    const source = issueDetail(await transport.json<IssueDetailResponse>(`${repositoryIssues(repository)}/${number}`))
    if (source.state !== "open") throw new Error("Only open issues can be marked as duplicate. Reopen the issue first.")
    const canonical = await transport.json<IssueDetailResponse>(`${repositoryIssues(repository)}/${canonicalNumber}`)
    if ("pull_request" in canonical) throw new Error(`Issue #${canonicalNumber} is a pull request.`)
    if (typeof canonical.id !== "number" || !Number.isSafeInteger(canonical.id) || canonical.id <= 0) {
      throw new Error(`Canonical issue #${canonicalNumber} has no valid global issue ID.`)
    }
    const item = await transport.mutate<IssueDetailResponse>(`${repositoryIssues(repository)}/${number}`, "PATCH", {
      state: "closed",
      state_reason: "duplicate",
      duplicate_issue_id: canonical.id,
    })
    const detail = issueDetail(item)
    if (detail.number !== number || detail.state !== "closed" || detail.stateReason !== "duplicate") {
      throw new Error(`GitHub did not confirm closing issue #${number} as duplicate; the requested update may have been ignored.`)
    }
    return withIssuePermissions(repository, number, detail)
  }

  const issueTimeline = async (repository: RepositoryReference, number: number, options?: RequestOptions): Promise<IssueTimeline> => {
    const ownedBudget = options?.budget ? undefined : createRequestBudget(options?.signal)
    const budget = options?.budget ?? ownedBudget!
    options = { ...options, budget, signal: options?.signal ? AbortSignal.any([budget.signal, options.signal]) : budget.signal }
    try {
      const references = new Map<string, IssueReference>()
      const events = new Map<string, IssueTimelineEvent>()
      const eventNodes = new Map<string, IssueTimelineEvent>()
      const dismissalStates = new Map<string, PullReviewState>()
      let timelineIndex = 0
      let truncated = false
      for (let page = 1; ; page++) {
        options.signal?.throwIfAborted()
        // Very long conversations keep their first pages and say the rest is missing.
        if (page > MAX_AUTOMATIC_PAGES) {
          truncated = true
          break
        }
        const items = await transport.json<IssueTimelineResponse[]>(
          `${repositoryPath(repository)}/issues/${number}/timeline?per_page=100&page=${page}`,
          options,
        )
        budget.consumeItems(items.length)
        for (const item of items) {
          const index = timelineIndex++
          if (!item) continue
          if (item.event === "committed") {
            if (typeof item.sha !== "string" || !/^[a-f\d]{40}$/i.test(item.sha)) continue
            const sha = item.sha.toLowerCase()
            const committer = record(item.committer)
            const createdAt =
              typeof item.created_at === "string" && Number.isFinite(Date.parse(item.created_at)) ? item.created_at : committer?.date
            if (typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))) continue
            const author = record(item.author)
            const authorName =
              [author?.login, author?.name].find((value): value is string => typeof value === "string" && !!value.trim()) ?? "ghost"
            let url = `https://github.com/${repositoryName(repository)}/commit/${sha}`
            if (typeof item.html_url === "string") {
              try {
                const candidate = new URL(item.html_url)
                const match = candidate.pathname.match(/^\/([a-z\d_.-]+)\/([a-z\d_.-]+)\/commit\/([a-f\d]{40})$/i)
                if (
                  candidate.protocol === "https:" &&
                  candidate.hostname === "github.com" &&
                  !candidate.port &&
                  !candidate.username &&
                  !candidate.password &&
                  !candidate.search &&
                  !candidate.hash &&
                  match &&
                  match[1] !== "." &&
                  match[1] !== ".." &&
                  match[2] !== "." &&
                  match[2] !== ".." &&
                  match[3]!.toLowerCase() === sha
                )
                  url = item.html_url
              } catch {
                // Fall back to the canonical commit URL for malformed URLs.
              }
            }
            const id = `commit:${sha}`
            if (events.has(id)) continue
            events.set(id, {
              kind: "commit-added",
              event: "committed",
              id,
              sha,
              message: firstLine(typeof item.message === "string" ? item.message : undefined, "No commit message."),
              author: authorName,
              createdAt,
              url,
              timelineIndex: index,
            })
            continue
          }
          // Reviews use submission time and reviewer, not the issue-event timestamp/actor.
          if (item.event === "reviewed") {
            const state = reviewState(item.state)
            if (
              !state ||
              typeof item.id !== "number" ||
              !Number.isSafeInteger(item.id) ||
              item.id <= 0 ||
              typeof item.submitted_at !== "string" ||
              !Number.isFinite(Date.parse(item.submitted_at))
            )
              continue
            const id = `review:${item.id}`
            const event: PullReviewEvent = {
              kind: "review",
              event: "reviewed",
              id,
              reviewId: item.id,
              actor: item.user?.login ?? "ghost",
              createdAt: item.submitted_at,
              state,
              body: item.body ?? "",
              authorAssociation: item.author_association ?? "NONE",
              url: item.html_url || `https://github.com/${repositoryName(repository)}/pull/${number}#pullrequestreview-${item.id}`,
              ...(typeof item.commit_id === "string" && /^[a-f\d]{40}$/i.test(item.commit_id)
                ? { commitSha: item.commit_id.toLowerCase() }
                : {}),
            }
            events.set(id, event)
            continue
          }
          if (typeof item.created_at !== "string" || !Number.isFinite(Date.parse(item.created_at))) continue
          const actor =
            item.actor?.login ??
            (item.event === "review_requested" || item.event === "review_request_removed" ? item.review_requester?.login : undefined) ??
            "ghost"
          if (item.event === "review_dismissed") {
            const dismissed = item.dismissed_review
            const reviewId =
              typeof dismissed?.review_id === "string" && /^\d+$/.test(dismissed.review_id)
                ? Number(dismissed.review_id)
                : dismissed?.review_id
            const validReviewId = typeof reviewId === "number" && Number.isSafeInteger(reviewId) && reviewId > 0 ? reviewId : undefined
            const id =
              typeof item.id === "number" && Number.isSafeInteger(item.id) && item.id > 0
                ? `review-dismissed:${item.id}`
                : `review-dismissed:${validReviewId ?? "unknown"}:${Date.parse(item.created_at)}:${actor}`
            const event: PullReviewDismissedEvent = {
              kind: "review-dismissed",
              event: "review_dismissed",
              id,
              actor,
              createdAt: item.created_at,
              ...(validReviewId !== undefined ? { reviewId: validReviewId } : {}),
              body: dismissed?.dismissal_message ?? "",
            }
            events.set(id, event)
            const state = reviewState(dismissed?.state)
            if (state) dismissalStates.set(id, state)
            continue
          }
          if (item.event === "convert_to_draft" || item.event === "ready_for_review") {
            const id =
              typeof item.id === "number" && Number.isSafeInteger(item.id) && item.id > 0
                ? `draft:${item.id}`
                : `draft:${item.event}:${Date.parse(item.created_at)}:${actor}`
            events.set(id, { kind: "draft", event: item.event, id, actor, createdAt: item.created_at })
            continue
          }
          if (item.event === "review_requested" || item.event === "review_request_removed") {
            const target = reviewTarget(item)
            if (!target) continue
            const targetKey =
              target.kind === "user"
                ? `user:${target.login.toLowerCase()}`
                : `team:${target.organization?.toLowerCase() ?? ""}/${(target.slug ?? target.name).toLowerCase()}`
            const id =
              typeof item.id === "number" && Number.isSafeInteger(item.id) && item.id > 0
                ? `review-request:${item.id}`
                : `review-request:${item.event}:${targetKey}:${Date.parse(item.created_at)}:${actor}`
            events.set(id, {
              kind: "review-request",
              event: item.event,
              id,
              actor,
              createdAt: item.created_at,
              target,
              reRequested: false,
            })
            continue
          }
          if (item.event === "closed" || item.event === "reopened" || item.event === "merged") {
            const id =
              typeof item.id === "number" && Number.isSafeInteger(item.id) && item.id > 0
                ? `state:${item.id}`
                : `state:${item.event}:${Date.parse(item.created_at)}:${actor}`
            const event: IssueStateEvent = { kind: "state", id, event: item.event, actor, createdAt: item.created_at }
            events.set(id, event)
            if (item.event === "closed" && typeof item.node_id === "string" && item.node_id.trim()) {
              eventNodes.set(item.node_id, event)
            }
            continue
          }
          if (item.event === "head_ref_force_pushed") {
            const nodeId = typeof item.node_id === "string" && item.node_id.trim() ? item.node_id : undefined
            const id =
              typeof item.id === "number" && Number.isSafeInteger(item.id) && item.id > 0
                ? `force-push:${item.id}`
                : `force-push:${nodeId ?? `${Date.parse(item.created_at)}:${actor}`}`
            const event: PullForcePushEvent = {
              kind: "force-push",
              event: item.event,
              id,
              actor,
              createdAt: item.created_at,
            }
            events.set(id, event)
            if (nodeId) eventNodes.set(nodeId, event)
            continue
          }
          if (item.event === "referenced") {
            if (typeof item.commit_id !== "string" || !/^[a-f\d]{40}$/i.test(item.commit_id) || typeof item.commit_url !== "string")
              continue
            let url: URL
            try {
              url = new URL(item.commit_url)
            } catch {
              continue
            }
            const match = url.pathname.match(/^\/repos\/([a-z\d_.-]+)\/([a-z\d_.-]+)\/commits\/([a-f\d]{40})$/i)
            if (
              url.protocol !== "https:" ||
              url.hostname !== "api.github.com" ||
              url.port ||
              url.username ||
              url.password ||
              url.search ||
              url.hash ||
              !match ||
              match[1] === "." ||
              match[1] === ".." ||
              match[2] === "." ||
              match[2] === ".." ||
              match[3]!.toLowerCase() !== item.commit_id.toLowerCase()
            )
              continue
            const sourceRepository = `${match[1]}/${match[2]}`
            const sha = item.commit_id.toLowerCase()
            const id = `referenced:${sourceRepository}:${sha}:${item.created_at}:${actor}`
            references.set(id, {
              kind: "commit",
              id,
              repository: sourceRepository,
              sha,
              title: `Commit ${sha.slice(0, 7)}`,
              url: `https://github.com/${sourceRepository}/commit/${sha}`,
              actor,
              createdAt: item.created_at,
            })
            continue
          }
          const source = item.source?.issue
          const sourceRepository = source?.repository?.full_name
          if (
            item.event !== "cross-referenced" ||
            typeof source?.number !== "number" ||
            !Number.isSafeInteger(source.number) ||
            source.number <= 0 ||
            typeof source.title !== "string" ||
            !source.title ||
            typeof source.html_url !== "string" ||
            !source.html_url ||
            (source.state !== "open" && source.state !== "closed") ||
            typeof sourceRepository !== "string" ||
            !sourceRepository
          )
            continue
          const id = `cross-referenced:${sourceRepository}:${source.number}:${item.created_at}:${actor}`
          const shared: Omit<IssueIssueReference, "kind"> = {
            id,
            repository: sourceRepository,
            number: source.number,
            title: source.title,
            url: source.html_url,
            state: source.state,
            actor,
            createdAt: item.created_at,
          }
          if (source.pull_request != null) {
            if (typeof source.pull_request !== "object" || Array.isArray(source.pull_request)) continue
            references.set(id, {
              ...shared,
              kind: "pull",
              merged: source.pull_request.merged_at != null,
              draft: source.draft === true,
            })
          } else references.set(id, { ...shared, kind: "issue" })
        }
        if (items.length < 100) break
      }
      // Link after all pages so dismissal records can precede their reviewed entry.
      const sortedEvents = [...events.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      const requested = new Set<string>()
      for (const event of sortedEvents) {
        if (event.kind === "review-dismissed" && event.reviewId !== undefined) {
          const review = events.get(`review:${event.reviewId}`)
          if (review?.kind !== "review") continue
          event.reviewer = review.actor
          const dismissedState = dismissalStates.get(event.id)
          const originalState = dismissedState && dismissedState !== "dismissed" ? dismissedState : (review.originalState ?? review.state)
          if (originalState !== "dismissed") review.originalState = originalState
          review.state = "dismissed"
        } else if (event.kind === "review-request" && event.event === "review_requested") {
          const target = event.target
          const key =
            target.kind === "user"
              ? `user:${target.login.toLowerCase()}`
              : `team:${target.organization?.toLowerCase() ?? ""}/${(target.slug ?? target.name).toLowerCase()}`
          event.reRequested = requested.has(key)
          requested.add(key)
        }
      }
      if (transport.graphql && eventNodes.size) {
        const nodeIds = [...eventNodes.keys()]
        for (let offset = 0; offset < nodeIds.length; offset += 100) {
          const batch = nodeIds.slice(offset, offset + 100)
          try {
            const response = record(
              await transport.graphql<unknown>(
                `query { nodes(ids: ${JSON.stringify(batch)}) { ... on ClosedEvent { id closer { __typename ... on PullRequest { number title url repository { nameWithOwner } } ... on Commit { oid messageHeadline url repository { nameWithOwner } } } } ... on HeadRefForcePushedEvent { id beforeCommit { oid url } afterCommit { oid url } } } }`,
                {},
                options,
              ),
            )
            const nodes = record(response?.data)?.nodes
            if ((response?.errors != null && (!Array.isArray(response.errors) || response.errors.length)) || !Array.isArray(nodes)) continue
            budget.consumeItems(nodes.length)
            for (const value of nodes) {
              const node = record(value)
              if (typeof node?.id !== "string" || !batch.includes(node.id)) continue
              const event = eventNodes.get(node.id)
              if (event?.event === "closed") {
                const closer = issueCloser(node.closer)
                if (closer) event.closer = closer
              } else if (event?.event === "head_ref_force_pushed") {
                const beforeCommit = forcePushCommit(node.beforeCommit)
                const afterCommit = forcePushCommit(node.afterCommit)
                if (beforeCommit) event.beforeCommit = beforeCommit
                if (afterCommit) event.afterCommit = afterCommit
              }
            }
          } catch (error) {
            if (interrupted(error, options)) throw error
            // Event details are optional; keep the REST timeline when enrichment fails.
          }
        }
      }
      const commits = [...references.values()].filter((reference): reference is IssueCommitReference => reference.kind === "commit")
      const titles = new Map<string, Promise<string>>()
      const loadTitle = (reference: IssueCommitReference) => {
        const target = reference.repository.toLowerCase() === repositoryName(repository).toLowerCase() ? repository : reference.repository
        const path = `${repositoryPath(target)}/commits/${reference.sha}`
        let pending = titles.get(path)
        if (!pending) {
          pending = transport
            .json<CommitResponse>(path, options)
            .then((commit) => {
              budget.consumeItems(1)
              return commit.sha.toLowerCase() === reference.sha ? firstLine(commit.commit?.message, reference.title) : reference.title
            })
            .catch((error) => {
              if (interrupted(error, options)) throw error
              return reference.title
            })
          titles.set(path, pending)
        }
        return pending
      }
      // Keep event deduplication separate from shared commit metadata, and bound concurrent API requests.
      for (let offset = 0; offset < commits.length; offset += 4) {
        const results = await Promise.allSettled(
          commits.slice(offset, offset + 4).map((reference) =>
            loadTitle(reference).then((title) => {
              reference.title = title
            }),
          ),
        )
        const failure = results.find((result) => result.status === "rejected")
        if (failure?.status === "rejected") throw failure.reason
      }
      const mergedTimes = new Set(
        [...events.values()].filter((event) => event.event === "merged").map((event) => Date.parse(event.createdAt)),
      )
      return {
        references: [...references.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
        events: [...events.values()]
          .filter((event) => event.event !== "closed" || !mergedTimes.has(Date.parse(event.createdAt)))
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
        ...(truncated ? { truncated } : {}),
      }
    } finally {
      ownedBudget?.dispose()
    }
  }

  const issueReferences = async (repository: RepositoryReference, number: number, options?: RequestOptions): Promise<IssueReference[]> =>
    (await issueTimeline(repository, number, options)).references

  const pulls = async (
    repository: RepositoryReference,
    state: ListState,
    page = 1,
    options?: RequestOptions,
    query?: string,
  ): Promise<Page<PullRequestSummary>> => {
    if (query?.trim()) {
      const result = await searchWork(repository, "pr", state, page, options, query)
      return {
        ...result,
        items: result.items.map((item) => ({
          ...issueSummary(item),
          merged: item.pull_request?.merged_at != null,
          draft: item.draft === true,
        })),
      }
    }
    const items = await transport.json<PullResponse[]>(
      `${repositoryPath(repository)}/pulls?state=${state}&per_page=${PAGE_SIZE}&page=${page}`,
      options,
    )
    options?.budget?.consumeItems(items.length)
    return {
      items: items.map((item) => ({ ...issueSummary(item), merged: item.merged_at != null, draft: item.draft === true })),
      hasMore: items.length === PAGE_SIZE,
    }
  }

  const pullPermissionsUnverified = "Pull request action permissions could not be verified."
  const withPullPermissions = async (
    repository: RepositoryReference,
    number: number,
    detail: PullRequestDetail,
    options?: RequestOptions,
  ): Promise<PullRequestDetail> => {
    if (!transport.graphql || !Number.isSafeInteger(number) || number <= 0) return detail
    const selector = repositorySelector(repository)
    try {
      const response = record(
        await transport.graphql<unknown>(
          `query(${selector.declarations}) { ${selector.select(`isArchived viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed pullRequest(number: ${number}) { id viewerDidAuthor viewerCanClose viewerCanReopen viewerCanAssign viewerCanUpdate isMergeQueueEnabled }`)} }`,
          selector.variables,
          options,
        ),
      )
      if (response?.errors != null && (!Array.isArray(response.errors) || response.errors.length)) {
        const reported = Array.isArray(response.errors) ? record(response.errors[0])?.message : undefined
        detail.permissionsError = typeof reported === "string" && reported.trim() ? reported : pullPermissionsUnverified
        return detail
      }
      const repo = record(record(response?.data)?.repository)
      if (repo?.pullRequest) options?.budget?.consumeItems(1)
      const id = record(repo?.pullRequest)?.id
      if (
        typeof id !== "string" ||
        !id.trim() ||
        typeof repo?.isArchived !== "boolean" ||
        (repo.viewerPermission !== null && typeof repo.viewerPermission !== "string") ||
        (detail.nodeId !== undefined && detail.nodeId !== id)
      ) {
        detail.permissionsError = pullPermissionsUnverified
        return detail
      }
      const maintainer = ["WRITE", "MAINTAIN", "ADMIN"].includes(typeof repo.viewerPermission === "string" ? repo.viewerPermission : "")
      const capabilities = record(repo.pullRequest)
      const writable = repo.isArchived === false
      detail.permissions = {
        comment: repo.isArchived === false && (detail.locked === false || maintainer),
        edit: writable && capabilities?.viewerCanUpdate === true,
        close: writable && !detail.merged && capabilities?.viewerCanClose === true,
        reopen: writable && !detail.merged && capabilities?.viewerCanReopen === true,
        assignees: writable && capabilities?.viewerCanAssign === true,
        merge: writable && maintainer,
        markDraft:
          writable &&
          detail.state === "open" &&
          !detail.merged &&
          detail.draft === false &&
          (maintainer || capabilities?.viewerDidAuthor === true),
        markReady:
          writable &&
          detail.state === "open" &&
          !detail.merged &&
          detail.draft === true &&
          (maintainer || capabilities?.viewerDidAuthor === true),
      }
      if (
        typeof capabilities?.isMergeQueueEnabled === "boolean" &&
        [repo.mergeCommitAllowed, repo.squashMergeAllowed, repo.rebaseMergeAllowed].every((value) => typeof value === "boolean")
      ) {
        const methods: PullMergeMethod[] = []
        if (repo.mergeCommitAllowed) methods.push("merge")
        if (repo.squashMergeAllowed) methods.push("squash")
        if (repo.rebaseMergeAllowed) methods.push("rebase")
        detail.merge = { methods, queueRequired: capabilities.isMergeQueueEnabled }
      }
    } catch (error) {
      if (interrupted(error, options)) throw error
      // Permission lookup failures must not prevent read-only browsing.
      detail.permissionsError = error instanceof Error ? error.message : pullPermissionsUnverified
    }
    return detail
  }

  const pull = async (repository: RepositoryReference, number: number, options?: RequestOptions): Promise<PullRequestDetail> => {
    const item = await transport.json<PullDetailResponse>(`${repositoryPath(repository)}/pulls/${number}`, options)
    options?.budget?.consumeItems(1)
    const detail = pullDetail(item)
    const references = await textReferences(
      repository,
      detail.body,
      {
        number: detail.number,
        actor: detail.author,
        createdAt: detail.createdAt,
      },
      true,
      options,
    )
    // Both reads depend on the PR, not on each other. Preserve independent capability/error handling.
    const [authorized, reactions] = await Promise.all([
      withPullPermissions(repository, number, detail, options),
      bodyReactions(repository, number, "pull", options),
    ])
    return { ...authorized, ...reactions, ...(references.length ? { references } : {}) }
  }

  const pullMergeMessage = async (
    repository: RepositoryReference,
    number: number,
    expectedHeadSha: string,
    options?: RequestOptions,
  ): Promise<PullMergeMessage> => {
    const selector = repositorySelector(repository)
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error("Invalid pull request.")
    if (!transport.graphql) throw new Error("Pull request merge messages are unavailable.")
    if (!/^[a-f\d]{40}$/i.test(expectedHeadSha)) throw new Error("Expected head commit is unavailable.")
    const response = record(
      await transport.graphql<unknown>(
        `query(${selector.declarations}) { ${selector.select(`pullRequest(number: ${number}) { id number headRefOid viewerMergeHeadlineText(mergeType: SQUASH) viewerMergeBodyText(mergeType: SQUASH) }`)} }`,
        selector.variables,
        options,
      ),
    )
    if (response?.errors != null && (!Array.isArray(response.errors) || response.errors.length))
      throw new Error("GitHub could not load the squash commit message. Try again.")
    const pull = record(record(record(response?.data)?.repository)?.pullRequest)
    if (
      typeof pull?.id !== "string" ||
      !pull.id.trim() ||
      pull.number !== number ||
      typeof pull.viewerMergeHeadlineText !== "string" ||
      !pull.viewerMergeHeadlineText.trim() ||
      /[\r\n]/.test(pull.viewerMergeHeadlineText) ||
      typeof pull.viewerMergeBodyText !== "string"
    )
      throw new Error("GitHub returned an invalid squash commit message. Try again.")
    if (pull.headRefOid !== expectedHeadSha) throw new Error("Head changed; refresh the pull request before merging.")
    return { headline: pull.viewerMergeHeadlineText, body: pull.viewerMergeBodyText }
  }

  const mergePull = async (
    repository: RepositoryReference,
    number: number,
    method: PullMergeMethod,
    expectedHeadSha: string,
    message?: PullMergeMessage,
  ): Promise<PullRequestDetail> => {
    if (message !== undefined) {
      if (method !== "squash") throw new Error("Custom commit messages are only supported for squash merges.")
      if (typeof message?.headline !== "string" || !message.headline.trim() || /[\r\n]/.test(message.headline))
        throw new Error("Commit headline must be nonblank and single-line.")
      if (typeof message.body !== "string") throw new Error("Commit body must be text.")
    }
    repositorySelector(repository)
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error("Invalid pull request.")
    if (!transport.graphql) throw new Error("Pull request merging is unavailable.")
    if (!/^[a-f\d]{40}$/i.test(expectedHeadSha)) throw new Error("Expected head commit is unavailable.")
    const [fresh, context] = await Promise.all([pull(repository, number), pullContext(repository, number)])
    if (fresh.number !== number || !fresh.nodeId) throw new Error("Pull request identity could not be verified.")
    if (fresh.headSha !== expectedHeadSha) throw new Error("Head changed; refresh the pull request before merging.")
    const blocker = pullMergeBlocker(fresh, context)
    if (blocker) throw new Error(blocker)
    if (!fresh.merge?.methods.includes(method)) throw new Error("The selected merge method is not enabled.")
    // No administrator path or queue mutation. GitHub remains the final authority.
    const response = record(
      await transport.graphql<unknown>(
        `mutation($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!${message !== undefined ? ", $commitHeadline: String!, $commitBody: String!" : ""}) { mergePullRequest(input: {pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method${message !== undefined ? ", commitHeadline: $commitHeadline, commitBody: $commitBody" : ""}}) { pullRequest { id number state merged headRefOid mergedAt closedAt updatedAt } } }`,
        {
          id: fresh.nodeId,
          head: expectedHeadSha,
          method: method.toUpperCase(),
          ...(message !== undefined ? { commitHeadline: message.headline, commitBody: message.body } : {}),
        },
      ),
    )
    const confirmed = record(record(record(response?.data)?.mergePullRequest)?.pullRequest)
    if (
      confirmed?.id === fresh.nodeId &&
      confirmed.number === number &&
      confirmed.state === "MERGED" &&
      confirmed.merged === true &&
      confirmed.headRefOid === expectedHeadSha &&
      typeof confirmed.mergedAt === "string" &&
      Number.isFinite(Date.parse(confirmed.mergedAt))
    ) {
      // Use the confirmed mutation snapshot: a later read failure must not undo success.
      return {
        ...fresh,
        state: "closed",
        merged: true,
        mergedAt: confirmed.mergedAt,
        closedAt: typeof confirmed.closedAt === "string" ? confirmed.closedAt : confirmed.mergedAt,
        updatedAt: typeof confirmed.updatedAt === "string" ? confirmed.updatedAt : confirmed.mergedAt,
        permissions: { ...fresh.permissions!, close: false, reopen: false },
      }
    }
    const errors = Array.isArray(response?.errors)
      ? response.errors.map((error) => record(error)?.message).filter((message): message is string => typeof message === "string")
      : []
    throw new Error(errors.join(" · ") || "GitHub did not confirm the merge. Check the pull request on GitHub before retrying.")
  }

  const updatePullDraft = async (repository: RepositoryReference, number: number, draft: boolean): Promise<PullRequestDetail> => {
    repositorySelector(repository)
    if (!Number.isSafeInteger(number) || number <= 0 || typeof draft !== "boolean") throw new Error("Invalid pull request.")
    if (!transport.graphql) throw new Error("Pull request draft changes are unavailable.")
    const fresh = await pull(repository, number)
    if (fresh.number !== number || !fresh.nodeId) throw new Error("Pull request identity could not be verified.")
    if (fresh.state !== "open" || fresh.merged || fresh.draft !== !draft)
      throw new Error("Pull request stage changed; refresh before trying again.")
    if (fresh.permissions?.[draft ? "markDraft" : "markReady"] !== true)
      throw new Error("You do not have permission to change this pull request's stage.")
    const mutation = draft ? "convertPullRequestToDraft" : "markPullRequestReadyForReview"
    const response = record(
      await transport.graphql<unknown>(
        `mutation($id: ID!) { ${mutation}(input: {pullRequestId: $id}) { pullRequest { id number state isDraft merged headRefOid updatedAt } } }`,
        { id: fresh.nodeId },
      ),
    )
    const confirmed = record(record(record(response?.data)?.[mutation])?.pullRequest)
    if (
      confirmed?.id === fresh.nodeId &&
      confirmed.number === number &&
      confirmed.state === "OPEN" &&
      confirmed.merged === false &&
      confirmed.isDraft === draft &&
      typeof confirmed.headRefOid === "string" &&
      /^[a-f\d]{40}$/i.test(confirmed.headRefOid) &&
      typeof confirmed.updatedAt === "string" &&
      Number.isFinite(Date.parse(confirmed.updatedAt))
    ) {
      // Preserve successful writes even when subsequent reads are unavailable.
      return {
        ...fresh,
        draft,
        headSha: confirmed.headRefOid,
        updatedAt: confirmed.updatedAt,
        permissions: { ...fresh.permissions!, markDraft: !draft, markReady: draft },
      }
    }
    const errors = Array.isArray(response?.errors)
      ? response.errors.map((error) => record(error)?.message).filter((message): message is string => typeof message === "string")
      : []
    throw new Error(errors.join(" · ") || "GitHub did not confirm the draft change. Check the pull request on GitHub before retrying.")
  }

  const updatePullState = async (repository: RepositoryReference, number: number, state: ListState): Promise<PullRequestDetail> => {
    if (!transport.mutate) throw new Error("GitHub transport does not support mutations.")
    const item = await transport.mutate<PullDetailResponse>(`${repositoryPath(repository)}/pulls/${number}`, "PATCH", { state })
    return withPullPermissions(repository, number, pullDetail(item))
  }

  const pullDetail = (item: PullDetailResponse): PullRequestDetail => ({
    ...issueSummary(item),
    ...(typeof item.node_id === "string" && item.node_id.trim() ? { nodeId: item.node_id } : {}),
    merged: item.merged_at != null,
    ...(typeof item.draft === "boolean" ? { draft: item.draft } : {}),
    ...(typeof item.locked === "boolean" ? { locked: item.locked } : {}),
    url: item.html_url,
    body: item.body ?? "",
    updatedAt: item.updated_at,
    ...(item.merged_at != null ? { mergedAt: item.merged_at } : {}),
    ...(item.closed_at != null ? { closedAt: item.closed_at } : {}),
    baseBranch: item.base.ref,
    headBranch: item.head.ref,
    ...(typeof item.head.sha === "string" && /^[a-f\d]{40}$/i.test(item.head.sha) ? { headSha: item.head.sha } : {}),
    ...(typeof item.base.sha === "string" && /^[a-f\d]{40}$/i.test(item.base.sha) ? { baseSha: item.base.sha } : {}),
    reactions: parseReactions(item.reactions),
    ...(item.head.repo ? { headRepository: item.head.repo.full_name } : {}),
    additions: item.additions,
    deletions: item.deletions,
    changedFiles: item.changed_files,
    commitCount: item.commits,
    commentCount: item.comments,
    labels: item.labels.map((label) => (typeof label === "string" ? label : label.name)),
    assignees: item.assignees.map((assignee) => assignee.login),
    reviewers: [...item.requested_reviewers.map((reviewer) => reviewer.login), ...item.requested_teams.map((team) => team.name)],
    reviewerLinks: [
      ...item.requested_reviewers.map((reviewer) => ({ name: reviewer.login, url: `https://github.com/${reviewer.login}` })),
      ...item.requested_teams.filter((team) => team.html_url).map((team) => ({ name: team.name, url: team.html_url! })),
    ],
    mergeable: item.mergeable,
  })

  const createPull = async (repository: RepositoryTarget, pull: NewPull): Promise<PullRequestDetail> => {
    if (!transport.mutate) throw new Error("GitHub transport does not support mutations.")
    if (!pull.base.trim() || !pull.head.trim()) throw new Error("Choose a base and a head branch.")
    if (!pull.title.trim()) throw new Error("Pull request title is required.")
    let created: PullRequestDetail
    try {
      const { base, head, title, body, draft } = pull
      created = pullDetail(
        await transport.mutate<PullDetailResponse>(`${repositoryPath(repository)}/pulls`, "POST", {
          base,
          head,
          title,
          body,
          ...(draft ? { draft: true } : {}),
          ...(head.includes(":") ? { maintainer_can_modify: true } : {}),
        }),
      )
    } catch (error) {
      if (isDefiniteRejection(error)) throw error
      throw new Error("Couldn't confirm the pull request was created. Check the pull request list before trying again.")
    }
    return withPullPermissions(repository, created.number, created)
  }

  const openPull = async (
    repository: RepositoryTarget,
    base: string,
    head: string,
    options?: RequestOptions,
  ): Promise<PullRequestSummary | undefined> => {
    const owner = repository.nameWithOwner.split("/")[0]!
    const query = `state=open&base=${encodeURIComponent(base)}&head=${encodeURIComponent(head.includes(":") ? head : `${owner}:${head}`)}&per_page=1`
    const [item] = await transport.json<PullResponse[]>(`${repositoryPath(repository)}/pulls?${query}`, options)
    return item && { ...issueSummary(item), merged: item.merged_at != null, draft: item.draft === true }
  }

  const comparePull = async (
    repository: RepositoryTarget,
    base: string,
    head: string,
    options?: RequestOptions,
  ): Promise<PullComparison> => {
    const response = await transport.json<{
      status?: unknown
      ahead_by?: unknown
      behind_by?: unknown
      total_commits?: unknown
      files?: unknown
      additions?: unknown
      deletions?: unknown
      message?: unknown
    }>(`${repositoryPath(repository)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`, {
      ...options,
      jq: "{status, ahead_by, behind_by, total_commits, files: (.files // [] | length), additions: ([.files[]?.additions] | add // 0), deletions: ([.files[]?.deletions] | add // 0), message: (if .total_commits == 1 then .commits[0].commit.message else null end)}",
    })
    const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    const { status, ahead_by, behind_by, total_commits, files, additions, deletions, message } = response
    if (
      (status !== "ahead" && status !== "behind" && status !== "identical" && status !== "diverged") ||
      !count(ahead_by) ||
      !count(behind_by) ||
      !count(total_commits) ||
      !count(files) ||
      !count(additions) ||
      !count(deletions)
    )
      throw new Error("GitHub returned an unexpected comparison.")
    return {
      status,
      aheadBy: ahead_by,
      behindBy: behind_by,
      commits: total_commits,
      files,
      additions,
      deletions,
      ...(typeof message === "string" ? { message } : {}),
    }
  }

  const pullTemplates = async (repository: RepositoryTarget, options?: RequestOptions): Promise<PullRequestTemplate[]> => {
    if (!transport.graphql) return []
    const selector = repositorySelector(repository)
    const response = await transport.graphql<{
      data?: { repository?: { pullRequestTemplates?: { filename?: unknown; body?: unknown }[] | null } | null }
      errors?: { message?: string }[]
    }>(`query(${selector.declarations}) { ${selector.select("pullRequestTemplates { filename body }")} }`, selector.variables, options)
    if (response.errors?.length)
      throw new Error(
        response.errors
          .map((error) => error.message)
          .filter(Boolean)
          .join(" · ") || "Pull request templates could not be loaded.",
      )
    const templates = response.data?.repository?.pullRequestTemplates
    if (templates === null) return []
    if (!Array.isArray(templates)) throw new Error("Pull request templates could not be loaded.")
    return templates.flatMap((template) =>
      typeof template?.filename === "string" && template.filename.trim() && typeof template.body === "string"
        ? [{ filename: template.filename, body: template.body }]
        : [],
    )
  }

  const pullRepositories = async (
    repository: RepositoryTarget & { defaultBranch: string },
    options?: RequestOptions,
  ): Promise<PullRepositories> => {
    const browsed: PullRepository = {
      id: repository.id,
      nodeId: repository.nodeId,
      nameWithOwner: repository.nameWithOwner,
      defaultBranch: repository.defaultBranch,
    }
    if (!transport.graphql) return { bases: [browsed], heads: [browsed] }
    const selector = repositorySelector(repository)
    const fields = "databaseId id nameWithOwner isArchived viewerPermission defaultBranchRef { name }"
    const forks = `forks(first: 100, affiliations: [OWNER, ORGANIZATION_MEMBER]) { nodes { ${fields} } }`
    type Node = Record<string, unknown> & { forks?: { nodes?: unknown[] } | null; parent?: Node | null }
    const response = await transport.graphql<{ data?: { repository?: Node | null }; errors?: { message?: string }[] }>(
      `query(${selector.declarations}) { ${selector.select(`${fields} parent { ${fields} ${forks} } ${forks}`)} }`,
      selector.variables,
      options,
    )
    if (response.errors?.length)
      throw new Error(
        response.errors
          .map((error) => error.message)
          .filter(Boolean)
          .join(" · ") || "Repositories for pull requests could not be loaded.",
      )
    const node = response.data?.repository
    if (!node) throw new Error("Repositories for pull requests could not be loaded.")
    const parse = (value: unknown, pushable = false): PullRepository | undefined => {
      const item = record(value)
      const defaultBranch = record(item?.defaultBranchRef)?.name
      if (
        !item ||
        item.isArchived !== false ||
        typeof item.databaseId !== "number" ||
        !Number.isSafeInteger(item.databaseId) ||
        item.databaseId <= 0 ||
        typeof item.id !== "string" ||
        typeof item.nameWithOwner !== "string" ||
        typeof defaultBranch !== "string" ||
        (pushable && !["WRITE", "MAINTAIN", "ADMIN"].includes(String(item.viewerPermission)))
      )
        return
      return { id: item.databaseId, nodeId: item.id, nameWithOwner: item.nameWithOwner, defaultBranch }
    }
    const parent = node.parent ? parse(node.parent) : undefined
    const original = parent ?? browsed
    const owned = ((node.parent ? node.parent.forks : node.forks)?.nodes ?? []).map((fork) => parse(fork, true))
    const unique = (items: (PullRepository | undefined)[]) =>
      items.filter((item, index): item is PullRepository => !!item && items.findIndex((other) => other?.id === item.id) === index)
    return { bases: unique([original, browsed]), heads: unique([browsed, original, ...owned]) }
  }

  const pullCommits = async (repository: RepositoryReference, number: number, options?: RequestOptions): Promise<CommitSummary[]> => {
    const ownedBudget = options?.budget ? undefined : createRequestBudget(options?.signal)
    const budget = options?.budget ?? ownedBudget!
    options = { ...options, budget, signal: options?.signal ? AbortSignal.any([budget.signal, options.signal]) : budget.signal }
    try {
      const commits: CommitSummary[] = []
      const seen = new Set<string>()
      for (let page = 1; ; page++) {
        options.signal?.throwIfAborted()
        if (page > MAX_AUTOMATIC_PAGES) throw detailLimit()
        const items = await transport.json<CommitResponse[]>(
          `${repositoryPath(repository)}/pulls/${number}/commits?per_page=100&page=${page}`,
          options,
        )
        budget.consumeItems(items.length)
        // This endpoint cannot expose commits beyond GitHub's 250-commit cap.
        // Verify the total before presenting a capped response as complete.
        if (page === 3 && items.length >= 50) {
          const detail = await transport.json<{ commits: number }>(`${repositoryPath(repository)}/pulls/${number}`, options)
          budget.consumeItems(1)
          if (!Number.isSafeInteger(detail.commits) || detail.commits < 0 || detail.commits > 250 || items.length > 50) throw detailLimit()
        }
        for (const item of items) {
          if (seen.has(item.sha)) continue
          seen.add(item.sha)
          commits.push(commitSummary(item))
        }
        if (items.length < 100) break
      }
      return commits
    } finally {
      ownedBudget?.dispose()
    }
  }

  const runFilter = (repository: RepositoryReference, query: string, options?: RequestOptions) =>
    resolveRunFilter(transport, repository, query, options)

  const hasWorkflows = async (repository: RepositoryReference, options?: RequestOptions): Promise<boolean> => {
    const response = await transport.json<{ total_count: number; workflows: unknown[] }>(
      `${repositoryPath(repository)}/actions/workflows?per_page=1`,
      options,
    )
    const total = response?.total_count
    if (
      !Array.isArray(response?.workflows) ||
      !Number.isSafeInteger(total) ||
      total < 0 ||
      response.workflows.length !== Math.min(total, 1)
    )
      throw new Error("GitHub returned an invalid workflows response.")
    return total > 0
  }

  const runs = async (
    repository: RepositoryReference,
    page = 1,
    options?: RequestOptions,
    filter?: RunFilter,
  ): Promise<Page<WorkflowRunSummary>> => {
    const limit = filter && Object.keys(filter.params).length ? SEARCH_RESULT_LIMIT : Infinity
    const offset = (page - 1) * PAGE_SIZE
    if (offset >= limit) return { items: [], hasMore: false }
    const query = new URLSearchParams({ per_page: String(PAGE_SIZE), page: String(page), ...filter?.params })
    const workflow = filter?.workflowId
    if (workflow !== undefined && (!Number.isSafeInteger(workflow) || workflow <= 0)) throw new Error("Invalid workflow ID.")
    const path = workflow === undefined ? "actions/runs" : `actions/workflows/${workflow}/runs`
    const response = await transport.json<WorkflowRunsResponse>(`${repositoryPath(repository)}/${path}?${query}`, options)
    // A malformed body is a failed read, not a repository without workflow runs.
    const list = response?.workflow_runs
    const total = response?.total_count
    if (!Array.isArray(list) || typeof total !== "number" || !Number.isSafeInteger(total) || total < 0)
      throw new Error("GitHub returned an invalid workflow runs response.")
    options?.budget?.consumeItems(list.length)
    const items = list.slice(0, limit - offset).map(workflowRunSummary)
    return { items, hasMore: items.length > 0 && page * PAGE_SIZE < Math.min(total, limit) }
  }

  const run = async (repository: RepositoryReference, id: number, options?: RequestOptions): Promise<WorkflowRunDetail> => {
    const item = await transport.json<WorkflowRunDetailResponse>(`${repositoryPath(repository)}/actions/runs/${id}`, options)
    return {
      ...workflowRunSummary(item),
      url: item.html_url,
      number: item.run_number,
      attempt: item.run_attempt,
      event: item.event,
      branch: item.head_branch ?? "",
      sha: item.head_sha,
      actor: item.actor?.login ?? "ghost",
      startedAt: item.run_started_at,
      updatedAt: item.updated_at,
      workflowPath: item.path,
    }
  }

  const runJobs = async (
    repository: RepositoryReference,
    id: number,
    attempt: number,
    page = 1,
    options?: RequestOptions,
  ): Promise<Page<WorkflowJob>> => {
    const response = await transport.json<{ total_count: number; jobs: WorkflowJobResponse[] }>(
      `${repositoryPath(repository)}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=${PAGE_SIZE}&page=${page}`,
      options,
    )
    options?.budget?.consumeItems(response.jobs.reduce((count, job) => count + 1 + (job.steps?.length ?? 0), 0))
    return {
      items: response.jobs.map((job) => ({
        id: job.id,
        name: job.name,
        status: job.status,
        conclusion: job.conclusion ?? "",
        startedAt: job.started_at,
        completedAt: job.completed_at,
        runner: job.runner_name ?? "",
        steps: (job.steps ?? []).map((step) => ({
          number: step.number,
          name: step.name,
          status: step.status,
          conclusion: step.conclusion ?? "",
          startedAt: step.started_at,
          completedAt: step.completed_at,
        })),
      })),
      hasMore: page * PAGE_SIZE < response.total_count,
    }
  }

  return {
    metadata,
    documents,
    document,
    branches,
    branchHead,
    refCommit,
    tagExists,
    commits,
    commitChecks,
    commitCount,
    commit,
    issues,
    workCounts,
    hasIssues,
    issueKind,
    issue,
    issueComments,
    updateCommentBody,
    createIssueComment,
    createIssue,
    createPull,
    openPull,
    comparePull,
    pullTemplates,
    pullRepositories,
    issueTemplates,
    addReaction,
    removeReaction,
    updateIssueText,
    updateIssueState,
    updatePullState,
    updatePullDraft,
    assignableUsers,
    updateIssueAssignees,
    markIssueDuplicate,
    issueReferences,
    issueTimeline,
    pulls,
    pull,
    pullMergeMessage,
    mergePull,
    pullCommits,
    pullContext,
    pullMergeability,
    runFilter,
    hasWorkflows,
    runs,
    run,
    runJobs,
  }
}

const client = createGitHubClient(githubTransport)

export const loadGitHubMetadata = client.metadata
export const loadGitHubDocuments = client.documents
export const loadGitHubDocument = client.document
export const loadGitHubBranches = client.branches
export const loadGitHubBranchHead = client.branchHead
export const loadGitHubRefCommit = client.refCommit
export const loadGitHubTagExists = client.tagExists
export const loadGitHubCommits = client.commits
export const loadGitHubCommitChecks = client.commitChecks
export const loadGitHubCommitCount = client.commitCount
export const loadGitHubCommit = client.commit
export const loadGitHubIssues = client.issues
export const loadGitHubWorkCounts = client.workCounts
export const loadGitHubHasIssues = client.hasIssues
export const loadGitHubIssueKind = client.issueKind
export const loadGitHubIssue = client.issue
export const loadGitHubIssueComments = client.issueComments
export const updateGitHubCommentBody = client.updateCommentBody
export const createGitHubIssueComment = client.createIssueComment
export const createGitHubIssue = client.createIssue
export const createGitHubPull = client.createPull
export const loadGitHubOpenPull = client.openPull
export const compareGitHubPull = client.comparePull
export const loadGitHubPullTemplates = client.pullTemplates
export const loadGitHubPullRepositories = client.pullRepositories
export const loadGitHubIssueTemplates = client.issueTemplates
export const updateGitHubIssueText = client.updateIssueText
export const updateGitHubIssueState = client.updateIssueState
export const updateGitHubPullState = client.updatePullState
export const updateGitHubPullDraft = client.updatePullDraft
export const mergeGitHubPull = client.mergePull
export const loadGitHubPullMergeMessage = client.pullMergeMessage
export const loadGitHubAssignableUsers = client.assignableUsers
export const updateGitHubIssueAssignees = client.updateIssueAssignees
export const markGitHubIssueDuplicate = client.markIssueDuplicate
export const loadGitHubIssueReferences = client.issueReferences
export const loadGitHubIssueTimeline = client.issueTimeline
export const loadGitHubPull = client.pull
export const loadGitHubPullCommits = client.pullCommits
export const loadGitHubPullContext = client.pullContext
export const loadGitHubPullMergeability = client.pullMergeability
export const loadGitHubPulls = client.pulls
export const loadGitHubRunFilter = client.runFilter
export const loadGitHubHasWorkflows = client.hasWorkflows
export const loadGitHubRuns = client.runs

export const loadGitHubRun = client.run
export const loadGitHubRunJobs = client.runJobs
export const addGitHubReaction = client.addReaction
export const removeGitHubReaction = client.removeReaction
