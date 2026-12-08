import { parseFragment, type DefaultTreeAdapterMap } from "parse5"
import { repositoryPath } from "./repository-target"
import { githubTransport, type GitHubTransport } from "./transport"

type Document = { repositoryUrl: string; path?: string; ref?: string }
// Get only GitHub's proxy for an exact source in this document. Never request
// the original host or synthesize a Camo signature. No HTML is rendered here.
export function documentImageProxies(doc: Document | undefined, transport: GitHubTransport = githubTransport) {
  if (!doc?.path || !doc.ref || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(doc.repositoryUrl)) return
  const parts = doc.path.split("/")
  if (parts.some((p) => !p || p === "." || p === ".." || /[\\\x00-\x1f\x7f]/.test(p))) return
  const repository = new URL(doc.repositoryUrl).pathname.slice(1).replace(/\/$/, "")
  const endpoint = `${repositoryPath(repository)}/contents/${parts.map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(doc.ref)}`
  let pending: { controller: AbortController; users: number; promise: Promise<Map<string, string>> } | undefined
  let cached: Map<string, string> | undefined
  return async (source: string, signal: AbortSignal): Promise<URL | undefined> => {
    signal.throwIfAborted()
    if (!cached && !pending) {
      const controller = new AbortController()
      const promise = transport
        .text(endpoint, "application/vnd.github.html+json", { signal: controller.signal, maxBytes: 1024 * 1024 })
        .then((html) => {
          controller.signal.throwIfAborted()
          const urls = new Map<string, string>()
          const nodes: DefaultTreeAdapterMap["node"][] = [parseFragment(html)]
          while (nodes.length) {
            const n = nodes.pop()!
            if ("childNodes" in n) for (const child of n.childNodes) nodes.push(child)
            // A themed <picture> carries each variant's proxy on its <source srcset>.
            if (!("tagName" in n) || (n.tagName !== "img" && n.tagName !== "source")) continue
            const src = n.attrs.find((a) => a.name === (n.tagName === "img" ? "src" : "srcset"))?.value,
              original = n.attrs.find((a) => a.name === "data-canonical-src")?.value
            if (original && src && /^https:\/\/camo\.githubusercontent\.com\/[a-f\d]+\/[a-f\d]+$/i.test(src)) urls.set(original, src)
          }
          return (cached = urls)
        })
      pending = { controller, promise, users: 0 }
    }
    if (cached) {
      const url = cached.get(source)
      return url ? new URL(url) : undefined
    }
    const job = pending!
    job.users++
    let released = false
    const release = () => {
      if (released) return
      released = true
      if (--job.users === 0) {
        job.controller.abort()
        if (pending === job) pending = undefined
      }
    }
    signal.addEventListener("abort", release, { once: true })
    try {
      const url = (await job.promise).get(source)
      signal.throwIfAborted()
      return url ? new URL(url) : undefined
    } finally {
      signal.removeEventListener("abort", release)
      release()
    }
  }
}
