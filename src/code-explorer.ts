import { createSignal } from "solid-js"
import { createDetailCache } from "./detail-cache"
import type { CodeDirectory, CodeEntry, CodePreview, CodeSnapshot, githubCode } from "./github/code"
import type { RequestOptions } from "./github/transport"
import type { Repo } from "./models"
import type { ResourceState } from "./repository-state"

export type TreeEntry = CodeEntry & { path: string; depth: number }
type TreeDirectory = { entries: TreeEntry[]; truncated: boolean }
export type CodeExplorerState = {
  snapshot?: CodeSnapshot
  selected?: string
  expanded: ReadonlyMap<string, ResourceState<TreeDirectory>>
  directory: ResourceState<TreeDirectory>
  file?: { entry: TreeEntry; resource: ResourceState<CodePreview> }
}

export function visibleTree(entries: TreeEntry[], expanded: CodeExplorerState["expanded"]): TreeEntry[] {
  const rows: TreeEntry[] = []
  const pending = entries.slice().reverse()
  while (pending.length) {
    const row = pending.pop()!
    rows.push(row)
    const children = expanded.get(row.path)?.value?.entries
    if (children) for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]!)
  }
  return rows
}

const loading = <T>(): ResourceState<T> => ({ status: "loading", phase: "load" })
const ready = <T>(value: T): ResourceState<T> => ({ status: "ready", value })
const failed = <T>(error: unknown): ResourceState<T> => ({
  status: "error",
  phase: "load",
  message: error instanceof Error ? error.message : String(error),
})
const initial = (): CodeExplorerState => ({ expanded: new Map(), directory: loading() })
const parentPath = (path: string) => path.split("/").slice(0, -1).join("/")

export function codeUrl(repo: Pick<Repo, "url">, state: CodeExplorerState, entry = state.file?.entry) {
  const commit = state.snapshot?.commit
  if (!commit) return undefined
  const type = !entry || entry.kind === "directory" || entry.kind === "submodule" ? "tree" : "blob"
  return `${repo.url.replace(/\/+$/, "")}/${type}/${commit}${entry ? "/" + entry.path.split("/").map(encodeURIComponent).join("/") : ""}`
}

export function createCodeExplorer(client: typeof githubCode) {
  const [state, setState] = createSignal(initial())
  const cache = createDetailCache<CodeDirectory | CodePreview>({ maxEntries: 48, maxBytes: 4 * 1024 * 1024, freshMs: Infinity })
  let target: { repo: Repo; branch: string } | undefined
  let session = new AbortController()
  let preview = new AbortController()
  const pending = new Map<string, Promise<CodeDirectory>>()
  function reset() {
    session.abort()
    preview.abort()
    session = new AbortController()
    pending.clear()
    target = undefined
    setState(initial())
  }
  async function read<T extends CodeDirectory | CodePreview>(repo: Repo, key: string, signal: AbortSignal, fetch: () => Promise<T>) {
    const id = `${repo.id}:${key}`
    const cached = cache.get(id)
    if (cached) return cached.value as T
    const value = await fetch()
    signal.throwIfAborted()
    cache.set(id, value)
    return value
  }
  async function directory(repo: Repo, tree: string, signal: AbortSignal, parent?: TreeEntry): Promise<TreeDirectory> {
    let result = pending.get(tree)
    if (!result) {
      result = read(repo, `tree:${tree}`, signal, () => client.directory(repo, tree, { signal }))
      pending.set(tree, result)
    }
    try {
      const { entries, truncated } = await result
      return {
        truncated,
        entries: entries.map((entry) => ({
          ...entry,
          path: parent ? `${parent.path}/${entry.name}` : entry.name,
          depth: parent ? parent.depth + 1 : 0,
        })),
      }
    } finally {
      if (pending.get(tree) === result) pending.delete(tree)
    }
  }
  async function load(repo: Repo, branch: string) {
    reset()
    const { signal } = session
    target = { repo, branch }
    try {
      const snapshot = await client.snapshot(repo, branch, { signal })
      if (signal.aborted) return
      const value = snapshot ? await directory(repo, snapshot.tree, signal) : { entries: [], truncated: false }
      if (!signal.aborted) setState({ ...initial(), snapshot, directory: ready(value) })
    } catch (error) {
      if (!signal.aborted) setState({ ...initial(), directory: failed(error) })
    }
  }
  function select(path: string) {
    let parent = parentPath(path)
    while (parent) {
      if (!state().expanded.has(parent)) path = parent
      parent = parentPath(parent)
    }
    setState((current) => (current.selected === path ? current : { ...current, selected: path }))
  }
  function collapse(path: string) {
    setState((current) => {
      const expanded = new Map(current.expanded)
      for (const key of expanded.keys()) if (key === path || key.startsWith(`${path}/`)) expanded.delete(key)
      return { ...current, expanded, selected: path }
    })
  }
  async function toggle(repo: Repo, entry: TreeEntry) {
    const previous = state().expanded.get(entry.path)
    if (previous && previous.status !== "error") return collapse(entry.path)
    const request = loading<TreeDirectory>()
    const { signal } = session
    setState((current) => ({ ...current, expanded: new Map(current.expanded).set(entry.path, request) }))
    let resource: ResourceState<TreeDirectory>
    try {
      resource = ready(await directory(repo, entry.sha, signal, entry))
    } catch (error) {
      resource = failed(error)
    }
    if (!signal.aborted && state().expanded.get(entry.path) === request)
      setState((current) => ({ ...current, expanded: new Map(current.expanded).set(entry.path, resource) }))
  }
  async function open(entry: TreeEntry) {
    const { snapshot, expanded, directory } = state()
    const parent = parentPath(entry.path)
    if (!target || !snapshot || !(parent ? expanded.get(parent) : directory)?.value?.entries.includes(entry)) return
    select(entry.path)
    const repo = target.repo
    if (entry.kind === "directory") return toggle(repo, entry)
    return previewFile(repo, entry)
  }
  const fileReads = new Map<string, { signal: AbortSignal; result: Promise<CodePreview> }>()
  async function readFile(repo: Repo, entry: CodeEntry, options: RequestOptions & { signal: AbortSignal }): Promise<CodePreview> {
    const { signal } = options
    signal.throwIfAborted()
    const key = `${entry.kind}:${entry.sha}`
    const id = `${repo.id}:${key}`
    const pending = fileReads.get(id)
    if (pending && !pending.signal.aborted) {
      try {
        const value = await pending.result
        signal.throwIfAborted()
        return value
      } catch (error) {
        signal.throwIfAborted()
        if (!pending.signal.aborted) throw error
        return readFile(repo, entry, options)
      }
    }
    const result = read(repo, key, signal, () => client.preview(repo, entry, options))
    fileReads.set(id, { signal, result })
    try {
      return await result
    } finally {
      if (fileReads.get(id)?.result === result) fileReads.delete(id)
    }
  }
  async function previewFile(repo: Repo, entry: TreeEntry) {
    preview.abort()
    preview = new AbortController()
    const { signal } = preview
    setState((current) => ({ ...current, file: { entry, resource: loading() } }))
    try {
      const value = await readFile(repo, entry, { signal })
      if (!signal.aborted) setState((current) => ({ ...current, file: { entry, resource: ready(value) } }))
    } catch (error) {
      if (!signal.aborted) setState((current) => ({ ...current, file: { entry, resource: failed(error) } }))
    }
  }
  function root() {
    preview.abort()
    setState((current) => ({ ...current, file: undefined }))
  }
  return {
    state,
    readFile,
    ensure(repo: Repo, branch: string) {
      if (target?.repo.id !== repo.id || target.branch !== branch) return load(repo, branch)
    },
    discardIfChanged(repo: Repo, branch: string) {
      if (target && (target.repo.id !== repo.id || target.branch !== branch)) reset()
    },
    reset,
    root,
    open,
    select,
    back() {
      const { expanded, selected, file } = state()
      if (selected && expanded.has(selected)) collapse(selected)
      else if (selected && parentPath(selected)) collapse(parentPath(selected))
      else if (file) root()
    },
    refresh() {
      if (!target) return
      const { file } = state()
      if (file?.resource.status === "error") return previewFile(target.repo, file.entry)
      return load(target.repo, target.branch)
    },
  }
}
export type CodeExplorer = ReturnType<typeof createCodeExplorer>
