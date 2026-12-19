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

// Nerd Fonts' Seti glyphs. Unmapped files keep the generic file icon.
const nerdFileIcons = new Map([
  [".gitignore", "\ue65d"],
  [".gitattributes", "\ue65d"],
  ["dockerfile", "\ue650"],
  ["makefile", "\ue673"],
  ["license", "\ue60a"],
  ["package.json", "\ue616"],
  ["tsconfig.json", "\ue69d"],
  [".c", "\ue649"],
  [".cpp", "\ue646"],
  [".cs", "\ue648"],
  [".css", "\ue614"],
  [".go", "\ue627"],
  [".html", "\ue60e"],
  [".java", "\ue66d"],
  [".js", "\ue60c"],
  [".mjs", "\ue60c"],
  [".cjs", "\ue60c"],
  [".json", "\ue60b"],
  [".jsx", "\ue625"],
  [".kt", "\ue634"],
  [".lua", "\ue620"],
  [".md", "\ue609"],
  [".markdown", "\ue609"],
  [".php", "\ue608"],
  [".py", "\ue606"],
  [".rb", "\ue605"],
  [".rs", "\ue68b"],
  [".sh", "\ue691"],
  [".svelte", "\ue697"],
  [".svg", "\ue698"],
  [".swift", "\ue699"],
  [".ts", "\ue628"],
  [".tsx", "\ue625"],
  [".vue", "\ue6a0"],
  [".xml", "\ue619"],
  [".yaml", "\ue6a8"],
  [".yml", "\ue6a8"],
  [".zig", "\ue6a9"],
])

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
  file: (name: string) => string
  inbox: string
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
  file: (name) => {
    const lower = name.toLowerCase()
    const dot = lower.lastIndexOf(".")
    return nerdFileIcons.get(lower) ?? nerdFileIcons.get(dot > 0 ? lower.slice(dot) : "") ?? "\uf4a5"
  },
  inbox: "\uf01c",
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
  file: () => "",
  inbox: "↓",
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
  file: () => "",
  inbox: "",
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
