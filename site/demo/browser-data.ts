import { unified } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"
import remarkRehype from "remark-rehype"
import { toHtml } from "hast-util-to-html"
import { visit } from "unist-util-visit"
import { parseFragment, type DefaultTreeAdapterMap } from "parse5"
import type { Element, Root } from "hast"
import github from "./fixtures/github.json"
import manifest from "./fixtures/manifest.json"
import { appColors, resolveTheme } from "../../src/theme"
import { highlightPatch } from "./browser-highlight"

const base = "/repos/anomalyco/opentui"
// Hunk derives diff colors from the Shiki theme internally and does not export
// them. These are its resolveTheme() results for github-dark-default and
// github-light-default in hunkdiff 0.24.0 (pinned in package.json); re-read
// them if Hunk is upgraded. Keys become --bd-<key> CSS variables.
const diffColors = {
  dark: {
    diffAddedBg: "#12251d",
    diffRemovedBg: "#3c1e21",
    diffEmptyBg: "#272b31",
    diffLineNumber: "#878c92",
    diffAddedSign: "#2ea043",
    diffRemovedSign: "#f85149",
    diffWordAdded: "#163923",
    diffWordRemoved: "#4f2325",
  },
  light: {
    diffAddedBg: "#e2ece5",
    diffRemovedBg: "#f9e4e6",
    diffEmptyBg: "#ededee",
    diffLineNumber: "#616161",
    diffAddedSign: "#116329",
    diffRemovedSign: "#cf222e",
    diffWordAdded: "#d4e3d8",
    diffWordRemoved: "#f6d7d9",
  },
}
const raw = github as Record<string, any>
// Embed reviewed copies so opening Code for the first time offline still works.
const readmeImageFiles = {
  "https://opentui.com/opentui-logo-auto.svg": "logo.svg",
  "https://img.shields.io/npm/v/@opentui/core?style=flat-square": "npm.svg",
  "https://img.shields.io/github/actions/workflow/status/anomalyco/opentui/build-core.yml?style=flat-square&branch=main": "build.svg",
}
export async function demoMarkdown(markdown: string, images = new Map<string, string>()): Promise<string> {
  const pipeline = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, {
      handlers: {
        html(_state, { value }) {
          if (!images.size) return
          // The README uses HTML for its badges. Rebuild only allowlisted images, never pass through raw markup or attributes.
          const children: Element[] = []
          function collect(node: DefaultTreeAdapterMap["childNode"]) {
            if (!("tagName" in node)) return
            if (node.tagName === "img") {
              const src = node.attrs.find((attr) => attr.name === "src")?.value
              const alt = node.attrs.find((attr) => attr.name === "alt")?.value ?? ""
              if (src && images.has(src)) children.push({ type: "element", tagName: "img", properties: { src, alt }, children: [] })
            }
            node.childNodes.forEach(collect)
          }
          parseFragment(value).childNodes.forEach(collect)
          if (children.length) return { type: "element", tagName: "span", properties: { className: ["bd-readme-images"] }, children }
        },
      },
    })
  const tree = (await pipeline.run(pipeline.parse(markdown))) as Root
  visit(tree, "element", (node) => {
    if (node.tagName === "img") {
      const src = images.get(String(node.properties.src))
      const alt = String(node.properties.alt ?? "")
      if (src) node.properties = { src, alt }
      else {
        node.tagName = "span"
        node.properties = {}
        node.children = alt ? [{ type: "text", value: alt }] : []
      }
    }
    if (node.tagName === "a") {
      node.properties = { href: "#", title: "External links disabled in demo" }
    }
  })
  return toHtml(tree)
}
const files = (values: any[]) =>
  Promise.all(
    values.map(async (file) => ({
      path: file.filename as string,
      status: file.status as string,
      patch: (file.patch ?? "") as string,
      additions: file.additions as number,
      deletions: file.deletions as number,
      syntax: await highlightPatch(file.filename, file.patch ?? ""),
    })),
  )
async function comment(value: any) {
  return {
    id: value.id,
    author: value.user?.login ?? "ghost",
    date: value.created_at ?? value.submitted_at,
    html: await demoMarkdown(value.body ?? ""),
  }
}
async function discussion(number: number) {
  return Promise.all((raw[`${base}/issues/${number}/comments`] ?? []).map(comment))
}

export async function createBrowserDemoData() {
  const repository = raw[base]
  const readmeImages = new Map(
    await Promise.all(
      Object.entries(readmeImageFiles).map(async ([url, name]) => {
        const bytes = await Bun.file(new URL(`./fixtures/readme-images/${name}`, import.meta.url)).arrayBuffer()
        return [url, `data:image/svg+xml;base64,${Buffer.from(bytes).toString("base64")}`] as const
      }),
    ),
  )
  return {
    schema: 1,
    palettes: {
      dark: {
        ...appColors(resolveTheme("github", "dark")),
        tabHeader: resolveTheme("opengh", "dark").backgroundPanel,
        ...diffColors.dark,
      },
      light: {
        ...appColors(resolveTheme("github", "light")),
        tabHeader: resolveTheme("opengh", "light").backgroundPanel,
        ...diffColors.light,
      },
    },
    repository: {
      name: "anomalyco/opentui",
      description: repository.description,
      language: repository.language,
      stars: repository.stargazers_count,
      forks: repository.forks_count,
      watchers: repository.subscribers_count,
      branch: manifest.pinned.defaultBranch,
    },
    capturedAt: manifest.capturedAt,
    // shortcut: root listing at fe1a1bbf4904420b2470970271953876bc5ff997; capture the Git tree on refresh if the demo adds file browsing.
    rootEntries: [
      ".github/",
      "api/",
      "packages/",
      "scripts/",
      ".editorconfig",
      ".gitattributes",
      ".gitignore",
      ".node-version",
      ".oxfmtrc.json",
      ".oxlintrc.json",
      ".zig-version",
      "AGENTS.md",
      "bun.lock",
      "LICENSE",
      "package.json",
      "README.md",
    ],
    readme: await demoMarkdown(Buffer.from(raw[`${base}/readme`].content, "base64").toString("utf8"), readmeImages),
    pulls: await Promise.all(
      manifest.pinned.pulls.map(async ({ number }) => {
        const pull = raw[`${base}/pulls/${number}`]
        return {
          number,
          title: pull.title,
          state: pull.state,
          merged: pull.merged,
          author: pull.user?.login,
          date: pull.created_at,
          comments: pull.comments,
          reviewCount: (raw[`${base}/pulls/${number}/reviews`] ?? []).length,
          commitCount: pull.commits,
          commits: (raw[`${base}/pulls/${number}/commits`] ?? []).map((commit: any) => ({
            sha: commit.sha,
            title: commit.commit.message.split("\n")[0],
            author: commit.author?.login ?? commit.commit.author.name,
            date: commit.commit.author.date,
          })),
          additions: pull.additions,
          deletions: pull.deletions,
          base: pull.base.ref,
          head: `${pull.head.repo?.full_name ?? ""}:${pull.head.ref}`,
          reviewers: (pull.requested_reviewers ?? []).map((user: any) => user.login),
          labels: (pull.labels ?? []).map((label: any) => label.name),
          assignees: (pull.assignees ?? []).map((user: any) => user.login),
          html: await demoMarkdown(pull.body ?? ""),
          files: await files(raw[`${base}/pulls/${number}/files`] ?? []),
          discussion: [
            ...(await discussion(number)),
            ...(await Promise.all((raw[`${base}/pulls/${number}/reviews`] ?? []).filter((review: any) => review.body).map(comment))),
          ],
          inline: await Promise.all(
            (raw[`${base}/pulls/${number}/comments`] ?? []).map(async (value: any) => ({
              ...(await comment(value)),
              path: value.path,
              line: value.line ?? value.original_line,
              side: value.side ?? "RIGHT",
            })),
          ),
        }
      }),
    ),
    issues: await Promise.all(
      manifest.pinned.issues.map(async (number) => {
        const issue = raw[`${base}/issues/${number}`]
        return {
          number,
          title: issue.title,
          state: issue.state,
          author: issue.user?.login,
          date: issue.created_at,
          comments: issue.comments,
          labels: (issue.labels ?? []).map((label: any) => label.name),
          assignees: (issue.assignees ?? []).map((user: any) => user.login),
          html: await demoMarkdown(issue.body ?? ""),
          discussion: await discussion(number),
        }
      }),
    ),
    commits: await Promise.all(
      manifest.pinned.commits.map(async (sha) => {
        const commit = raw[`${base}/commits/${sha}`]
        const selection = manifest.commitDiffs.find((value) => value.sha === sha)!
        return {
          sha,
          additions: commit.stats.additions,
          deletions: commit.stats.deletions,
          title: commit.commit.message.split("\n")[0],
          author: commit.author?.login ?? commit.commit.author.name,
          date: commit.commit.author.date,
          files: await files(commit.files.filter((file: any) => file.filename === selection.filename)),
          html: await demoMarkdown(commit.commit.message),
        }
      }),
    ),
    actions: (() => {
      const { id, attempt } = manifest.pinned.workflowRun
      const run = raw[`${base}/actions/runs/${id}`]
      return [
        {
          id,
          title: run.display_title,
          name: run.name,
          author: run.actor?.login,
          date: run.created_at,
          state: run.status,
          conclusion: run.conclusion,
          number: run.run_number,
          attempt,
          event: run.event,
          branch: run.head_branch,
          sha: run.head_sha,
          path: run.path,
          updated: run.updated_at,
          started: run.run_started_at ?? run.created_at,
          jobs: raw[`${base}/actions/runs/${id}/attempts/${attempt}/jobs`].jobs.map((job: any) => ({
            name: job.name,
            status: job.status,
            conclusion: job.conclusion,
            started: job.started_at,
            completed: job.completed_at,
            runner: job.runner_name,
            steps: job.steps.map((step: any) => ({
              name: step.name,
              status: step.status,
              conclusion: step.conclusion,
              started: step.started_at,
              completed: step.completed_at,
            })),
          })),
        },
      ]
    })(),
  }
}
