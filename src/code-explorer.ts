import { batch, createSignal } from "solid-js"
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
const failed = <T>(error: unknown, value?: T): ResourceState<T> => ({
  ...(value === undefined ? {} : { value }),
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
  let pinned: { repoId: number; branch: string; snapshot?: CodeSnapshot } | undefined
  let target: { repo: Repo; branch: string } | undefined
  let session = new AbortController()
  let preview = new AbortController()
  const pending = new Map<string, Promise<CodeDirectory>>()
  const [refreshing, setRefreshing] = createSignal(false)
  let refreshGeneration = 0
  function reset() {
    ++refreshGeneration
    setRefreshing(false)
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
  async function load(repo: Repo, branch: string, head?: typeof pinned) {
    reset()
    const { signal } = session
    target = { repo, branch }
    try {
      const snapshot = head ? head.snapshot : await client.snapshot(repo, branch, { signal })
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
  async function restoreFile(path: string, active: () => boolean) {
    const before = state()
    const repo = target?.repo
    let folder = before.directory.value
    if (!repo || !before.snapshot || !folder) return
    const { signal } = session
    const current = () => {
      const { directory, expanded, file } = state()
      return !signal.aborted && directory === before.directory && expanded === before.expanded && file === before.file && active()
    }
    const expanded = new Map(before.expanded)
    const parts = path.split("/")
    const name = parts.pop()
    try {
      for (const part of parts) {
        const parent = folder.entries.find((entry) => entry.name === part && entry.kind === "directory")
        if (!parent || !current()) return
        folder = await directory(repo, parent.sha, signal, parent)
        expanded.set(parent.path, ready(folder))
      }
    } catch {
      return
    }
    const entry = folder.entries.find((entry) => entry.name === name && entry.kind !== "directory")
    if (!entry || !current()) return
    batch(() => {
      setState({ ...before, expanded, selected: path })
      void previewFile(repo, entry)
    })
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
  async function refresh(head?: typeof pinned) {
    if (!target || (!head && refreshing())) return
    const { repo, branch } = target
    const { signal } = session
    const generation = ++refreshGeneration
    const before = state()
    if (!before.snapshot) return load(repo, branch, head)
    setRefreshing(true)
    const current = () =>
      !signal.aborted &&
      refreshGeneration === generation &&
      state().file === before.file &&
      state().expanded === before.expanded &&
      state().directory === before.directory
    try {
      const snapshot = head ? head.snapshot : await client.snapshot(repo, branch, { signal })
      if (!current()) return
      if (!snapshot) {
        setState({ ...initial(), directory: ready({ entries: [], truncated: false }) })
        return
      }
      if (
        snapshot.tree === before.snapshot.tree &&
        before.directory.status === "ready" &&
        (!before.file || before.file.resource.status === "ready") &&
        [...before.expanded.values()].every((dir) => dir.status === "ready")
      ) {
        if (snapshot.commit !== before.snapshot.commit) setState({ ...state(), snapshot })
        return
      }
      const root = await directory(repo, snapshot.tree, signal)
      const folders = new Map([["", root]])
      const expanded = new Map<string, ResourceState<TreeDirectory>>()
      const filePath = before.file?.entry.path
      const paths = new Set(before.expanded.keys())
      for (let path = parentPath(filePath ?? ""); path; path = parentPath(path)) paths.add(path)
      const find = (path: string) => {
        const parent = folders.get(parentPath(path))
        const entry = parent?.entries.find((entry) => entry.path === path)
        if (!entry && parent?.truncated) throw new Error("Cannot verify the path in a partial directory.")
        return entry
      }
      for (const path of [...paths].sort()) {
        if (!current()) return
        const entry = find(path)
        if (entry?.kind !== "directory") continue
        const children = await directory(repo, entry.sha, signal, entry)
        folders.set(path, children)
        if (before.expanded.has(path)) expanded.set(path, ready(children))
      }
      if (!current()) return
      const entry = filePath ? find(filePath) : undefined
      let file: CodeExplorerState["file"]
      if (entry && entry.kind !== "directory") {
        const old = before.file!
        file =
          old.entry.sha === entry.sha && old.entry.kind === entry.kind && old.resource.status === "ready"
            ? old
            : { entry, resource: ready(await readFile(repo, entry, { signal })) }
      }
      let selected = state().selected
      while (selected && !find(selected)) selected = parentPath(selected) || undefined
      if (current()) setState({ snapshot, directory: ready(root), expanded, selected, file })
    } catch (error) {
      if (!current()) return
      if (before.file) setState({ ...state(), file: { ...before.file, resource: failed(error, before.file.resource.value) } })
      else setState({ ...state(), directory: failed(error, before.directory.value) })
    } finally {
      if (refreshGeneration === generation) setRefreshing(false)
    }
  }
  function root() {
    preview.abort()
    setState((current) => ({ ...current, file: undefined }))
  }
  return {
    state,
    refreshing,
    readFile,
    async pinOverview(repo: Repo, branch: string, options: RequestOptions) {
      const snapshot = await client.snapshot(repo, branch, options)
      options.signal?.throwIfAborted()
      options.budget?.signal.throwIfAborted()
      pinned = { repoId: repo.id, branch, snapshot }
      if (target?.repo.id === repo.id && target.branch === branch && state().snapshot?.commit !== snapshot?.commit) void refresh(pinned)
      return snapshot?.commit
    },
    ensure(repo: Repo, branch: string) {
      if (target?.repo.id !== repo.id || target.branch !== branch)
        return load(repo, branch, pinned?.repoId === repo.id && pinned.branch === branch ? pinned : undefined)
    },
    discardIfChanged(repo: Repo, branch: string) {
      if (target && (target.repo.id !== repo.id || target.branch !== branch)) reset()
    },
    reset() {
      pinned = undefined
      reset()
    },
    root,
    open,
    restoreFile,
    select,
    back() {
      const { expanded, selected, file } = state()
      if (selected && expanded.has(selected)) collapse(selected)
      else if (selected && parentPath(selected)) collapse(parentPath(selected))
      else if (file) root()
    },
    refresh: () => refresh(),
  }
}
export type CodeExplorer = ReturnType<typeof createCodeExplorer>
