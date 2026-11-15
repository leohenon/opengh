// Manual only: bun site/demo/capture.ts --refresh
// No gh, credentials, environment tokens, remote mutations, or automatic retries.
import { mkdir, readFile, writeFile } from "node:fs/promises"

const root = "/repos/anomalyco/opentui"
const origin = "https://api.github.com"
const page = "per_page=20&page=1"
const output = new URL("./fixtures/", import.meta.url)
const maxResponseBytes = 1_000_000
const maxFixtureBytes = 2_000_000
const maxRequests = 40
const jsonAccept = "application/vnd.github+json"

type RecordData = Record<string, any>
type Source = {
  file: string
  key: string
  url: string
  accept: string
  capturedAt: string
  bytes: number
  items?: number
  truncated: boolean
  nextPage: string | null
  etag: string | null
  lastModified: string | null
}

async function capture(actionsOnly = false) {
  const readJSON = async (name: string) => JSON.parse(await readFile(new URL(name, output), "utf8"))
  const previous = actionsOnly ? await readJSON("manifest.json") : undefined
  const github: RecordData = actionsOnly ? await readJSON("github.json") : {}
  const sources: Source[] = actionsOnly ? previous.sources : []
  if (actionsOnly) {
    for (const key of Object.keys(github)) if (key.startsWith(`${root}/actions/`)) delete github[key]
    for (let i = sources.length - 1; i >= 0; i--) if (sources[i]!.key.startsWith(`${root}/actions/`)) sources.splice(i, 1)
  }
  let requests = 0

  async function get(path: string): Promise<any> {
    const url = new URL(origin + root + path)
    if (url.origin !== origin || !(url.pathname === root || url.pathname.startsWith(root + "/"))) {
      throw new Error(`Disallowed source: ${url}`)
    }
    if (++requests > maxRequests) throw new Error("Request budget exceeded")
    const key = url.pathname
    if (Object.hasOwn(github, key)) throw new Error(`Duplicate route: ${key}`)
    const accept = jsonAccept
    console.log(`GET ${url} (${accept})`)
    const response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      redirect: "error",
      headers: {
        Accept: accept,
        "User-Agent": "opengh-public-demo-capture",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status !== 200) {
      throw new Error(
        `GET ${url}: HTTP ${response.status}; remaining=${response.headers.get("x-ratelimit-remaining")}; reset=${response.headers.get("x-ratelimit-reset")}. No outputs written.`,
      )
    }
    if (!response.body) throw new Error(`Missing body: ${url}`)
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let bytes = 0
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxResponseBytes) {
        await reader.cancel()
        throw new Error(`Response exceeds byte budget: ${url}`)
      }
      chunks.push(value)
    }
    const text = Buffer.concat(chunks).toString("utf8")
    const data = JSON.parse(text)
    if (data === null || typeof data !== "object" || "message" in data) {
      throw new Error(`Unexpected response shape: ${url}`)
    }
    const nextPage = response.headers.get("link")?.match(/<([^>]+)>; rel="next"/)?.[1] ?? null
    github[key] = data
    sources.push({
      file: "github.json",
      key,
      url: url.href,
      accept,
      capturedAt: new Date().toISOString(),
      bytes,
      ...(Array.isArray(data) ? { items: data.length } : {}),
      truncated: nextPage !== null,
      nextPage,
      etag: response.headers.get("etag"),
      lastModified: response.headers.get("last-modified"),
    })
    return data
  }

  if (!actionsOnly) {
    const repo = await get("")
    if (repo.full_name !== "anomalyco/opentui" || repo.private !== false || repo.visibility !== "public") {
      throw new Error("Expected the public anomalyco/opentui repository")
    }
    const branch = await get(`/git/ref/heads/${encodeURIComponent(repo.default_branch)}`)
    const defaultSha = branch.object?.sha
    if (!/^[a-f0-9]{40}$/.test(defaultSha)) throw new Error("Missing pinned default-branch SHA")

    const pulls: RecordData[] = []
    for (const number of [209, 2011]) {
      const pull = await get(`/pulls/${number}`)
      if (pull.number !== number || pull.base?.repo?.full_name !== repo.full_name) throw new Error("Invalid PR")
      pulls.push(pull)
      await get(`/issues/${number}`)
      const files = await get(`/pulls/${number}/files?${page}`)
      if (!Array.isArray(files) || files.length === 0) throw new Error(`Missing PR files: ${number}`)
      for (const suffix of ["commits", "reviews", "comments"]) await get(`/pulls/${number}/${suffix}?${page}`)
      await get(`/issues/${number}/comments?${page}`)
      await get(`/issues/${number}/timeline?${page}`)
    }
    for (const number of [3, 11]) {
      const issue = await get(`/issues/${number}`)
      if (issue.number !== number || issue.pull_request) throw new Error(`Not an actual issue: ${number}`)
      await get(`/issues/${number}/comments?${page}`)
      await get(`/issues/${number}/timeline?${page}`)
    }

    // Do not invent a /commits listing: only their individual detail routes are added.
    const firstPullCommits = github[`${root}/pulls/209/commits`]
    const secondPullCommits = github[`${root}/pulls/2011/commits`]
    if (
      !Array.isArray(firstPullCommits) ||
      firstPullCommits.length < 2 ||
      !Array.isArray(secondPullCommits) ||
      secondPullCommits.length < 1
    ) {
      throw new Error("Missing selected PR commits")
    }
    const commits = [...firstPullCommits.slice(0, 2), secondPullCommits[0]]
    if (new Set(commits.map((c) => c.sha)).size !== 3) throw new Error("Expected three distinct commits")
    for (const commit of commits) {
      if (!/^[a-f0-9]{40}$/.test(commit.sha)) throw new Error("Invalid commit SHA")
      const detail = await get(`/commits/${commit.sha}?${page}`)
      if (detail.sha !== commit.sha || !detail.stats || !Array.isArray(detail.files) || sources.at(-1)!.truncated) {
        throw new Error(`Commit detail is incomplete: ${commit.sha}`)
      }
    }

    const readme = await get(`/readme?ref=${defaultSha}`)
    const license = await get(`/contents/LICENSE?ref=${defaultSha}`)
    function decodeFile(file: RecordData) {
      if (file.type !== "file" || file.encoding !== "base64" || !file.content || !file.size) throw new Error("Missing source file")
      const buffer = Buffer.from(file.content, "base64")
      if (buffer.byteLength !== file.size) throw new Error("Source file size mismatch")
      return buffer.toString("utf8")
    }
    decodeFile(readme)
    const licenseText = decodeFile(license)

    const manifest = {
      schemaVersion: 1,
      capturedAt: new Date().toISOString(),
      repository: repo.html_url,
      apiOrigin: origin,
      authentication: "None. HTTPS GET only; no credentials, cookies, gh, tokens, or remote writes.",
      pinned: {
        defaultBranch: repo.default_branch,
        defaultBranchSha: defaultSha,
        commits: commits.map((c: RecordData) => c.sha),
        pulls: pulls.map((p) => ({
          number: p.number,
          baseSha: p.base.sha,
          headSha: p.head.sha,
        })),
        issues: [3, 11],
        readme: { path: readme.path, blobSha: readme.sha },
        license: { path: license.path, blobSha: license.sha },
      },
      limits: {
        pagesPerRoute: 1,
        perPage: 20,
        maxRequests,
        maxResponseBytes,
        maxFixtureBytes,
      },
      routeKeySchema:
        "API pathname including /repos/anomalyco/opentui, without query. Each key has exactly one fixed query in sources. github.json contains parsed, otherwise unmodified JSON responses. Never treat these as arbitrary-query caches.",
      selection:
        "PRs #209 (React testing, requested) and #2011 (one-file documentation change); actual issues #3 and #11; first two commits of PR #209 and first commit of PR #2011, each with complete detail. No synthetic list routes. Other linked resources are not fetched.",
      trimming:
        "No author, text, field, file patch, or diff trimming. Only the first page of collections is captured; Link rel=next is recorded per source. Empty arrays are actual HTTP 200 responses, not error fallbacks. Commit details must fit one complete page or capture fails. GitHub may omit patches for binary files or large diffs.",
      truncatedCollections: sources.filter((s) => s.truncated).map((s) => ({ file: s.file, key: s.key, nextPage: s.nextPage })),
      patchOmissions: Object.entries(github).flatMap(([key, value]) => {
        const files = key.endsWith("/files") ? value : value.files
        return Array.isArray(files)
          ? files
              .filter((f) => typeof f.patch !== "string")
              .map((f) => ({
                key,
                filename: f.filename,
                reason: "GitHub response omitted patch; no local trimming",
              }))
          : []
      }),
      consistency:
        "Sequential capture, not an atomic GitHub transaction. README/LICENSE and selected commit details are SHA-pinned. PRs, comments, reviews and timelines reflect their individual fetch times and may change on refresh.",
      sources,
    }
    await finish(manifest, licenseText)
  } else {
    await finish(previous, await readFile(new URL("LICENSE", output), "utf8"))
  }

  async function finish(manifest: RecordData, licenseText: string) {
    const listing = await get(`/actions/runs?${page}`)
    const selected = listing.workflow_runs?.find((run: RecordData) => run.status === "completed") ?? listing.workflow_runs?.[0]
    if (!selected?.id) throw new Error("No public workflow runs")
    const run = await get(`/actions/runs/${selected.id}`)
    const jobs = await get(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?${page}`)
    if (sources.at(-1)!.truncated || jobs.total_count !== jobs.jobs?.length) throw new Error("Workflow jobs must fit one complete page")
    if (!jobs.jobs.some((job: RecordData) => job.steps?.length) || run.repository?.full_name !== "anomalyco/opentui")
      throw new Error("Expected real public run, job and steps")
    manifest.pinned.workflowRun = { id: run.id, attempt: run.run_attempt }
    manifest.commitDiffs = manifest.pinned.commits.map((sha: string) => {
      const key = `${root}/commits/${sha}`
      const detail = github[key]
      const file = detail.files.find(
        (file: RecordData) =>
          typeof file.patch === "string" &&
          file.patch.startsWith("@@") &&
          Buffer.byteLength(file.patch) <= 8_000 &&
          /^[\w./-]+$/.test(file.filename) &&
          ["modified", "added", "removed"].includes(file.status),
      )
      if (!file) throw new Error(`No small text patch for ${sha}`)
      return {
        sha,
        filename: file.filename,
        capturedFiles: detail.files.length,
        displayedFiles: 1,
        sourceKey: key,
        sourceField: "files[].patch",
        maxPatchBytes: 8_000,
        selection:
          "First supported text file with captured patch <=8000 bytes. The website shows this one-file subset, not the full commit diff; hunk lines unmodified.",
      }
    })
    manifest.sources = sources
    manifest.truncatedCollections = sources.filter((s) => s.truncated).map((s) => ({ file: s.file, key: s.key, nextPage: s.nextPage }))
    manifest.actionsSelection =
      "One workflow run from captured first page, shown as captured (completed); all attempt jobs/steps captured. Only selected run exposed; displayed total_count=1 is selection size, not live total."
    manifest.routeKeySchema = "API pathname without query, fixed source query only. github.json preserves parsed public responses."
    manifest.trimming =
      "Raw GitHub JSON unmodified. Commit diff display selects one complete small file patch per commit (commitDiffs); no hunk lines shortened or invented. Collections capture one page; Actions runs expose one selected record, jobs must fit a complete page."
    const attribution = `# OpenTUI public-data snapshot\n\nSource: https://github.com/anomalyco/opentui (Anomaly and the original contributors).\nCaptured exclusively from unauthenticated HTTPS GETs to api.github.com; see manifest.json for exact URLs, timestamps, Accept headers, pinned SHAs and pagination limits.\n\n- github.json: API pathname → parsed GitHub JSON response. Query strings are omitted from keys; only the fixed query in the manifest is supported. No invented list responses.\n- LICENSE: unmodified decoded upstream repository license at the pinned default-branch SHA. Upstream code and documentation retain their MIT notice; see LICENSE.\n- manifest.json: provenance, selection, limits, truncation, upstream patch omissions, and the one-file subset shown for each selected commit (commitDiffs).\n\nOriginal author identities, commit messages, issue/PR text, comments and reviews are preserved. User contributions remain attributed to their original authors; public availability is not a claim that all discussion is independently MIT-licensed. No endorsement by Anomaly or contributors is implied. Avatar and other remote URLs are metadata only; no external assets were downloaded.\n\nThis is a selected offline snapshot, not a complete repository mirror. Empty collections are real successful responses. No local demo or test fixture input is used. No upstream hunk lines or source text were shortened.\n\n## Actions\n\nExactly one real workflow run is shown, selected from the captured first runs page (latest completed). The run, its jobs and steps are displayed exactly as captured, with their real statuses, conclusions and timestamps. The runs list exposes only the selected record and reports selection size, not upstream total_count; first-page omission is documented in manifest.sources.\n\nManual refresh from the repository root: \x60bun site/demo/capture.ts --refresh\x60. Requires network access and an available unauthenticated GitHub rate limit; no token is read. For an additive Actions-only refresh preserving existing PR/issue/commit/document records and provenance: \x60bun site/demo/capture.ts --refresh-actions\x60. Both modes regenerate documented commit subsets and capture run details and attempt jobs within the same 40-request bound. It is not imported by the site or run by builds/tests. Requests are bounded, GET-only, redirect-rejecting and never retried automatically. Failures before output validation leave the prior fixtures untouched. Review changes and public text before publishing; do not substitute synthetic data on failure.\n`
    const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n"
    const files: Record<string, string> = {
      "github.json": json(github),
      "manifest.json": json(manifest),
      LICENSE: licenseText,
      "README.md": attribution,
    }
    for (const name of ["github.json", "manifest.json"]) JSON.parse(files[name])
    const total = Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0)
    if (total > maxFixtureBytes) throw new Error(`Fixtures too large: ${total} bytes; nothing written`)
    // Reject likely credentials rather than redacting or publishing them. Public text is not proof of safety.
    const secret =
      /(?:github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[A-Z0-9]{16}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/
    for (const [name, text] of Object.entries(files)) {
      if (secret.test(text)) throw new Error(`Potential secret in ${name}; nothing written`)
    }
    await mkdir(output, { recursive: true })
    for (const [name, text] of Object.entries(files)) await writeFile(new URL(name, output), text)
    console.log(`Wrote ${Object.keys(files).length} files, ${total} bytes; ${requests} unauthenticated GETs.`)
  }
}

if (import.meta.main) {
  const mode = process.argv.slice(2).join(" ")
  if (mode !== "--refresh" && mode !== "--refresh-actions") {
    console.error("Manual refresh only: bun site/demo/capture.ts --refresh or --refresh-actions")
    process.exitCode = 1
  } else {
    await capture(mode === "--refresh-actions")
  }
}
