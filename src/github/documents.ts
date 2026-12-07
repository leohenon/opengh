import type { Repo, RepositoryDocument } from "../models"
import { GitHubApiError, type GitHubTransport, type RequestOptions } from "./transport"
import { repositoryName, repositoryPath, type RepositoryReference } from "./repository-target"

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function filePath(value: unknown): value is string {
  return (
    nonempty(value) && !/[\\\x00-\x1f\x7f]/.test(value) && value.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  )
}

export function createGitHubDocuments(transport: GitHubTransport) {
  return {
    async documents(repo: Repo, branch: string, options?: RequestOptions): Promise<RepositoryDocument[]> {
      const endpoint = `${repositoryPath(repo)}/readme?ref=${encodeURIComponent(branch)}`
      let response: unknown
      try {
        response = await transport.json<unknown>(endpoint, { ...options, jq: "{path,sha}" })
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 404) return []
        throw error
      }
      const path = object(response)?.path
      if (!filePath(path)) throw new Error("GitHub returned an invalid README path.")
      const sha = object(response)?.sha
      if (typeof sha !== "string" || !/^[a-f\d]{40}$/i.test(sha)) throw new Error("GitHub returned an invalid README blob ID.")
      return [
        {
          blobSha: sha.toLowerCase(),
          id: `${repo.nameWithOwner}:${path}`,
          label: "README",
          repository: repo.nameWithOwner,
          ref: branch,
          path,
        },
      ]
    },
    document: loadDocument,
  }

  function loadDocument(document: RepositoryDocument, options?: RequestOptions): Promise<string>
  function loadDocument(repository: RepositoryReference, document: RepositoryDocument, options?: RequestOptions): Promise<string>
  async function loadDocument(
    repositoryOrDocument: RepositoryReference | RepositoryDocument,
    documentOrOptions?: RepositoryDocument | RequestOptions,
    requestOptions?: RequestOptions,
  ): Promise<string> {
    const legacy = typeof repositoryOrDocument === "object" && "path" in repositoryOrDocument
    const document = (legacy ? repositoryOrDocument : documentOrOptions) as RepositoryDocument
    const options = (legacy ? documentOrOptions : requestOptions) as RequestOptions | undefined
    const repository = legacy ? document.repository : (repositoryOrDocument as RepositoryReference)
    const target = document.repository.toLowerCase() === repositoryName(repository).toLowerCase() ? repository : document.repository
    const base = repositoryPath(target)
    if (!filePath(document.path) || !nonempty(document.ref)) throw new Error("Invalid document source")
    const path = document.path.split("/").map(encodeURIComponent).join("/")
    return transport.text(`${base}/contents/${path}?ref=${encodeURIComponent(document.ref)}`, "application/vnd.github.raw+json", {
      ...options,
      maxBytes: Math.min(options?.maxBytes ?? 1024 * 1024, 1024 * 1024),
      limitMessage: "Document exceeds the 1 MiB viewing limit. Open it on GitHub.",
    })
  }
}
