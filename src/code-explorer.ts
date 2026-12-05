import { createSignal } from "solid-js"
import { createDetailCache } from "./detail-cache"
import type { CodeDirectory, CodeEntry, CodePreview, CodeSnapshot, githubCode } from "./github/code"
import type { Repo } from "./models"
import type { ResourceState } from "./repository-state"

type Folder = { name: string; sha: string; selected?: string }
export type CodeExplorerState = {
  snapshot?: CodeSnapshot
  folders: Folder[]
  directory: ResourceState<CodeDirectory>
  file?: { entry: CodeEntry; resource: ResourceState<CodePreview> }
}

const loading = <T>(): ResourceState<T> => ({ status: "loading", phase: "load" })
const ready = <T>(value: T): ResourceState<T> => ({ status: "ready", value })
const failed = <T>(error: unknown): ResourceState<T> => ({
  status: "error",
  phase: "load",
  message: error instanceof Error ? error.message : String(error),
})

export function codeUrl(repo: Pick<Repo, "url">, state: CodeExplorerState, entry = state.file?.entry) {
  const commit = state.snapshot?.commit
  if (!commit) return undefined
  const path = state.folders.slice(1).map((folder) => folder.name)
  if (entry) path.push(entry.name)
  const type = !entry || entry.kind === "directory" || entry.kind === "submodule" ? "tree" : "blob"
  return `${repo.url.replace(/\/+$/, "")}/${type}/${commit}${path.length ? "/" + path.map(encodeURIComponent).join("/") : ""}`
}

export function createCodeExplorer(client: typeof githubCode) {
  const [state, setState] = createSignal<CodeExplorerState>({ folders: [], directory: loading() })
  const cache = createDetailCache<CodeDirectory | CodePreview>({ maxEntries: 48, maxBytes: 4 * 1024 * 1024, freshMs: Infinity })
  let target: { repo: Repo; branch: string } | undefined
  let request = new AbortController()
  function next() {
    request.abort()
    request = new AbortController()
    return request.signal
  }
  async function read<T extends CodeDirectory | CodePreview>(repo: Repo, key: string, signal: AbortSignal, fetch: () => Promise<T>) {
    const id = `${repo.id}:${key}`
    const cached = cache.get(id)
    if (cached) return cached.value as T
    const value = await fetch()
    if (!signal.aborted) cache.set(id, value)
    return value
  }
  const readDirectory = (repo: Repo, tree: string, signal: AbortSignal) =>
    read(repo, `tree:${tree}`, signal, () => client.directory(repo, tree, { signal }))
  async function load(repo: Repo, branch: string) {
    const signal = next()
    target = { repo, branch }
    setState({ folders: [], directory: loading() })
    try {
      const snapshot = await client.snapshot(repo, branch, { signal })
      if (signal.aborted) return
      if (!snapshot) {
        setState({ folders: [], directory: ready({ entries: [], truncated: false }) })
        return
      }
      await enter(repo, snapshot, [{ name: "", sha: snapshot.tree }], signal)
    } catch (error) {
      if (!signal.aborted) setState({ folders: [], directory: failed(error) })
    }
  }
  async function enter(repo: Repo, snapshot: CodeSnapshot, folders: Folder[], signal: AbortSignal) {
    setState({ snapshot, folders, directory: loading() })
    try {
      const value = await readDirectory(repo, folders.at(-1)!.sha, signal)
      if (!signal.aborted) setState((current) => ({ ...current, directory: ready(value) }))
    } catch (error) {
      if (!signal.aborted) setState((current) => ({ ...current, directory: failed(error) }))
    }
  }
  function select(name: string) {
    setState((current) => {
      const folder = current.folders.at(-1)
      if (!folder || folder.selected === name) return current
      return { ...current, folders: [...current.folders.slice(0, -1), { ...folder, selected: name }] }
    })
  }
  async function open(entry: CodeEntry) {
    const { snapshot, directory } = state()
    if (!target || !snapshot || !directory.value?.entries.includes(entry)) return
    select(entry.name)
    const repo = target.repo
    const folders = state().folders
    const signal = next()
    if (entry.kind === "directory") return enter(repo, snapshot, [...folders, { name: entry.name, sha: entry.sha }], signal)
    setState((current) => ({ ...current, file: { entry, resource: loading() } }))
    try {
      const value = await read(repo, `${entry.kind}:${entry.sha}`, signal, () => client.preview(repo, entry, { signal }))
      if (!signal.aborted) setState((current) => ({ ...current, file: { entry, resource: ready(value) } }))
    } catch (error) {
      if (!signal.aborted) setState((current) => ({ ...current, file: { entry, resource: failed(error) } }))
    }
  }
  function reset() {
    next()
    target = undefined
    setState({ folders: [], directory: loading() })
  }
  return {
    state,
    ensure(repo: Repo, branch: string) {
      if (target?.repo.id !== repo.id || target.branch !== branch) return load(repo, branch)
    },
    discardIfChanged(repo: Repo, branch: string) {
      if (target && (target.repo.id !== repo.id || target.branch !== branch)) reset()
    },
    reset,
    root() {
      const { snapshot, folders, file } = state()
      if (snapshot && target && folders.length > 1) return enter(target.repo, snapshot, folders.slice(0, 1), next())
      if (file) {
        next()
        setState((current) => ({ ...current, file: undefined }))
      }
    },
    open,
    select,
    back() {
      const { file, folders, snapshot } = state()
      if (file) {
        next()
        setState((current) => ({ ...current, file: undefined }))
      } else if (target && snapshot && folders.length > 1) return enter(target.repo, snapshot, folders.slice(0, -1), next())
    },
    refresh() {
      if (!target) return
      const { file, folders, snapshot, directory } = state()
      if (file?.resource.status === "error") return open(file.entry)
      if (directory.status === "error" && snapshot) return enter(target.repo, snapshot, folders, next())
      return load(target.repo, target.branch)
    },
  }
}

export type CodeExplorer = ReturnType<typeof createCodeExplorer>
