import type { RunFilter } from "../models"
import { repositoryPath, type RepositoryReference } from "./repository-target"
import { MAX_AUTOMATIC_PAGES, RequestBudgetLimitError } from "./request-budget"
import type { GitHubTransport, RequestOptions } from "./transport"

const statuses = new Set([
  "completed",
  "action_required",
  "cancelled",
  "failure",
  "neutral",
  "skipped",
  "stale",
  "success",
  "timed_out",
  "in_progress",
  "queued",
  "requested",
  "waiting",
  "pending",
])

async function workflowId(transport: GitHubTransport, repository: RepositoryReference, name: string, options?: RequestOptions) {
  if (/^[1-9]\d*$/.test(name) && Number.isSafeInteger(Number(name))) return Number(name)
  let match: number | undefined
  for (let page = 1; page <= MAX_AUTOMATIC_PAGES; page++) {
    options?.signal?.throwIfAborted()
    const response = await transport.json<{ total_count: number; workflows: { id: number; name: string; path: string }[] }>(
      `${repositoryPath(repository)}/actions/workflows?per_page=100&page=${page}`,
      options,
    )
    if (!Array.isArray(response?.workflows) || !Number.isSafeInteger(response.total_count) || response.total_count < 0)
      throw new Error("GitHub returned an invalid workflows response.")
    options?.budget?.consumeItems(response.workflows.length)
    for (const workflow of response.workflows) {
      if (!Number.isSafeInteger(workflow?.id) || workflow.id <= 0 || typeof workflow.name !== "string" || typeof workflow.path !== "string")
        throw new Error("GitHub returned an invalid workflow.")
      if (workflow.path.split("/").at(-1)?.toLowerCase() === name) return workflow.id
      if (workflow.name.toLowerCase() !== name) continue
      if (match !== undefined && match !== workflow.id) return
      match = workflow.id
    }
    if (page * 100 >= response.total_count) return match
  }
  throw new RequestBudgetLimitError("Too many workflows to resolve the name")
}

export async function resolveRunFilter(
  transport: GitHubTransport,
  repository: RepositoryReference,
  query: string,
  options?: RequestOptions,
) {
  const filter: RunFilter = { params: {}, terms: [] }
  let workflow: string | undefined
  for (const term of query.match(/(?:[^\s"]|"[^"]*")+/g) ?? []) {
    const qualifier = /^(workflow|status|branch|actor|event|created|head_sha|sha|check_suite_id):(.+)$/i.exec(term)
    if (qualifier) {
      const key = qualifier[1]!.toLowerCase()
      const value = qualifier[2]!.replace(/^"(.*)"$/, "$1")
      if (key === "workflow" && !workflow) {
        workflow = value.toLowerCase()
        continue
      } else if (key === "status") {
        if (statuses.has(value.toLowerCase())) filter.params.status = value.toLowerCase()
      } else if (key !== "workflow") {
        filter.params[key === "sha" ? "head_sha" : key] = value
        continue
      }
    }
    filter.terms.push(term.replaceAll('"', "").toLowerCase())
  }
  if (workflow) {
    filter.workflowId = await workflowId(transport, repository, workflow, options)
    if (!filter.workflowId) filter.terms.unshift(`workflow:${workflow}`)
  }
  return filter
}
