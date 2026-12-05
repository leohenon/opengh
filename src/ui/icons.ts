import type { Page } from "../navigation"

export const pullRequestIcons = {
  open: "\uf407",
  merged: "\uf419",
  closed: "\uf4dc",
  draft: "\uf4dd",
} as const

export const issueIcons = {
  open: "◉",
  closed: "✓",
} as const

export const repositoryIcons = {
  fork: "\uf402",
  star: "\uf41e",
  watching: "\uf441",
} as const

export const workflowIcons = {
  success: "\uf49e",
  failure: "\uf52f",
  cancelled: "\uf468",
  skipped: "\uf517",
  clock: "\uf43a",
  attention: "\uf421",
  neutral: "\uf48b",
} as const

export type IconSet = {
  navigation: Record<Page, string>
  pullRequest: { open: string; merged: string; closed: string; draft: string }
  issue: { open: string; closed: string }
  repository: { fork: string; star: string; watching: string }
  workflow: {
    success: string
    failure: string
    cancelled: string
    skipped: string
    clock: string
    attention: string
    neutral: string
  }
  file: string
  user: string
  comment: string
  commit: string
  branch: string
  image: string
}

export const nerdIcons: IconSet = {
  navigation: {
    overview: "\uf401",
    commits: "\uf417",
    issues: "\uf41b",
    pulls: "\uf407",
    actions: "\uf500",
    code: "\uf44f",
  },
  pullRequest: pullRequestIcons,
  issue: issueIcons,
  repository: repositoryIcons,
  workflow: workflowIcons,
  file: "\uf4a5",
  user: "\uf007",
  comment: "\uf075",
  commit: "\uf417",
  branch: "\uf418",
  image: "\uf03e",
}

export const unicodeIcons: IconSet = {
  navigation: {
    overview: "⌂",
    commits: "─○─",
    issues: "◉",
    pulls: "⑂",
    actions: "▷",
    code: "▸",
  },
  pullRequest: { open: "⑂", merged: "⑃", closed: "×", draft: "◌" },
  issue: issueIcons,
  repository: { fork: "⑂", star: "☆", watching: "◉" },
  workflow: {
    success: "✓",
    failure: "×",
    cancelled: "⊘",
    skipped: "↷",
    clock: "◷",
    attention: "!",
    neutral: "−",
  },
  file: "▧",
  user: "@",
  comment: ">",
  commit: "◇",
  branch: "⑂",
  image: "",
}

export const noIcons: IconSet = {
  navigation: { overview: "", commits: "", issues: "", pulls: "", actions: "", code: "" },
  pullRequest: { open: "", merged: "", closed: "", draft: "" },
  issue: { open: "", closed: "" },
  repository: { fork: "", star: "", watching: "" },
  workflow: {
    success: "",
    failure: "",
    cancelled: "",
    skipped: "",
    clock: "",
    attention: "",
    neutral: "",
  },
  file: "",
  user: "",
  comment: "",
  commit: "",
  branch: "",
  image: "",
}

export function imageMarker(icons: Pick<IconSet, "image">) {
  return icons.image ? `${icons.image} ` : "image: "
}

export function iconPrefix(icon: string) {
  return icon ? `${icon} ` : ""
}
