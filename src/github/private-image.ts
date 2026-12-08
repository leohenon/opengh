import { repositoryPath } from "./repository-target"
import { GitHubApiError, githubTransport, type GitHubTransport } from "./transport"

function rawFile(url: URL, repo: string, knownRef?: string) {
  if (url.origin !== "https://raw.githubusercontent.com" || url.username || url.password) return
  const [, owner, name, ...raw] = url.pathname.split("/")
  if (`${owner}/${name}`.toLowerCase() !== repo.toLowerCase()) return
  let parts: string[]
  try {
    parts = raw.map(decodeURIComponent)
  } catch {
    return
  }
  const prefix = parts[0] === "refs" && (parts[1] === "heads" || parts[1] === "tags") ? parts.splice(0, 2).join("/") + "/" : ""
  if (
    parts.some(
      (part, i) =>
        (i > 0 && part.includes("/")) || part.split("/").some((s) => !s || s === "." || s === ".." || /[\\\x00-\x1f\x7f]/.test(s)),
    )
  )
    return
  let ref = parts.shift()
  if (ref && !ref.includes("/") && knownRef && ref !== knownRef && [ref, ...parts].join("/").startsWith(knownRef + "/")) {
    parts.splice(0, knownRef.split("/").length - 1)
    ref = knownRef
  }
  if (!ref || !parts.length) return
  return { prefix, ref, path: parts.join("/"), encodedPath: parts.map(encodeURIComponent).join("/") }
}

export function repositoryImageSigner(repositoryUrl: string | undefined, knownRef?: string, transport: GitHubTransport = githubTransport) {
  const repository = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/?$/.exec(repositoryUrl ?? "")?.[1]
  if (!repository) return
  return async (url: URL, signal: AbortSignal): Promise<URL | undefined> => {
    const file = rawFile(url, repository, knownRef)
    if (!file) return
    const base = repositoryPath(repository)
    const sign = async (source: NonNullable<typeof file>) => {
      const endpoint = `${base}/contents/${source.encodedPath}?ref=${encodeURIComponent(source.prefix + source.ref)}`
      const signed = (await transport.text(endpoint, undefined, { signal, jq: ".download_url // empty", maxBytes: 4096 })).trim()
      if (!URL.canParse(signed)) return
      const result = new URL(signed)
      const target = rawFile(result, repository, source.ref)
      if (
        !target ||
        target.ref !== source.ref ||
        target.path !== source.path ||
        (source.prefix && target.prefix && target.prefix !== source.prefix)
      )
        return
      return result
    }
    try {
      return await sign(file)
    } catch (error) {
      if (!(error instanceof GitHubApiError && error.status === 404)) throw error
    }
    // Slashes may belong to the ref, not the file path.
    const literal = rawFile(url, repository)!
    if (literal.ref.includes("/") || !literal.path.includes("/")) return
    const stem = `${encodeURIComponent(literal.ref)}/${literal.encodedPath.split("/", 1)[0]}`
    for (const prefix of literal.prefix ? [literal.prefix] : ["refs/heads/", "refs/tags/"]) {
      const refs = await transport.json<unknown>(`${base}/git/matching-refs/${prefix.slice("refs/".length)}${stem}`, {
        signal,
        jq: "map(.ref)",
        maxBytes: 64 * 1024,
      })
      const start = `${prefix}${literal.ref}/`
      const fullPath = start + literal.path
      const match =
        Array.isArray(refs) && refs.find((ref) => typeof ref === "string" && ref.startsWith(start) && fullPath.startsWith(ref + "/"))
      if (!match) continue
      const resolved = rawFile(url, repository, match.slice(prefix.length))!
      if (resolved.ref !== file.ref || prefix !== file.prefix) return sign({ ...resolved, prefix })
    }
  }
}
