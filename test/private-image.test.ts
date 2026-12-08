import { expect, test } from "bun:test"
import { repositoryImageSigner } from "../src/github/private-image"
import { GitHubApiError, type GitHubTransport } from "../src/github/transport"

const transport = (reply: string, calls: unknown[][] = []) =>
  ({
    text: async (...args: unknown[]) => {
      calls.push(args)
      return reply
    },
  }) as unknown as GitHubTransport
const signal = new AbortController().signal
const raw = "https://raw.githubusercontent.com/owner/repo/feature%2Fone/docs/a%20b.png"

test("a refused file in the document's repository is exchanged for GitHub's signed URL", async () => {
  const calls: unknown[][] = []
  const signed = "https://raw.githubusercontent.com/Owner/repo/feature/one/docs/a%20b.png?token=secret"
  const sign = repositoryImageSigner("https://github.com/owner/repo", undefined, transport(`${signed}\n`, calls))!
  expect((await sign(new URL(raw), signal))?.href).toBe(signed)
  expect(calls).toEqual([
    ["repos/owner/repo/contents/docs/a%20b.png?ref=feature%2Fone", undefined, { signal, jq: ".download_url // empty", maxBytes: 4096 }],
  ])
})

test("other repositories, other hosts, traversal and unexpected replies are never signed", async () => {
  const calls: unknown[][] = []
  const sign = repositoryImageSigner(
    "https://github.com/owner/repo",
    undefined,
    transport("https://example.com/owner/repo/main/a.png?token=x", calls),
  )!
  expect(await sign(new URL("https://raw.githubusercontent.com/owner/repo/main/a.png"), signal)).toBeUndefined()
  expect(calls).toHaveLength(1)
  for (const refused of [
    "https://raw.githubusercontent.com/other/repo/main/a.png",
    "https://camo.githubusercontent.com/owner/repo/main/a.png",
    "https://raw.githubusercontent.com/owner/repo/main/%2E%2E/a.png",
    "https://raw.githubusercontent.com/owner/repo/main",
  ])
    expect(await sign(new URL(refused), signal)).toBeUndefined()
  expect(calls).toHaveLength(1)
  const elsewhere = repositoryImageSigner(
    "https://github.com/owner/repo",
    undefined,
    transport("https://raw.githubusercontent.com/owner/repo/main/b.png?token=x"),
  )!
  expect(await elsewhere(new URL("https://raw.githubusercontent.com/owner/repo/main/a.png"), signal)).toBeUndefined()
  expect(repositoryImageSigner("https://example.com/owner/repo")).toBeUndefined()
})

test.each(["https://raw.githubusercontent.com:8443", "https://user@raw.githubusercontent.com", "http://raw.githubusercontent.com"])(
  "rejects unexpected signed origins or credentials: %s",
  async (origin) => {
    const sign = repositoryImageSigner("https://github.com/owner/repo", undefined, transport(origin + "/owner/repo/Main/Foo.png?token=x"))!
    expect(await sign(new URL("https://raw.githubusercontent.com/owner/repo/Main/Foo.png"), signal)).toBeUndefined()
  },
)

test.each(["main/Foo.png", "Main/foo.png"])("does not case-fold refs or file names: %s", async (path) => {
  const sign = repositoryImageSigner(
    "https://github.com/owner/repo",
    undefined,
    transport(`https://raw.githubusercontent.com/owner/repo/${path}?token=x`),
  )!
  expect(await sign(new URL("https://raw.githubusercontent.com/owner/repo/Main/Foo.png"), signal)).toBeUndefined()
})

test.each(["feature/one", "refs/heads/feature/one"])("uses the document ref to resolve raw %s links", async (path) => {
  const calls: unknown[][] = []
  const signed = "https://raw.githubusercontent.com/owner/repo/feature/one/docs/ui.png?token=x"
  const sign = repositoryImageSigner("https://github.com/owner/repo", "feature/one", transport(signed, calls))!
  expect((await sign(new URL(`https://raw.githubusercontent.com/owner/repo/${path}/docs/ui.png`), signal))?.href).toBe(signed)
  expect(calls[0]?.[0]).toBe(`repos/owner/repo/contents/docs/ui.png?ref=${encodeURIComponent(path)}`)
})

test.each([
  ["refs/heads/", "heads"],
  ["refs/tags/", "tags"],
  ["", "tags"],
])("resolves %srelease/v1 on another ref (%s) before signing its file", async (prefix, namespace) => {
  const root = "repos/owner/repo"
  const ref = `refs/${namespace}/release/v1`
  const url = new URL(`https://raw.githubusercontent.com/owner/repo/${prefix}release/v1/docs/ui.png`)
  const signed = `https://raw.githubusercontent.com/owner/repo/${ref}/docs/ui.png?token=secret`
  const calls: string[] = []
  const api = {
    async text(path: string) {
      calls.push(path)
      if (path === `${root}/contents/docs/ui.png?ref=${encodeURIComponent(ref)}`) return signed
      throw new GitHubApiError(path, "Not Found", 404)
    },
    async json(path: string) {
      calls.push(path)
      return path.includes(`/matching-refs/${namespace}/`) ? [ref + "0", ref] : []
    },
  } as GitHubTransport
  const sign = repositoryImageSigner("https://github.com/owner/repo", "main", api)!
  expect((await sign(url, signal))?.href).toBe(signed)
  expect(calls).toEqual([
    `${root}/contents/v1/docs/ui.png?ref=${encodeURIComponent(prefix + "release")}`,
    ...(!prefix ? [`${root}/git/matching-refs/heads/release/v1`] : []),
    `${root}/git/matching-refs/${namespace}/release/v1`,
    `${root}/contents/docs/ui.png?ref=${encodeURIComponent(ref)}`,
  ])
})
