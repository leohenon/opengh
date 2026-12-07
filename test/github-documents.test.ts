import { expect, test } from "bun:test"
import { createGitHubDocuments } from "../src/github/documents"
import { GitHubApiError, type GitHubTransport } from "../src/github/transport"
import type { Repo } from "../src/models"

const repo: Repo = {
  id: 71,
  nodeId: "R_A",
  nameWithOwner: "owner/repo",
  url: "https://github.com/owner/repo/",
  visibility: "PUBLIC",
  defaultBranch: "main",
  description: "",
  stars: 0,
  forks: 0,
  watchers: 0,
  language: "Rust",
  license: "MIT",
  updatedAt: "",
}
const branch = "topic/docs"
const sha = "a".repeat(40)
const query = "?ref=topic%2Fdocs"
const base = "repositories/71"
function transport(responses: Record<string, unknown> = {}) {
  const calls: string[] = []
  const client: GitHubTransport = {
    async json<T>(path: string) {
      calls.push(path)
      if (!(path in responses)) throw new GitHubApiError(path, "Missing", 404)
      const value = responses[path]
      if (value instanceof Error) throw value
      return value as T
    },
    async text(path, accept) {
      calls.push(`${path} ${accept}`)
      return "body"
    },
  }
  return { api: createGitHubDocuments(client), calls }
}

test("fetches only the README by repository ID and encodes nested file paths and branch names", async () => {
  const endpoint = `${base}/readme${query}`
  const { api, calls } = transport({ [endpoint]: { path: "docs/A #?.md", sha } })
  const [document] = await api.documents(repo, branch)
  expect(document).toEqual({
    blobSha: sha,
    id: "owner/repo:docs/A #?.md",
    label: "README",
    repository: "owner/repo",
    ref: branch,
    path: "docs/A #?.md",
  })
  expect(await api.document(repo, document!)).toBe("body")
  expect(calls).toEqual([endpoint, `${base}/contents/docs/A%20%23%3F.md${query} application/vnd.github.raw+json`])
  for (const change of [{ path: "../README.md" }, { repository: "https://example.com/repo" }, { path: "docs\\README.md" }])
    await expect(api.document(repo, { ...document!, ...change })).rejects.toThrow()
  expect(calls).toHaveLength(2)
})

test("a missing README leaves About alone; access and validation failures stay visible", async () => {
  const endpoint = `${base}/readme${query}`
  const missing = transport()
  expect(await missing.api.documents(repo, branch)).toEqual([])
  expect(missing.calls).toEqual([endpoint])
  for (const response of [
    { path: "../outside", sha },
    { path: "README.md", sha: "main" },
    {},
    new GitHubApiError(endpoint, "Forbidden", 403),
  ]) {
    await expect(transport({ [endpoint]: response }).api.documents(repo, branch)).rejects.toThrow()
  }
})
