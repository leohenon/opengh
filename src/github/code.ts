import { ResponseLimitError } from "./request-budget"
import { repositoryPath, type RepositoryReference } from "./repository-target"
import { GitHubApiError, githubTransport, type GitHubTransport, type RequestOptions } from "./transport"

export const CODE_PREVIEW_BYTES = 1024 * 1024
const MAX_DIRECTORY_ENTRIES = 2_000
export type CodeSnapshot = { commit: string; tree: string }
export type CodeEntry = { name: string; sha: string; kind: "directory" | "file" | "symlink" | "submodule"; size?: number }
export type CodeDirectory = { entries: CodeEntry[]; truncated: boolean }
export type CodePreview = { kind: "text"; text: string } | { kind: "unsupported"; reason: string }

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function sha(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f\d]{40}$/i.test(value)) throw new Error("GitHub returned an invalid Git object ID.")
  return value.toLowerCase()
}

function size(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("GitHub returned an invalid file size.")
  return value
}

const modes: Record<string, readonly [string, CodeEntry["kind"]]> = {
  "040000": ["tree", "directory"],
  "100644": ["blob", "file"],
  "100755": ["blob", "file"],
  "120000": ["blob", "symlink"],
  "160000": ["commit", "submodule"],
}

export function createGitHubCode(transport: GitHubTransport) {
  return {
    async snapshot(repo: RepositoryReference, branch: string, options?: RequestOptions): Promise<CodeSnapshot | undefined> {
      try {
        const result = await transport.json<unknown>(
          `${repositoryPath(repo)}/commits?per_page=1&sha=${encodeURIComponent(branch)}`,
          options,
        )
        if (!Array.isArray(result) || result.length > 1) throw new Error("GitHub returned an invalid branch head.")
        if (!result.length) return undefined
        const head = object(result[0])
        return { commit: sha(head?.sha), tree: sha(object(object(head?.commit)?.tree)?.sha) }
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 409) return undefined // An empty Git repository.
        throw error
      }
    },
    async directory(repo: RepositoryReference, tree: string, options?: RequestOptions): Promise<CodeDirectory> {
      const id = sha(tree)
      const result = object(await transport.json<unknown>(`${repositoryPath(repo)}/git/trees/${id}`, options))
      if (sha(result?.sha) !== id || !Array.isArray(result?.tree) || typeof result.truncated !== "boolean")
        throw new Error("GitHub returned an invalid directory.")
      const seen = new Set<string>()
      const entries = result.tree.map((value): CodeEntry => {
        const entry = object(value)
        const name = entry?.path
        const mode = typeof entry?.mode === "string" && Object.hasOwn(modes, entry.mode) ? modes[entry.mode] : undefined
        if (
          !mode ||
          entry?.type !== mode[0] ||
          typeof name !== "string" ||
          !name ||
          name === "." ||
          name === ".." ||
          /[/\x00]/.test(name) ||
          seen.has(name)
        )
          throw new Error("GitHub returned an invalid directory entry.")
        seen.add(name)
        return { name, kind: mode[1], sha: sha(entry.sha), size: size(entry.size) }
      })
      entries.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name))
      return { entries: entries.slice(0, MAX_DIRECTORY_ENTRIES), truncated: result.truncated || entries.length > MAX_DIRECTORY_ENTRIES }
    },
    async preview(repo: RepositoryReference, entry: CodeEntry, options?: RequestOptions): Promise<CodePreview> {
      const unsupported = (reason: string): CodePreview => ({ kind: "unsupported", reason })
      if (entry.kind !== "file") return unsupported(entry.kind === "symlink" ? "Symbolic link" : "Submodule")
      if (entry.size !== undefined && entry.size > CODE_PREVIEW_BYTES) return unsupported("File exceeds the 1 MiB preview limit")
      const id = sha(entry.sha)
      const endpoint = `${repositoryPath(repo)}/git/blobs/${id}`
      let blob: unknown
      try {
        blob = await transport.json<unknown>(endpoint, { ...options, maxBytes: 2 * CODE_PREVIEW_BYTES })
      } catch (error) {
        if (error instanceof ResponseLimitError) return unsupported("File exceeds the 1 MiB preview limit")
        throw error
      }
      const result = object(blob)
      if (sha(result?.sha) !== id) throw new Error("GitHub returned a different file than requested.")
      const length = size(result?.size)
      if (length !== undefined && length > CODE_PREVIEW_BYTES) return unsupported("File exceeds the 1 MiB preview limit")
      const base64 = typeof result?.content === "string" ? result.content.replace(/[\r\n]/g, "") : undefined
      if (result?.encoding !== "base64" || base64 === undefined || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64))
        throw new Error("GitHub returned invalid file content.")
      const bytes = Buffer.from(base64, "base64")
      if (bytes.toString("base64") !== base64 || bytes.length !== length) throw new Error("GitHub returned incomplete file content.")
      if (bytes.includes(0)) return unsupported("Binary file")
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
        // Keep line breaks and tabs, but never pass terminal control sequences through a preview.
        return { kind: "text", text: text.replace(/\r\n?/g, "\n").replace(/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "�") }
      } catch {
        return unsupported("File is not UTF-8 text")
      }
    },
  }
}

export const githubCode = createGitHubCode(githubTransport)
