import { expect, spyOn, test } from "bun:test"
import {
  BoxRenderable,
  TextRenderable,
  ScrollBoxRenderable as CoreScrollBox,
  CodeRenderable,
  ImageRenderable,
  MarkdownRenderable,
  NativeImage,
  RGBA,
  TextAttributes,
  type Renderable,
  type ScrollBoxRenderable,
} from "@opentui/core"
import type { GitHubMarkdownContext } from "../src/ui/github-markdown"
import type { MarkdownAnchorResolver } from "../src/ui/markdown-anchors"
import { createTestRenderer } from "@opentui/core/testing"
import { MarkdownImagePanel } from "../src/ui/components/markdown-image-panel"
import { ImageCache } from "../src/ui/image-cache"
import { registerTmuxImages } from "../src/ui/tmux-images"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import type { PageWidth, MarkdownStyle } from "../src/config"
import type { RepositoryDocumentState, ResourceState } from "../src/repository-state"
import { githubDataFixture, repositoryDocumentsFixture } from "./fixtures/github-data"
import { OverviewScreen } from "../src/ui/pages/overview"
import { GitHubMarkdown } from "../src/ui/components/github-markdown"
import { githubTransport } from "../src/github/transport"
import { createReactiveMarkdownStyle } from "../src/ui/markdown-style"
import { ThemeProvider, useTheme } from "../src/ui/theme"
import { MarkdownProvider } from "../src/ui/markdown-preferences"
import { appColors, resolveTheme } from "../src/theme"
import { createRenderedSearch } from "../src/ui/rendered-search"
import { IconProvider } from "../src/ui/icon-style"
import { defaultConfig, type Config, type IconStyle } from "../src/config"

function MarkdownSample(props: {
  content: string
  context?: GitHubMarkdownContext
  plainText?: boolean
  renderImages?: boolean
  anchorRef?: (resolver: MarkdownAnchorResolver | undefined) => void
}) {
  const { colors, theme } = useTheme()
  const style = createReactiveMarkdownStyle(colors, theme)
  return (
    <GitHubMarkdown
      content={props.content}
      syntaxStyle={style()}
      context={props.context}
      plainText={props.plainText}
      renderImages={props.renderImages}
      anchorRef={props.anchorRef}
    />
  )
}

function codeBlocks(node: Renderable): CodeRenderable[] {
  return [...(node instanceof CodeRenderable ? [node] : []), ...node.getChildren().flatMap(codeBlocks)]
}

async function settle(view: Awaited<ReturnType<typeof testRender>>) {
  // The first lifecycle pass can replace blocks before their highlight update runs.
  for (let pass = 0; pass < 2; pass++) {
    await view.renderOnce()
    await Promise.all(codeBlocks(view.renderer.root).map((block) => block.highlightingDone))
    await view.flush()
  }
}

test("switching through plain text creates fresh Markdown block state for identical content", async () => {
  const [plain, setPlain] = createSignal(false)
  const view = await testRender(() => <MarkdownSample content="Same words" plainText={plain()} />, { width: 40, height: 8 })
  const markdown = () => view.renderer.root.getChildren().find((child) => child instanceof MarkdownRenderable)
  try {
    await settle(view)
    const previous = markdown()!.renderNode
    expect(previous).toBeDefined()
    setPlain(true)
    await settle(view)
    expect(markdown()).toBeUndefined()
    expect(view.captureCharFrame()).toContain("Same words")
    setPlain(false)
    await settle(view)
    expect(markdown()!.renderNode).not.toBe(previous)
    expect(view.captureCharFrame()).toContain("Same words")
  } finally {
    view.renderer.destroy()
  }
})

test("rejected Markdown uses bounded plain text and recovers in rich and minimal modes", async () => {
  const [content, setContent] = createSignal("# Initial\n\n```text\nstale code\n```")
  let resolveAnchor: MarkdownAnchorResolver | undefined
  const [style, setStyle] = createSignal<MarkdownStyle>("rich")
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <MarkdownProvider style={style()}>
          <MarkdownSample
            content={content()}
            anchorRef={(resolver) => {
              resolveAnchor = resolver
            }}
          />
        </MarkdownProvider>
      </ThemeProvider>
    ),
    { width: 120, height: 20 },
  )
  try {
    await settle(view)
    expect(await resolveAnchor?.("L4")).toBeDefined()
    for (const preference of ["rich", "minimal"] as const) {
      setStyle(preference)
      for (const [source, notice] of [
        ["> ".repeat(65) + "text", "Markdown is too complex (container prefixes before parsing)"],
        ["<a>" + "<span>".repeat(12_000) + "hello" + "</span>".repeat(12_000) + "</a>", "Markdown is too complex"],
        ["Readable oversize preview\n" + "x".repeat(1024 * 1024), "Markdown is too large"],
        ["|" + "h|".repeat(3000) + "\n|" + "-|".repeat(3000) + "\n" + "|x|\n".repeat(4000), "Markdown is too complex"],
        ['<table><tr><td colspan="1000000000">x</td></tr></table>', "Markdown is too complex"],
      ] as const) {
        setContent(source)
        await settle(view)
        const frame = view.captureCharFrame()
        expect(frame).toContain(notice)
        expect(frame).toMatch(/Showing a plain-text\s+preview\./)
        expect(codeBlocks(view.renderer.root)).toHaveLength(0)
        expect(await resolveAnchor?.("L4")).toBeUndefined()
        expect(await resolveAnchor?.("initial")).toBeUndefined()
        expect(frame).not.toContain("stale code")
      }
      setContent(
        "Recovered **Markdown**.\n\n| Resource | Status |\n| --- | --- |\n| Ragged |\n| Complete | Ready |\n\n```text\nfresh code\n```",
      )
      await settle(view)
      const recovered = view.captureCharFrame()
      for (const text of ["Recovered Markdown.", "Resource", "Status", "Ragged", "Complete", "Ready"]) expect(recovered).toContain(text)
      expect(recovered).not.toContain("plain-text preview")
      expect(codeBlocks(view.renderer.root).length).toBeGreaterThan(0)
      expect(await resolveAnchor?.("L1")).toBeDefined()
      const codeTarget = await resolveAnchor?.("L9")
      expect(codeTarget?.node).toBeInstanceOf(CodeRenderable)
      expect((codeTarget?.node as CodeRenderable).content.trim()).toBe("fresh code")
      expect(await resolveAnchor?.("initial")).toBeUndefined()
      expect(recovered).not.toContain("stale code")
    }
  } finally {
    view.renderer.destroy()
  }
}, 15_000)

test("shared markdown keeps padded code, compact linked labels, and block spacing across resizes and updates", async () => {
  const [content, setContent] = createSignal(`# Implementation

[Open PR](https://example.com/pr "PR title") and [x](https://example.com/x).

- A list item that wraps on narrow terminals without losing its indentation.
- Another item.

> [!NOTE]
> Readable **context**, not disabled text.

\`\`\`json
{"enabled": true, "count": 12}
\`\`\`

\`\`\`diff
- removed
+ added
\`\`\`

\`\`\`
https://example.com/log
\`\`\`

| Resource | Status |
| --- | --- |
| [Documentation](https://example.com/docs) | Ready |

End.`)
  const [theme, setTheme] = createSignal("github")
  const view = await testRender(
    () => (
      <ThemeProvider name={theme()}>
        <MarkdownSample content={content()} />
      </ThemeProvider>
    ),
    { width: 120, height: 60 },
  )
  try {
    await settle(view)
    for (const width of [120, 40, 120]) {
      view.resize(width, 60)
      await settle(view)
      const frame = view.captureCharFrame()
      const rows = frame.split("\n").map((row) => row.trimEnd())
      expect(frame).toContain("Open PR and x.")
      expect(frame).not.toContain("example.com/pr")
      expect(frame).not.toContain("example.com/docs")
      expect(frame).toContain("Documentation")
      expect(frame).not.toContain("PR title")
      expect(frame).not.toContain("[!NOTE]")
      expect(frame).toContain("Note")
      expect(frame).toContain("https://example.com/log") // Code must not be concealed.
      const codes = codeBlocks(view.renderer.root)
      const json = codes.find((block) => block.filetype === "json")!
      expect(rows.some((row) => row.trim() === "json")).toBe(false)
      expect(json.screenY - json.parent!.screenY).toBe(0)
      expect(json.parent!.height).toBe(json.height)
      expect(json.screenX - json.parent!.screenX).toBe(width < 80 ? 1 : 2)
      const linked = codes.find((block) => block.content.includes("Open PR"))!
      const result = await linked.treeSitterClient.highlightOnce(linked.content, "markdown")
      const highlights = await linked.onHighlight!(result.highlights ?? [], {
        content: linked.content,
        filetype: "markdown",
        syntaxStyle: linked.syntaxStyle,
      })
      const { treeSitterToTextChunks } = await import("@opentui/core")
      const chunks = treeSitterToTextChunks(linked.content, highlights!, linked.syntaxStyle)
      const decorated = await linked.onChunks!(chunks, {
        content: linked.content,
        filetype: "markdown",
        syntaxStyle: linked.syntaxStyle,
        highlights: highlights!,
      })
      expect(decorated?.find((chunk) => chunk.text === "x")?.link?.url).toBe("https://example.com/x")
      expect(decorated?.find((chunk) => chunk.text.includes("Open PR"))?.link?.url).toBe("https://example.com/pr")
    }
    const spans = view.captureSpans().lines.flatMap((line) => line.spans)
    const added = spans.find((span) => span.text.includes("added"))!
    const removed = spans.find((span) => span.text.includes("removed"))!
    expect(added.fg.equals(removed.fg)).toBe(false)
    const number = spans.find((span) => span.text === "12")!
    const string = spans.find((span) => span.text.includes('"enabled"'))!
    expect(number.fg.equals(string.fg)).toBe(false)
    setTheme("nord")
    await settle(view)
    expect(view.captureCharFrame()).toContain("Open PR and x.")
    expect(view.captureCharFrame()).not.toContain("example.com/pr")
    expect(view.captureCharFrame()).toContain("Note")
    setContent(`## Updated

### Subsection

First paragraph.

Second paragraph.

${"A prose line fills the width it is given. ".repeat(6)}

- Official:
  - [Python client](https://example.com/python)

\`\`\`python
from qdrant_client import QdrantClient

client = QdrantClient(url="http://localhost:6333")
\`\`\`

\`\`\`rust
fn main() { println!("qdrant"); }
\`\`\``)
    for (const width of [160, 40]) {
      view.resize(width, 60)
      await settle(view)
      const frame = view.captureCharFrame()
      expect(frame).toContain("Updated")
      expect(frame).not.toContain("Implementation")
      const rows = frame.split("\n").map((row) => row.trim())
      expect(rows[rows.indexOf("Updated") + 1]).toBe("")
      expect(rows[rows.indexOf("Subsection") + 1]).toBe("First paragraph.")
      const first = rows.indexOf("First paragraph.")
      expect(rows[first + 1]).toBe("")
      expect(rows[first + 2]).toBe("Second paragraph.")
      expect(frame).toContain("• Official:")
      expect(frame).toContain("• Python client")
      const codes = codeBlocks(view.renderer.root)
      const prose = codes.find((block) => block.content.includes("A prose line"))!
      expect(prose.width).toBe(width)
      const python = codes.find((block) => block.filetype === "python")!
      expect(python.parent!.width).toBe(width)
      const spans = view.captureSpans().lines.flatMap((line) => line.spans)
      const keyword = spans.find((span) => span.text.trim() === "from")!
      const string = spans.find((span) => span.text.includes("localhost"))!
      expect(keyword.fg.equals(string.fg)).toBe(false)
      expect(codes.find((block) => block.filetype === "rust")?.plainText).toContain('println!("qdrant")')
    }
  } finally {
    view.renderer.destroy()
  }
}, 15_000)

test("references, image captions, nested fences, and plain-text documents keep their intended presentation", async () => {
  const [plainText, setPlainText] = createSignal(false)
  const [content, setContent] = createSignal(`The \`nested\` option links to #11126 and [the guide](CONTRIBUTING.md).

![Screenshot](images/ui.png)

- A nested example:

  \`\`\`json
  {"nested": true}
  \`\`\`

  \`\`\`md
  ## Literal heading #777
  \`\`\`

> [!NOTE]
> See #42.
>
> \`\`\`python
> print("#555 stays code")
> \`\`\``)
  let resolveAnchor: MarkdownAnchorResolver | undefined
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <MarkdownSample
          content={content()}
          plainText={plainText()}
          renderImages={false}
          anchorRef={(resolver) => {
            resolveAnchor = resolver
          }}
          context={{ repositoryUrl: "https://github.com/qdrant/qdrant", ref: "dev", path: "README.md" }}
        />
      </ThemeProvider>
    ),
    { width: 120, height: 60 },
  )
  try {
    for (const width of [120, 40]) {
      view.resize(width, 60)
      await settle(view)
      const frame = view.captureCharFrame()
      expect(frame).toContain("#11126")
      expect(frame).not.toContain("\\#11126")
      expect(frame).not.toContain("│ image")
      expect(frame).toContain("Screenshot")
      const imageAnchor = await resolveAnchor?.("L3")
      expect(imageAnchor).toBeDefined()
      expect(imageAnchor!.node.y + imageAnchor!.row).toBe(frame.split("\n").findIndex((row) => row.includes("Screenshot")))
      expect(frame).not.toContain("Image:")
      expect(frame).not.toContain("```")
      const codes = codeBlocks(view.renderer.root)
      for (const filetype of ["json", "python", "markdown"]) {
        const code = codes.find((block) => block.filetype === filetype && !block.conceal)!
        const panel = code.parent!
        expect(code.screenY - panel.screenY).toBe(0) // Single-line fences omit the standalone label and padding rows.
        expect(panel.screenY + panel.height - code.screenY - code.height).toBe(0)
      }
      expect(codes.find((block) => block.filetype === "markdown" && !block.conceal)?.plainText).toContain("## Literal heading #777")
      const spans = view.captureSpans().lines.flatMap((line) => line.spans)
      const reference = spans.find((span) => span.text.includes("#11126"))!
      const link = spans.find((span) => span.text === "the guide")!
      expect(reference.fg.equals(link.fg)).toBe(true)
      const caption = spans.find((span) => span.text.trim() === "Screenshot")!
      expect(link.fg.equals(caption.fg)).toBe(true)
      const inline = spans.find((span) => span.text.trim() === "nested")!
      const prose = spans.find((span) => span.text.includes("option links"))!
      expect(inline.fg.equals(prose.fg)).toBe(true)
    }
    setPlainText(true)
    setContent("  Apache License\n  Version 2.0\n\n#11126 stays literal; this is not Markdown.")
    await settle(view)
    const frame = view.captureCharFrame()
    expect(frame.split("\n").some((row) => row.startsWith("  Apache License"))).toBe(true)
    expect(frame).toContain("#11126 stays literal")
    expect(codeBlocks(view.renderer.root)).toHaveLength(0)
  } finally {
    view.renderer.destroy()
  }
}, 15_000)

test("hard breaks render as newlines without hiding literal backslashes in code", async () => {
  const content = [
    "<p><em>Issue tracker.\n<br>For GSoC.</em></p>",
    "First line.\\\nSecond line.",
    "Inline `C:\\temp`.",
    "```text\nfirst\\\nsecond\n```",
  ].join("\n\n")
  const view = await testRender(() => <MarkdownSample content={content} />, { width: 60, height: 20 })
  try {
    await settle(view)
    const text = view
      .captureCharFrame()
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n")
    expect(text).toContain("Issue tracker.\nFor GSoC.")
    expect(text).toContain("First line.\nSecond line.")
    expect(text).toContain("C:\\temp")
    expect(codeBlocks(view.renderer.root).find((block) => block.filetype === "text")?.plainText).toBe("first\\\nsecond")
  } finally {
    view.renderer.destroy()
  }
})

test("review comments stay hidden and prose escapes render without changing code", async () => {
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <MarkdownSample
          content={`<!-- walkthrough_start -->
## Walkthrough

Review <!-- inline marker --> summary.

- Adds a feature.
  <!-- change_assessment_start
  hidden metadata -->

  **Estimated effort:** \\~20 minutes; \\*literal\\* punctuation.

<!-- walkthrough_end -->

Inline code: \`\\~20\`

\`\`\`text
<!-- literal code comment -->
\\~20 minutes
\`\`\``}
        />
      </ThemeProvider>
    ),
    { width: 100, height: 35 },
  )
  try {
    await settle(view)
    const frame = view.captureCharFrame()
    expect(frame).toContain("Walkthrough")
    expect(frame).not.toContain("walkthrough_start")
    expect(frame).not.toContain("walkthrough_end")
    expect(frame).not.toContain("inline marker")
    expect(frame).not.toContain("hidden metadata")
    expect(frame).not.toContain("change_assessment_start")
    expect(frame).toContain("Estimated effort: ~20 minutes; *literal* punctuation.")
    expect(frame).toContain(String.raw`Inline code:  \~20`)
    expect(frame).toContain("<!-- literal code comment -->")
    expect(codeBlocks(view.renderer.root).find((block) => block.filetype === "text")?.plainText).toContain(String.raw`\~20 minutes`)
  } finally {
    view.renderer.destroy()
  }
}, 15_000)

test("overview refresh preserves unchanged Markdown blocks and scroll position", async () => {
  const content = "# Stable README\n\n```ts\nconst example = true\n```\n\n" + "Overview prose.\n\n".repeat(40)
  const initial: RepositoryDocumentState[] = [
    { ...repositoryDocumentsFixture[0]!, resource: { status: "ready", value: content } },
    repositoryDocumentsFixture[1]!,
  ]
  const [repo, setRepo] = createSignal(githubDataFixture.repo)
  const [documents, setDocuments] = createSignal<ResourceState<RepositoryDocumentState[]>>({ status: "ready", value: initial })
  let scroll: ScrollBoxRenderable | undefined
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <OverviewScreen
          repo={repo()}
          documents={documents()}
          showScrollbar={false}
          scrollRef={(value) => {
            scroll = value
          }}
        />
      </ThemeProvider>
    ),
    { width: 120, height: 25 },
  )
  try {
    await settle(view)
    scroll!.scrollTo(5)
    await view.flush()
    const blocks = codeBlocks(view.renderer.root)
    const frame = view.captureCharFrame()
    const scrollTop = scroll!.scrollTop
    expect(blocks.length).toBeGreaterThan(0)
    expect(scrollTop).toBeGreaterThan(0)
    const checkStable = async () => {
      await settle(view)
      expect(blocks.every((block) => !block.isDestroyed)).toBe(true)
      const current = codeBlocks(view.renderer.root)
      expect(current.length).toBe(blocks.length)
      expect(current.every((block, index) => block === blocks[index])).toBe(true)
      expect(scroll!.scrollTop).toBe(scrollTop)
      expect(view.captureCharFrame()).toBe(frame)
    }

    setRepo((current) => ({ ...current, stars: current.stars + 1 }))
    await checkStable()
    setDocuments({ status: "loading", phase: "load", value: initial })
    await checkStable()
    const loading = initial.map((document) => ({
      ...document,
      resource: { status: "loading" as const, phase: "load" as const, value: document.resource.value },
    }))
    setDocuments({ status: "ready", value: loading })
    await checkStable()
    setDocuments({
      status: "ready",
      value: [loading[0]!, { ...initial[1]!, resource: { status: "ready", value: "Updated secondary document" } }],
    })
    await checkStable()
    setDocuments({ status: "ready", value: initial.map((document) => ({ ...document, resource: { ...document.resource } })) })
    await checkStable()

    setDocuments({
      status: "ready",
      value: [{ ...initial[0]!, resource: { status: "ready", value: "# Updated README\n\n```ts\nconst updated = true\n```" } }],
    })
    scroll!.scrollTo(0)
    await settle(view)
    expect(view.captureCharFrame()).toContain("Updated README")
    expect(codeBlocks(view.renderer.root).some((block) => block.content.includes("const updated = true"))).toBe(true)
    expect(codeBlocks(view.renderer.root).some((block) => block.content.includes("const example = true"))).toBe(false)
  } finally {
    view.renderer.destroy()
  }
})

test("unchanged theme inputs keep rendered Markdown blocks, and a real theme change still restyles them", async () => {
  const [config, setConfig] = createSignal<Config>({ ...defaultConfig, colorMode: "system" })
  const view = await testRender(
    () => (
      <ThemeProvider name={config().theme} mode={config().colorMode} themes={config().themes}>
        <MarkdownProvider style={config().markdownStyle}>
          <MarkdownSample content={"# Stable\n\nSome **prose** here.\n\n```ts\nconst example = true\n```"} />
        </MarkdownProvider>
      </ThemeProvider>
    ),
    { width: 60, height: 12 },
  )
  try {
    await settle(view)
    const blocks = codeBlocks(view.renderer.root)
    const frame = view.captureCharFrame()
    expect(frame).toContain("Some prose here.")
    const checkStable = async () => {
      await view.renderOnce()
      expect(view.captureCharFrame()).toBe(frame)
      await settle(view)
      expect(codeBlocks(view.renderer.root)).toEqual(blocks)
      expect(blocks.every((block) => !block.isDestroyed)).toBe(true)
    }

    setConfig((current) => ({ ...current, showScrollbars: !current.showScrollbars }))
    await checkStable()
    view.renderer.emit("theme_mode", "dark")
    await checkStable()
    view.renderer.emit("palette", { palette: ["#ff0000"], defaultForeground: "#ffffff", defaultBackground: "#000000" })
    await checkStable()

    view.renderer.emit("theme_mode", "light")
    await settle(view)
    expect(blocks.every((block) => block.isDestroyed)).toBe(true)
    expect(view.captureCharFrame()).toBe(frame)
  } finally {
    view.renderer.destroy()
  }
})

test("overview still updates relative links and plain-text mode when the document source changes", async () => {
  const [document, setDocument] = createSignal<RepositoryDocumentState>({
    ...repositoryDocumentsFixture[0]!,
    resource: { status: "ready", value: "[Guide](guide.md)" },
  })
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <OverviewScreen
          repo={githubDataFixture.repo}
          documents={{ status: "ready", value: [document()] }}
          showScrollbar={false}
          scrollRef={() => {}}
        />
      </ThemeProvider>
    ),
    { width: 120, height: 15 },
  )
  const links = () => {
    const urls = new Set<string>()
    for (let y = 0; y < 15; y++)
      for (let x = 0; x < 120; x++) {
        const url = view.renderer.getLinkAt(x, y)
        if (url) urls.add(url)
      }
    return [...urls]
  }
  try {
    await settle(view)
    expect(links()).toContain("https://github.com/anomalyco/opentui/blob/main/guide.md")
    setDocument((current) => ({ ...current, ref: "dev" }))
    await settle(view)
    expect(links()).toContain("https://github.com/anomalyco/opentui/blob/dev/guide.md")
    setDocument((current) => ({ ...current, path: "docs/README.md" }))
    await settle(view)
    expect(links()).toContain("https://github.com/anomalyco/opentui/blob/dev/docs/guide.md")
    setDocument((current) => ({ ...current, repository: "another/repo" }))
    await settle(view)
    expect(links()).toContain("https://github.com/another/repo/blob/dev/docs/guide.md")
    setDocument((current) => ({ ...current, path: "LICENSE" }))
    await settle(view)
    expect(view.captureCharFrame()).toContain("[Guide](guide.md)")
    expect(codeBlocks(view.renderer.root)).toHaveLength(0)
  } finally {
    view.renderer.destroy()
  }
})

test("overview documents share the reading column in both layouts", async () => {
  const [layout, setLayout] = createSignal<PageWidth>("centered")
  const [documents] = createSignal<RepositoryDocumentState[]>([
    {
      ...repositoryDocumentsFixture[0]!,
      resource: {
        status: "ready" as const,
        value: "Overview prose.\n\n```text\nexample code\n```",
      },
    },
    ...repositoryDocumentsFixture.slice(1),
  ])
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <OverviewScreen
          repo={githubDataFixture.repo}
          documents={{ status: "ready", value: documents() }}
          pageWidth={layout()}
          showScrollbar={false}
          scrollRef={() => {}}
        />
      </ThemeProvider>
    ),
    { width: 200, height: 30 },
  )
  try {
    setLayout("centered")
    await settle(view)
    const prose = () => codeBlocks(view.renderer.root).find((block) => block.content.includes("Overview prose"))!
    const panel = () => codeBlocks(view.renderer.root).find((block) => block.filetype === "text")!.parent!
    expect(prose().width).toBe(120)
    expect(panel().width).toBe(120)
    const centeredX = prose().screenX
    setLayout("wide")
    await settle(view)
    expect(prose().width).toBeGreaterThan(120)
    expect(panel().width).toBe(prose().width)
    expect(prose().screenX).toBeLessThan(centeredX)
    view.resize(76, 30)
    for (const mode of ["centered", "wide"] as const) {
      setLayout(mode)
      await settle(view)
      const prose = codeBlocks(view.renderer.root).find((block) => block.content.includes("Overview prose"))!
      expect(prose.width).toBeLessThanOrEqual(76)
      expect(view.captureCharFrame()).toContain("example code")
    }
  } finally {
    view.renderer.destroy()
  }
}, 15_000)

test.each(["centered", "wide"] as const)(
  "inline About shares the %s reading column and scrolls away in short terminals",
  async (layout) => {
    const [interactive, setInteractive] = createSignal(true)
    let scroll: ScrollBoxRenderable | undefined
    const view = await testRender(
      () => (
        <ThemeProvider name="github">
          <OverviewScreen
            repo={{ ...githubDataFixture.repo, description: "A terminal library. https://example.com", parentRepository: "parent/repo" }}
            interactive={interactive()}
            documents={{
              status: "ready",
              value: [{ ...repositoryDocumentsFixture[0]!, resource: { status: "ready", value: "Overview body.\n\n".repeat(20) } }],
            }}
            pageWidth={layout}
            showScrollbar={false}
            scrollRef={(value) => {
              scroll = value
            }}
          />
        </ThemeProvider>
      ),
      { width: 160, height: 24 },
    )
    const links = () => {
      const urls = new Set<string>()
      for (let y = 0; y < view.renderer.height; y++)
        for (let x = 0; x < view.renderer.width; x++) {
          const url = view.renderer.getLinkAt(x, y)
          if (url) urls.add(url)
        }
      return urls
    }
    const inline = () => scroll!.findDescendantById("overview-inline-about")
    const prose = () => codeBlocks(view.renderer.root).find((block) => block.content.includes("Overview body."))!
    try {
      await settle(view)
      expect(inline()!.x).toBe(prose().x)
      expect(inline()!.width).toBe(prose().width)
      expect(prose().width).toBe(layout === "centered" ? 120 : 152)
      const children = inline()!.getChildren()
      expect(children[0]!.y).toBe(inline()!.y)
      expect(view.captureCharFrame()).not.toContain("About")
      expect(children.at(-1)!.y).toBe(children.at(-2)!.y + children.at(-2)!.height + 1)
      expect(view.captureCharFrame()).toContain("─".repeat(prose().width))
      expect(links().has("https://example.com")).toBe(true)
      expect(links().has("https://github.com/parent/repo")).toBe(true)
      setInteractive(false)
      await settle(view)
      expect(links().size).toBe(0)
      setInteractive(true)

      view.resize(50, 8)
      await settle(view)
      expect(scroll!.viewport.width).toBe(46)
      expect(scroll!.viewport.height).toBe(7) // The reading pane reserves one bottom row.
      expect(inline()!.width).toBe(prose().width)
      expect(prose().width).toBe(42)
      expect(view.captureCharFrame()).toContain("A terminal library.")
      scroll!.scrollTo(inline()!.height + 2)
      await view.flush()
      expect(inline()!.y + inline()!.height).toBeLessThanOrEqual(scroll!.viewport.y)
      expect(view.captureCharFrame()).not.toContain("A terminal library.")
      expect(view.captureCharFrame()).toContain("Overview body.")
    } finally {
      view.renderer.destroy()
    }
  },
)

test("minimal Markdown switches live without losing structure, links, or literal code", async () => {
  const [style, setStyle] = createSignal<MarkdownStyle>("rich")
  const [mode, setMode] = createSignal<"dark" | "light">("dark")
  const content = `# Heading

[Guide](https://example.com/guide) and **important** text.

- [x] Completed task
- [ ] Pending task

![Screenshot](https://example.com/ui.png)

<form>Static form text<input type="image" src="file:///tmp/local-file" alt="Hidden control"></form>

> [!WARNING]
> Keep this warning.

- Nested code:

  \`\`\`json
  {
    "enabled": true, "count": 12
  }
  \`\`\`

\`\`\`md
## Literal heading
\`\`\`

\`\`\`html
<input list="d"><datalist id="d"></datalist>
\`\`\`

| Resource | Status |
| --- | --- |
| [Docs](https://example.com/docs) | Ready |

\`\`\`diff
- removed
+ added
\`\`\``
  const view = await testRender(
    () => (
      <ThemeProvider name="github" mode={mode()}>
        <MarkdownProvider style={style()}>
          <MarkdownSample content={content} />
        </MarkdownProvider>
      </ThemeProvider>
    ),
    { width: 100, height: 60 },
  )
  const json = () => codeBlocks(view.renderer.root).find((block) => block.filetype === "json")!
  try {
    await settle(view)
    expect(json().screenY - json().parent!.screenY).toBe(2)
    expect(view.captureCharFrame()).toContain("─")
    for (const text of ["Completed task", "Pending task", "Screenshot", "Static form text"]) expect(view.captureCharFrame()).toContain(text)
    expect(view.captureCharFrame()).not.toContain("Hidden control")
    setStyle("minimal")
    for (const appearance of ["dark", "light"] as const) {
      setMode(appearance)
      await settle(view)
      const frame = view.captureCharFrame()
      for (const text of [
        "Heading",
        "Guide and important text.",
        "Warning",
        "Keep this warning.",
        "Nested code:",
        "Docs",
        "Ready",
        "## Literal heading",
      ])
        expect(frame).toContain(text)
      for (const text of ["Completed task", "Pending task", "Screenshot", "Static form text"]) expect(frame).toContain(text)
      expect(frame).not.toContain("Hidden control")
      expect(frame).not.toContain("local-file")
      expect(codeBlocks(view.renderer.root).find((block) => block.filetype === "html")?.plainText).toBe(
        '<input list="d"><datalist id="d"></datalist>',
      )
      expect(frame).not.toContain("https://example.com")
      expect(frame).not.toMatch(/[─┌└]/)
      expect(frame.split("\n").some((row) => row.trim() === "json")).toBe(false)
      expect(json().screenY - json().parent!.screenY).toBe(0)
      expect(json().plainText).toBe('{\n  "enabled": true, "count": 12\n}')
      const foreground = RGBA.fromHex(resolveTheme("github", appearance).text)
      expect(json().syntaxStyle.getStyle("number")?.fg).toEqual(foreground)
      expect(json().syntaxStyle.getStyle("string")?.fg).toEqual(foreground)
      const spans = view.captureSpans().lines.flatMap((line) => line.spans)
      expect(spans.find((span) => span.text.includes('"enabled"'))?.fg).toEqual(foreground)
      expect(spans.find((span) => span.text.includes("added"))?.fg.equals(spans.find((span) => span.text.includes("removed"))!.fg)).toBe(
        false,
      )
    }
    setStyle("rich")
    await settle(view)
    expect(json().screenY - json().parent!.screenY).toBe(2)
    expect(view.captureCharFrame()).toContain("─")
    expect(json().syntaxStyle.getStyle("number")?.fg?.equals(json().syntaxStyle.getStyle("string")!.fg!)).toBe(false)
  } finally {
    view.renderer.destroy()
  }
}, 15_000)

test("task markers, deleted text, and lower headings render semantic styles in rich and minimal Markdown", async () => {
  const [style, setStyle] = createSignal<MarkdownStyle>("rich")
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <MarkdownProvider style={style()}>
          <MarkdownSample
            content={`#### Fourth

##### Fifth

###### Sixth

~~Obsolete~~ and current.

- [x] Finished
- [ ] Pending
  - [x] Nested finished`}
          />
        </MarkdownProvider>
      </ThemeProvider>
    ),
    { width: 80, height: 30 },
  )
  try {
    for (const preference of ["rich", "minimal", "rich"] as const) {
      setStyle(preference)
      await settle(view)
      const frame = view.captureCharFrame()
      expect(frame).toContain("☑ Finished")
      expect(frame).toContain("☐ Pending")
      expect(frame).toContain("☑ Nested finished")
      expect(frame).not.toContain("[x]")
      const spans = view.captureSpans().lines.flatMap((line) => line.spans)
      const span = (text: string) => spans.find((item) => item.text.trim() === text || item.text.trim().startsWith(`${text} `))!
      expect(span("Obsolete").attributes & TextAttributes.STRIKETHROUGH).not.toBe(0)
      expect(span("Fourth").attributes & TextAttributes.UNDERLINE).not.toBe(0)
      expect(span("Fifth").attributes & TextAttributes.BOLD).not.toBe(0)
      expect(span("Sixth").attributes & TextAttributes.ITALIC).not.toBe(0)
      expect(span("Fourth").attributes & TextAttributes.BOLD).toBe(0)
      const checked = span("☑")
      const unchecked = span("☐")
      expect(checked.attributes & TextAttributes.BOLD).not.toBe(0)
      if (preference === "minimal") {
        const foreground = RGBA.fromHex(resolveTheme("github", "dark").text)
        for (const text of ["☑", "☐", "Obsolete", "Fourth", "Fifth", "Sixth"]) expect(span(text).fg).toEqual(foreground)
      } else expect(checked.fg.equals(unchecked.fg)).toBe(false)
    }
  } finally {
    view.renderer.destroy()
  }
}, 15_000)

test("Markdown hierarchy, compact examples, and inline padding respect rich and minimal styles", async () => {
  const [style, setStyle] = createSignal<MarkdownStyle>("rich")
  const content = `# Bun

[Documentation](https://example.com/docs) · [Discord](https://example.com/chat)

## What is Bun?

Bun runs \`bun\` and [\`bun test\`](https://example.com/test).

### Install

Run this:

\`\`\`bash
bun install
\`\`\`

\`\`\`typescript
const runtime = "bun"
console.log(runtime)
\`\`\``
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <MarkdownProvider style={style()}>
          <MarkdownSample content={content} />
        </MarkdownProvider>
      </ThemeProvider>
    ),
    { width: 120, height: 50 },
  )
  try {
    for (const preference of ["rich", "minimal", "rich"] as const) {
      setStyle(preference)
      for (const width of [120, 44]) {
        view.resize(width, 50)
        await settle(view)
        const frame = view.captureCharFrame()
        const rows = frame.split("\n").map((row) => row.trim())
        const rules = rows.filter((row) => /^─+$/.test(row))
        expect(rules).toHaveLength(preference === "rich" ? 1 : 0)
        const title = rows.indexOf("Bun")
        expect(rows[title + (preference === "rich" ? 2 : 1)]).toContain("Documentation")
        expect(rows[rows.indexOf("What is Bun?") + 1]).toContain("Bun runs")
        expect(rows[rows.indexOf("Install") + 1]).toBe("Run this:")
        const codes = codeBlocks(view.renderer.root)
        const bash = codes.find((code) => code.filetype === "bash")!
        expect(bash.parent!.height).toBe(1)
        expect(bash.plainText).toBe("bun install")
        expect(rows).not.toContain("bash")
        const multiline = codes.find((code) => code.filetype === "typescript")!
        expect(multiline.screenY - multiline.parent!.screenY).toBe(preference === "rich" ? 2 : 0)
        expect(multiline.plainText).toBe('const runtime = "bun"\nconsole.log(runtime)')
        const spans = view.captureSpans().lines.flatMap((line) => line.spans)
        const h1 = spans.find((span) => span.text.trim() === "Bun")!
        const h2 = spans.find((span) => span.text.trim() === "What is Bun?")!
        const h3 = spans.find((span) => span.text.trim() === "Install")!
        expect(h1.attributes & TextAttributes.BOLD).not.toBe(0)
        expect(h2.attributes & TextAttributes.BOLD).not.toBe(0)
        expect(h3.attributes & TextAttributes.ITALIC).not.toBe(0)
        expect(h3.attributes & TextAttributes.BOLD).toBe(0)
        if (preference === "rich") {
          const chip = spans.find((span) => span.text.trim() === "bun")!
          expect(chip.text).toBe(" bun ")
          const linkedChip = spans.find((span) => span.text.trim() === "bun test")!
          expect(linkedChip.text).toBe(" bun test ")
          expect(chip.bg).toEqual(linkedChip.bg)
        } else {
          expect(h1.attributes & TextAttributes.UNDERLINE).not.toBe(0)
          expect(frame).toContain("Bun runs bun and bun test.")
        }
        expect(frame).not.toContain("https://example.com")
      }
    }
  } finally {
    view.renderer.destroy()
  }
}, 15_000)

test("GitHub alert borders keep their colors with document source anchors", async () => {
  const [anchored, setAnchored] = createSignal(false)
  const colors = appColors(resolveTheme("opengh"))
  const alerts = [
    ["NOTE", "Note", colors.blue],
    ["TIP", "Tip", colors.green],
    ["IMPORTANT", "Important", colors.purple],
    ["WARNING", "Warning", colors.yellow],
    ["CAUTION", "Caution", colors.red],
  ] as const
  const content = alerts.map(([marker]) => `> [!${marker}]\n> Alert body.`).join("\n\n")
  const Sample = () => {
    const theme = useTheme()
    const style = createReactiveMarkdownStyle(theme.colors, theme.theme)
    return <GitHubMarkdown content={content} syntaxStyle={style()} anchorRef={anchored() ? () => {} : undefined} />
  }
  const view = await testRender(
    () => (
      <ThemeProvider name="opengh">
        <MarkdownProvider style="rich">
          <Sample />
        </MarkdownProvider>
      </ThemeProvider>
    ),
    { width: 80, height: 32 },
  )
  try {
    for (const anchors of [false, true]) {
      setAnchored(anchors)
      await settle(view)
      for (const [, title, color] of alerts) {
        const row = view.captureSpans().lines.find((line) => line.spans.some((span) => span.text.includes(title)))
        expect(row?.spans.find((span) => span.text.includes("│"))?.fg).toEqual(RGBA.fromHex(color))
      }
    }
  } finally {
    view.renderer.destroy()
  }
})

test("paragraph spacing settles once per parent, including hidden documents and updates", async () => {
  const [content, setContent] = createSignal(Array.from({ length: 80 }, (_, i) => `## Heading ${i}\n\nBody ${i}.`).join("\n\n"))
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <box visible={false}>
          <MarkdownSample content={content()} />
        </box>
      </ThemeProvider>
    ),
    { width: 80, height: 10 },
  )
  const find = (node: Renderable): MarkdownRenderable | undefined =>
    node instanceof MarkdownRenderable ? node : node.getChildren().map(find).find(Boolean)
  try {
    await settle(view)
    const markdown = find(view.renderer.root)!
    const children = markdown.getChildren()
    expect(children.length).toBe(160)
    for (const node of children) expect(node.onLifecyclePass).toBeNull()
    for (let i = 1; i < children.length; i += 2) expect(children[i]!.marginTop).toBe(0)
    const siblings = spyOn(markdown, "getChildren")
    for (let i = 0; i < 5; i++) await view.renderOnce()
    expect(siblings).not.toHaveBeenCalled()
    siblings.mockRestore()
    setContent("First paragraph.\n\nSecond paragraph.\n\n## New heading\n\nNew body.")
    await settle(view)
    const updated = find(view.renderer.root)!.getChildren()
    expect(updated[1]!.marginTop).toBe(1)
    expect(updated[3]!.marginTop).toBe(0)
    for (const node of updated) expect(node.onLifecyclePass).toBeNull()
  } finally {
    view.renderer.destroy()
  }
})

test("prose and code wrap only at whitespace, and frames, selections, and search keep their punctuation", async () => {
  const content = `- New test fails without the fix (\`.env.production\` value reaches the handoff) and passes with it.
- \`test/unit/security-upgrade-nudge.test.ts\`, \`test/unit/agentic-upgrade-prompts.test.ts\`, \`test/unit/prepare-latest-upgrade.test.ts\` (existing tests, unchanged behavior)
- Manually: ran \`next upgrade --agent=latest\` in a PTY with a stand-in agent on \`PATH\` that recorded its environment; before the fix it received \`.env.production\` values and \`__NEXT_PROCESSED_ENV=true\`.

\`\`\`ts
const result = await session.refresh({ force: true, generation: session.generation + 1, signal: controller.signal })
\`\`\`

${"x".repeat(100)}/tail`
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <MarkdownSample content={content} />
      </ThemeProvider>
    ),
    { width: 80, height: 24 },
  )
  try {
    await settle(view)
    const frame = view.captureCharFrame()
    const rows = frame.split("\n").map((row) => row.trimEnd())
    expect(frame).not.toMatch(/[\ufdd0-\ufdef\ufffd]/)
    expect(rows).toContain("• New test fails without the fix ( .env.production  value reaches the handoff)")
    expect(rows).toContain("•  test/unit/security-upgrade-nudge.test.ts ,")
    expect(rows).toContain("   test/unit/agentic-upgrade-prompts.test.ts ,")
    expect(rows).toContain("   PATH  that recorded its environment; before the fix it received")
    expect(rows).toContain("   .env.production  values and  __NEXT_PROCESSED_ENV=true .")
    expect(rows).toContain("  const result = await session.refresh({ force: true, generation:")
    expect(rows).toContain(`${"x".repeat(80)}`)
    expect(rows).toContain(`${"x".repeat(20)}/tail`)
    for (const row of rows) expect(row).not.toMatch(/(?:\.env\.|upgrade-|session\.|unit\/)$/)
    const prose = codeBlocks(view.renderer.root).find((block) => block.content.includes("Manually"))!
    expect(prose.plainText).toContain(".env.production")
    expect(prose.plainText).not.toMatch(/[\ufdd0-\ufdef]/)
    const code = codeBlocks(view.renderer.root).find((block) => block.content.startsWith("const result"))!
    expect(code.plainText).toBe(
      "const result = await session.refresh({ force: true, generation: session.generation + 1, signal: controller.signal })",
    )

    const first = codeBlocks(view.renderer.root).find((block) => block.content.includes("New test fails"))!
    await view.mockMouse.pressDown(first.screenX, first.screenY)
    await view.mockMouse.emitMouseEvent("drag", first.screenX + 60, first.screenY)
    expect(view.renderer.getSelection()!.getSelectedText()).toContain("the fix (.env.production value")
    await view.mockMouse.release(first.screenX + 60, first.screenY)
    view.renderer.clearSelection()

    const search = createRenderedSearch(view.renderer.root)
    const matches = search.search(".env.production")
    expect(matches).toHaveLength(2)
    search.highlight(matches[0]!.id)
    await settle(view)
    expect(view.captureCharFrame()).not.toMatch(/[\ufdd0-\ufdef\ufffd]/)
    const painted = view
      .captureSpans()
      .lines.flatMap((line) => line.spans)
      .filter((span) => span.attributes & TextAttributes.UNDERLINE)
      .map((span) => span.text)
      .join("")
    expect(painted).toBe(".env.production")
    search.dispose()
    await settle(view)
    expect(view.captureCharFrame()).toContain("( .env.production  value")
  } finally {
    view.renderer.destroy()
  }
})

test("inline code padding wraps with its code and stays out of copied text", async () => {
  const content =
    "The router (`resolve-routes.ts`) matches against the pathname as received (`/en/`), so it decides the proxy should run and invokes the render server. `handleCatchallMiddlewareRequest` then re-checks the matcher, but only against `removeTrailingSlash(parsed.pathname)` and its decoded form, i.e. `/en`."
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <MarkdownSample content={content} />
      </ThemeProvider>
    ),
    { width: 62, height: 12 },
  )
  try {
    await settle(view)
    const rows = view
      .captureCharFrame()
      .split("\n")
      .map((row) => row.trimEnd())
    expect(rows).toContain("as received ( /en/ ), so it decides the proxy should run and")
    expect(rows).toContain("invokes the render server.  handleCatchallMiddlewareRequest")
    expect(rows).toContain(" removeTrailingSlash(parsed.pathname)  and its decoded form,")
    const padded = view.captureSpans().lines.map((line) => line.spans)
    for (const spans of padded) {
      const last = spans.findLast((span) => span.text.trim())
      const trailing = spans.slice(spans.indexOf(last!) + 1)
      const background = spans.at(-1)!.bg
      expect(trailing.every((span) => span.bg.equals(background))).toBe(true)
    }
    const prose = codeBlocks(view.renderer.root).find((block) => block.content.includes("The router"))!
    const row = rows.indexOf("as received ( /en/ ), so it decides the proxy should run and")
    await view.mockMouse.doubleClick(prose.screenX + rows[row]!.indexOf("en"), prose.screenY + row)
    await view.flush()
    expect(view.renderer.getSelection()!.getSelectedText()).toBe("(/en/)")
    view.renderer.clearSelection()
    await view.mockMouse.pressDown(prose.screenX, prose.screenY)
    await view.mockMouse.emitMouseEvent("drag", prose.screenX + 40, prose.screenY)
    expect(view.renderer.getSelection()!.getSelectedText()).toBe("The router (resolve-routes.ts) matches ")
    await view.mockMouse.release(prose.screenX + 40, prose.screenY)
  } finally {
    view.renderer.destroy()
  }
})

test("inline images follow the icon style, and their marker is muted while the label stays a link", async () => {
  const content = `Before ![Screenshot](https://example.com/ui.png) after, see image: notes.

| Name | Preview |
| --- | --- |
| Button | ![Button](https://example.com/b.png) |`
  const [style, setStyle] = createSignal<IconStyle>("unicode")
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <IconProvider style={style()}>
          <MarkdownSample content={content} />
        </IconProvider>
      </ThemeProvider>
    ),
    { width: 80, height: 12 },
  )
  try {
    for (const [iconStyle, marker] of [
      ["unicode", "image: "],
      ["nerd", "\uf03e "],
      ["none", "image: "],
    ] as const) {
      setStyle(iconStyle)
      await settle(view)
      const rows = view.captureCharFrame().split("\n")
      const row = rows.findIndex((line) => line.includes("Screenshot"))
      expect(rows[row]).toContain(`Before ${marker}Screenshot after, see image: notes.`)
      expect(rows.some((line) => line.includes(`│ ${marker}Button`))).toBe(true)
      expect(view.captureCharFrame()).not.toContain("▧")
      const spans = view.captureSpans().lines[row]!.spans
      const markerSpan = spans.find((span) => span.text.startsWith(marker.trim()))!
      const author = spans.find((span) => span.text.includes("see image:"))!
      expect(markerSpan.fg.equals(author.fg)).toBe(false)
      expect(view.renderer.getLinkAt(rows[row]!.indexOf("Screenshot") + 1, row)).toBe("https://example.com/ui.png")
    }
  } finally {
    view.renderer.destroy()
  }
})

test("table cells wrap at spaces and slashes, and search and copy see the real text", async () => {
  const content =
    "| File | Notes |\n| --- | --- |\n| packages/next/src/server/lib/router-utils/setup-dev-bundler.ts | uses `.env.production` and node_modules/next/dist |\n| a.ts | e.g. foo.bar.baz(x, y) |"
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <MarkdownSample content={content} />
      </ThemeProvider>
    ),
    { width: 60, height: 20 },
  )
  try {
    await settle(view)
    const rows = view
      .captureCharFrame()
      .split("\n")
      .map((row) => row.trimEnd())
    expect(rows).toContain("│ packages/next/src/server/   │ uses .env.production and   │")
    expect(rows).toContain("│ lib/router-utils/           │ node_modules/next/dist     │")
    expect(rows).toContain("│ setup-dev-bundler.ts        │                            │")
    expect(rows.join("\n")).not.toMatch(/[\ufdd0-\ufdef]/)
    const search = createRenderedSearch(view.renderer.root)
    expect(search.search(".env.production")).toHaveLength(1)
    search.dispose()
    const y = rows.findIndex((row) => row.includes("uses"))
    const x = rows[y]!.indexOf("uses")
    await view.mockMouse.pressDown(x, y)
    await view.mockMouse.emitMouseEvent("drag", x + 25, y)
    expect(view.renderer.getSelection()!.getSelectedText()).toBe("uses .env.production and ")
    await view.mockMouse.release(x + 25, y)
  } finally {
    view.renderer.destroy()
  }
})

test("code blocks in list items leave a blank line before the next item, but not at the end of the list", async () => {
  const content =
    "1. Run:\n   ```sh\n   pnpm install\n   ```\n2. Observe `x`:\n   ```text\n   a\n   ```\n   After.\n3. Done\n   ```\n   b\n   ```\n\nNext"
  const view = await testRender(
    () => (
      <ThemeProvider name="github">
        <MarkdownSample content={content} />
      </ThemeProvider>
    ),
    { width: 40, height: 20 },
  )
  try {
    await settle(view)
    const rows = view
      .captureCharFrame()
      .split("\n")
      .map((row) => row.trimEnd())
    expect(rows.slice(0, 12)).toEqual([
      "1. Run:",
      "    pnpm install",
      "",
      "2. Observe  x :",
      "    a",
      "",
      "   After.",
      "3. Done",
      "    b",
      "",
      "Next",
      "",
    ])
  } finally {
    view.renderer.destroy()
  }
})

const redScreenshot = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAKAAAABgCAYAAACaJ3mZAAAAxUlEQVR42u3SMQ0AAAjAsPk3DQcieHrUwLKmBr4kAgbEgGBADAgGxIBgQAwIBsSAYEAMCAbEgGBADAgGxIBgQAwIBsSAYEAMCAbEgGBADAgGxIBgQAyIAYXAgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIJwFZiyO+jAElcgAAAAASUVORK5CYII=",
  "base64",
)

test("standalone Markdown images load in view, resize, and replace their linked caption while keeping the source anchor", async () => {
  const target = "https://example.com/view"
  const source = "https://raw.githubusercontent.com/owner/repo/dev/docs/ui.png"
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(redScreenshot, { headers: { "content-type": "image/png" } }),
  )
  let scroll!: ScrollBoxRenderable
  let resolveAnchor: MarkdownAnchorResolver | undefined
  const view = await testRender(
    () => (
      <scrollbox ref={(node) => (scroll = node)} width="100%" height={10} scrollY>
        <box height={25} flexShrink={0} />
        <MarkdownSample
          content={`[![Screenshot](ui.png)](${target})`}
          context={{ repositoryUrl: "https://github.com/owner/repo", ref: "dev", path: "docs/README.md" }}
          anchorRef={(resolver) => {
            resolveAnchor = resolver
          }}
        />
        <box height={25} flexShrink={0} />
      </scrollbox>
    ),
    { width: 40, height: 40, environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" } }, // The item starts on-screen but outside the scroll viewport.
  )
  const imageNodes = (node: Renderable): ImageRenderable[] => {
    return [...(node instanceof ImageRenderable ? [node] : []), ...node.getChildren().flatMap(imageNodes)]
  }
  try {
    await settle(view)
    expect(fetchImage).not.toHaveBeenCalled()
    scroll.scrollTo(25)
    await settle(view)
    expect(fetchImage.mock.calls.map(([url]) => String(url))).toEqual([source])
    const [image] = imageNodes(scroll)
    expect(image?.image?.width).toBe(160)
    const row = (await resolveAnchor?.("L1"))?.node.y
    const frame = view.captureCharFrame().split("\n")
    expect(row).toBe(image!.y)
    expect(frame.join("\n")).not.toContain("Screenshot")
    expect(image!.x).toBe(0)
    expect(frame.join("\n")).not.toContain("│")
    expect(view.renderer.getLinkAt(image!.x, image!.y)).toBeFalsy()
    const red = RGBA.fromHex("#ff0000")
    expect(view.captureSpans().lines[image!.y]?.spans.some((span) => span.fg.equals(red) || span.bg.equals(red))).toBe(true)
    expect(view.captureSpans().lines[scroll.viewport.height]?.spans.some((span) => span.fg.equals(red) || span.bg.equals(red))).toBe(false)
    const size = { width: image!.width, height: image!.height }
    expect(size.height).toBeGreaterThan(1)
    view.resize(12, 40)
    await settle(view)
    expect(image!.width).toBeLessThan(size.width)
    expect(image!.height).toBeLessThan(size.height)
    expect(fetchImage).toHaveBeenCalledTimes(1)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("unavailable images keep clickable captions and no preview space", async () => {
  const unavailable = "https://github.com/user-attachments/assets/123"
  const external = "https://example.com/image.png"
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(null, { status: 404 }),
  )
  const view = await testRender(() => <MarkdownSample content={`![](${unavailable})\n\n![External](${external})`} />, {
    width: 40,
    height: 12,
    environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" },
  })
  try {
    await settle(view)
    expect(fetchImage.mock.calls.map(([url]) => String(url))).toEqual([unavailable])
    const rows = view.captureCharFrame().split("\n")
    for (const [caption, url] of [
      ["Open image", unavailable],
      ["External", external],
    ] as const) {
      const y = rows.findIndex((line) => line.includes(caption))
      expect(rows[y]!.trim()).toBe(caption)
      expect(view.renderer.getLinkAt(rows[y]!.indexOf(caption), y)).toBe(url)
    }
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("replacing Markdown cancels an in-flight image request", async () => {
  let signal: AbortSignal | undefined
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async (_url, options) => {
      signal = options?.signal ?? undefined
      return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal?.reason), { once: true }))
    },
  )
  const [content, setContent] = createSignal("![Screenshot](https://github.com/user-attachments/assets/123)")
  const view = await testRender(() => <MarkdownSample content={content()} />, {
    width: 40,
    height: 10,
    environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" },
  })
  try {
    await settle(view)
    expect(signal?.aborted).toBe(false)
    setContent("Different document")
    await settle(view)
    expect(signal?.aborted).toBe(true)
    expect(view.captureCharFrame()).toContain("Different document")
    expect(fetchImage).toHaveBeenCalledTimes(1)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("the image preference switches live between preview and linked caption without fetching while off", async () => {
  const [enabled, setEnabled] = createSignal(false)
  const url = "https://github.com/user-attachments/assets/123"
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(redScreenshot, { headers: { "content-type": "image/png" } }),
  )
  const view = await testRender(
    () => (
      <MarkdownProvider style="rich" renderImages={enabled()}>
        <MarkdownSample content={`![Screenshot](${url})\n\n![hidden.png](hidden.png)\n\nAfter`} anchorRef={() => {}} />
      </MarkdownProvider>
    ),
    { width: 40, height: 12, environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" } },
  )
  const captionRow = () =>
    view
      .captureCharFrame()
      .split("\n")
      .findIndex((line) => line.includes("Screenshot"))
  try {
    await settle(view)
    const off = captionRow()
    expect(off).toBe(0)
    expect(
      view
        .captureCharFrame()
        .split("\n")
        .slice(0, 3)
        .map((row) => row.trimEnd()),
    ).toEqual(["Screenshot", "", "After"])
    expect(fetchImage).not.toHaveBeenCalled()
    setEnabled(true)
    await settle(view)
    expect(captionRow()).toBe(-1)
    setEnabled(false)
    await settle(view)
    expect(captionRow()).toBe(off)
    expect(view.renderer.getLinkAt(view.captureCharFrame().split("\n")[off]!.indexOf("Screenshot"), off)).toBe(url)
    expect(fetchImage).toHaveBeenCalledTimes(1)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("picture previews follow the active color mode and show only the image after loading", async () => {
  const [mode, setMode] = createSignal<"dark" | "light">("dark")
  const content = `<picture>
    <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="dark.png">
    <source media="(prefers-reduced-motion: reduce)" srcset="light.png">
    <source media="(prefers-color-scheme: dark)" srcset="animated.svg" type="image/svg+xml">
    <img src="fallback.png" alt="Screenshot">
  </picture>`
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(redScreenshot, { headers: { "content-type": "image/png" } }),
  )
  const view = await testRender(
    () => (
      <ThemeProvider name="opengh" mode={mode()}>
        <MarkdownSample content={content} context={{ repositoryUrl: "https://github.com/owner/repo", ref: "main" }} />
      </ThemeProvider>
    ),
    { width: 40, height: 12, environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" } },
  )
  try {
    for (const scheme of ["dark", "light"] as const) {
      setMode(scheme)
      await settle(view)
      expect(String(fetchImage.mock.calls.at(-1)?.[0])).toBe(`https://raw.githubusercontent.com/owner/repo/main/${scheme}.png`)
      const frame = view.captureCharFrame()
      expect(frame).not.toContain("│ image")
      expect(frame).not.toContain("Screenshot")
    }
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("standalone README screenshot fits the column in tmux without reuploading on shrink", async () => {
  const source = await Bun.file(new URL("../docs/assets/screenshot-dark.png", import.meta.url)).bytes()
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(source, { headers: { "content-type": "image/png" } }),
  )
  const [content, setContent] = createSignal("")
  const view = await testRender(() => <MarkdownSample content={content()} />, { width: 120, height: 40 })
  const packets: string[] = []
  try {
    registerTmuxImages(view.renderer, {
      disposed: false,
      write(bytes) {
        expect(bytes.length).toBeLessThan(8 * 1024 * 1024)
        packets.push(Buffer.from(bytes).toString())
        return true
      },
    })
    setContent("![Screen](https://github.com/user-attachments/assets/123)")
    await settle(view)
    const dimensions = packets[0]?.match(/s=(\d+),v=(\d+)/)
    expect(Number(dimensions?.[1])).toBeGreaterThan(960)
    expect(Number(dimensions?.[2])).toBeGreaterThan(640)
    expect(packets[0]).toContain(",c=120,r=34,")
    view.resize(40, 40)
    await settle(view)
    expect(packets.at(-1)).toContain(",c=40,r=11,")
    expect(packets.filter((packet) => packet.includes("a=t,"))).toHaveLength(1)
    expect(fetchImage).toHaveBeenCalledTimes(1)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("evicted previews keep their layout and restore from the encoded cache", async () => {
  const view = await createTestRenderer({ width: 40, height: 10, environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" } })
  const scroll = new CoreScrollBox(view.renderer, { width: 40, height: 10, scrollY: true })
  view.renderer.root.add(scroll)
  const cache = new ImageCache(160 * 96 * 4, 1024)
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(redScreenshot),
  )
  const panel = (id: string) => {
    const node = new MarkdownImagePanel(
      view.renderer,
      { width: 40, flexShrink: 0 },
      new URL(`https://github.com/user-attachments/assets/${id}`),
      () => {},
      cache,
    )
    node.add(new TextRenderable(view.renderer, { content: id, height: 1 }))
    scroll.add(node)
    return node
  }
  const loaded = (node: Renderable): boolean => node instanceof ImageRenderable || node.getChildren().some(loaded)
  try {
    const a = panel("a")
    scroll.add(new BoxRenderable(view.renderer, { height: 24, flexShrink: 0 }))
    const b = panel("b")
    scroll.add(new BoxRenderable(view.renderer, { height: 24, flexShrink: 0 }))
    await view.waitFor(() => loaded(a) && a.height > 1)
    const height = a.height,
      top = b.y
    scroll.scrollTo(top)
    await view.waitFor(() => loaded(b))
    expect(loaded(a)).toBe(false)
    expect(a.height).toBe(height)
    scroll.scrollTo(0)
    await view.waitFor(() => loaded(a))
    expect(b.y).toBe(top)
    expect(loaded(b)).toBe(false)
    expect(fetchImage).toHaveBeenCalledTimes(2)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("resize upgrades from the original once and disabling cancels a pending upgrade", async () => {
  const source = await Bun.file(new URL("../docs/assets/screenshot-dark.png", import.meta.url)).bytes()
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(source, { headers: { "content-type": "image/png" } }),
  )
  const [enabled, setEnabled] = createSignal(false)
  const view = await testRender(
    () => (
      <MarkdownProvider style="rich" renderImages={enabled()}>
        <MarkdownSample content="![Photo](https://github.com/user-attachments/assets/1)" />
      </MarkdownProvider>
    ),
    { width: 30, height: 40 },
  )
  // 20x40 px cells: the wide pane can display more actual pixels than the
  // 960px initial raster. Simulate a terminal with proportional pixel reports.
  Object.defineProperty(view.renderer, "resolution", {
    configurable: true,
    get: () => ({ width: view.renderer.width * 20, height: view.renderer.height * 40 }),
  })
  const widths: number[] = []
  registerTmuxImages(view.renderer, {
    disposed: false,
    write(bytes) {
      const w = Buffer.from(bytes)
        .toString()
        .match(/a=t,[^;]+s=(\d+),v=/)
      if (w) widths.push(Number(w[1]))
      return true
    },
  })
  try {
    setEnabled(true)
    await settle(view)
    expect(widths).toHaveLength(1)
    view.resize(120, 40)
    await settle(view)
    await Bun.sleep(220)
    await settle(view)
    expect(widths).toHaveLength(2)
    expect(widths[1]).toBeGreaterThan(widths[0]!)
    view.resize(30, 40)
    await settle(view)
    await Bun.sleep(220)
    await settle(view)
    expect(widths).toHaveLength(2)
    setEnabled(false)
    await settle(view)
    setEnabled(true)
    await settle(view)
    expect(widths).toHaveLength(3)
    view.resize(120, 40)
    await settle(view)
    setEnabled(false)
    await settle(view)
    await Bun.sleep(220)
    await settle(view)
    expect(widths).toHaveLength(3)
    expect(fetchImage).toHaveBeenCalledTimes(1)
  } finally {
    Reflect.deleteProperty(view.renderer, "resolution")
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("disabling previews aborts the active tmux probe and image download", async () => {
  const [enabled, setEnabled] = createSignal(false)
  const view = await testRender(
    () => (
      <MarkdownProvider style="rich" renderImages={enabled()}>
        <MarkdownSample content="![Photo](https://github.com/user-attachments/assets/1)" />
      </MarkdownProvider>
    ),
    { width: 40, height: 20 },
  )
  let probeSignal: AbortSignal | undefined,
    fetchSignal: AbortSignal | null | undefined,
    uploads = 0,
    polls = 0
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async (_, init) => {
      fetchSignal = init?.signal
      return new Promise((_resolve, reject) => fetchSignal?.addEventListener("abort", () => reject(Error("aborted")), { once: true }))
    },
  )
  registerTmuxImages(
    view.renderer,
    {
      disposed: false,
      write() {
        uploads++
        return true
      },
    },
    async (signal) => {
      polls++
      probeSignal = signal
      return ["client-a"]
    },
  )
  try {
    await settle(view)
    expect(polls).toBe(0)
    expect(fetchImage).not.toHaveBeenCalled()
    setEnabled(true)
    await settle(view)
    expect(fetchSignal?.aborted).toBe(false)
    setEnabled(false)
    await settle(view)
    expect(fetchSignal?.aborted).toBe(true)
    expect(probeSignal?.aborted).toBe(true)
    expect(polls).toBe(1)
    expect(uploads).toBe(0)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("an oversized header is rejected before the native decoder runs", async () => {
  const source = Buffer.from(redScreenshot)
  source.writeUInt32BE(12000, 16)
  source.writeUInt32BE(12000, 20)
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(source),
  )
  const decode = spyOn(NativeImage, "decode")
  const view = await testRender(() => <MarkdownSample content="![Screenshot](https://github.com/user-attachments/assets/1)" />, {
    width: 40,
    height: 12,
    environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" },
  })
  try {
    await settle(view)
    expect(fetchImage).toHaveBeenCalledTimes(1)
    expect(decode).not.toHaveBeenCalled()
    expect(view.captureCharFrame()).toContain("Screenshot")
  } finally {
    view.renderer.destroy()
    decode.mockRestore()
    fetchImage.mockRestore()
  }
})

test("tmux focus and new same-size clients replay images without refetching or decoding", async () => {
  const [enabled, setEnabled] = createSignal(false)
  const view = await testRender(
    () => (
      <MarkdownProvider style="rich" renderImages={enabled()}>
        <MarkdownSample content="![Photo](https://github.com/user-attachments/assets/1)" />
      </MarkdownProvider>
    ),
    { width: 40, height: 20 },
  )
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(redScreenshot),
  )
  const decode = spyOn(NativeImage, "decode")
  let clients = ["client-a"]
  const uploads: string[] = []
  registerTmuxImages(
    view.renderer,
    {
      disposed: false,
      write(bytes) {
        const packet = Buffer.from(bytes).toString()
        if (packet.includes("a=t,")) uploads.push(packet)
        return true
      },
    },
    async () => clients,
  )
  try {
    setEnabled(true)
    await settle(view)
    expect(uploads).toHaveLength(1)
    view.renderer.emit("blur")
    await settle(view)
    expect(uploads).toHaveLength(1)
    view.renderer.emit("focus")
    await settle(view)
    expect(uploads).toEqual([uploads[0]!, uploads[0]!])
    clients = ["client-a", "client-b"]
    await Bun.sleep(2100)
    await settle(view)
    expect(uploads).toEqual([uploads[0]!, uploads[0]!, uploads[0]!])
    expect(decode).toHaveBeenCalledTimes(1)
    expect(fetchImage).toHaveBeenCalledTimes(1)
  } finally {
    view.renderer.destroy()
    decode.mockRestore()
    fetchImage.mockRestore()
  }
})

test("automatic block fallback keeps the caption link without downloading the image", async () => {
  const url = "https://github.com/user-attachments/assets/123"
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockResolvedValue(
    new Response(redScreenshot),
  )
  const view = await testRender(() => <MarkdownSample content={`![Screenshot](${url})`} />, {
    width: 40,
    height: 12,
    environment: { TERM: "dumb", OPENTUI_GRAPHICS: "false", OPENTUI_IMAGE_PROTOCOL: "auto" },
  })
  try {
    await settle(view)
    expect(fetchImage).not.toHaveBeenCalled()
    const rows = view.captureCharFrame().split("\n")
    const y = rows.findIndex((row) => row.includes("Screenshot"))
    expect(view.renderer.getLinkAt(rows[y]!.indexOf("Screenshot"), y)).toBe(url)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test.each([
  ["Logo", "https://github.com/user-attachments/assets/123"],
  ["opengh", "https://raw.githubusercontent.com/owner/repo/main/docs/logo-dark-jetbrains.png"],
])("a centered heading logo (%s) scales up and is hidden when previews are off", async (alt, url) => {
  const content = `<h1><p align="center"><img src="${url}" alt="${alt}" width="128"><br>Ghostty</h1>`
  const [enabled, setEnabled] = createSignal(true)
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(redScreenshot, { headers: { "content-type": "image/png" } }),
  )
  const view = await testRender(() => <MarkdownSample content={content} renderImages={enabled()} />, {
    width: 40,
    height: 16,
    environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" },
  })
  try {
    await settle(view)
    for (const width of [40, 12, 64]) {
      view.resize(width, 16)
      await settle(view)
      const row = view
        .captureCharFrame()
        .split("\n")
        .find((row) => row.includes("Ghostty"))!
      expect(Math.abs(row.indexOf("Ghostty") - (width - 6) / 2)).toBeLessThanOrEqual(1)
      const descendants = (node: Renderable): Renderable[] => [node, ...node.getChildren().flatMap(descendants)]
      const image = descendants(view.renderer.root).find((node) => node instanceof ImageRenderable)!
      expect(image.width).toBe(Math.min(22, width))
      expect(Math.abs(image.x - (width - image.width) / 2)).toBeLessThanOrEqual(1)
    }
    expect(view.captureCharFrame()).not.toContain(alt)
    setEnabled(false)
    await settle(view)
    const frame = view.captureCharFrame()
    expect(frame).not.toContain(alt)
    expect(frame).not.toContain("Open image")
    expect(frame.split("\n")[0]!.trim()).toBe("Ghostty")
    expect(fetchImage).toHaveBeenCalledTimes(1)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("a failed logo preview leaves no placeholder or blank paragraph", async () => {
  const url = "https://raw.githubusercontent.com/owner/repo/main/logo.png"
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(null, { status: 404 }),
  )
  const view = await testRender(() => <MarkdownSample content={`Intro\n\n[![Project name](${url})](https://example.com)\n\nOutro`} />, {
    width: 40,
    height: 12,
    environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" },
  })
  try {
    await settle(view)
    expect(fetchImage.mock.calls.map(([source]) => String(source))).toEqual([url])
    expect(
      view
        .captureCharFrame()
        .split("\n")
        .slice(0, 4)
        .map((row) => row.trimEnd()),
    ).toEqual(["Intro", "", "Outro", ""])
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("a block of badges displays as one row of images and takes no space when they aren't displayed", async () => {
  const badge = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAACgAAAAQCAIAAADrtar6AAAAIElEQVR42mP4z8AwIIhh1OJRi0ctHrV41OJRi0cthiEAnnN9n7FFm5kAAAAASUVORK5CYII=",
    "base64",
  )
  const shield = "https://img.shields.io/npm/v/core?style=flat&logo=npm"
  const themed = "https://example.com/badges/built-dark.svg"
  const workflow = "https://github.com/owner/repo/actions/workflows/ci.yml/badge.svg"
  const camo = (id: string) => `https://camo.githubusercontent.com/${id}/00`
  const content = `Intro

<div align="center">
  <a href="https://npmjs.com/package/core"><img alt="npm version" src="${shield}"></a>
  <a href="https://example.com"><picture><source media="(prefers-color-scheme: dark)" srcset="${themed}"><img alt="Built with" src="https://example.com/badges/built-light.svg"></picture></a>
  <a href="https://github.com/owner/repo/actions"><img alt="CI" src="${workflow}"></a>
  <img alt="Coverage" src="https://codecov.io/unproxied.svg">
</div>

Outro`
  const proxy = spyOn(githubTransport, "text").mockResolvedValue(
    `<img src="${camo("a1")}" data-canonical-src="${shield.replace("&", "&amp;")}"><picture><source srcset="${camo("b2")}" data-canonical-src="${themed}"><img src="${camo("c3")}" data-canonical-src="https://example.com/badges/built-light.svg"></picture>`,
  )
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async (url) =>
      String(url) === workflow
        ? new Response('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="8"><rect width="20" height="8" fill="red"/></svg>', {
            headers: { "content-type": "image/svg+xml" },
          })
        : new Response(String(url) === camo("b2") ? redScreenshot : badge, { headers: { "content-type": "image/png" } }),
  )
  const [enabled, setEnabled] = createSignal(false)
  const view = await testRender(
    () => (
      <MarkdownSample
        content={content}
        renderImages={enabled()}
        context={{ repositoryUrl: "https://github.com/owner/repo", ref: "main", path: "README.md" }}
      />
    ),
    { width: 60, height: 10, environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" } },
  )
  const rows = () =>
    view
      .captureCharFrame()
      .split("\n")
      .map((row) => row.trimEnd())
  const images = (node: Renderable): ImageRenderable[] => [
    ...(node instanceof ImageRenderable ? [node] : []),
    ...node.getChildren().flatMap(images),
  ]
  try {
    await settle(view)
    expect(rows().slice(0, 4)).toEqual(["Intro", "", "Outro", ""])
    expect(fetchImage).not.toHaveBeenCalled()
    expect(proxy).not.toHaveBeenCalled()
    setEnabled(true)
    for (let pass = 0; pass < 10 && images(view.renderer.root).length < 3; pass++) await settle(view)
    const shown = images(view.renderer.root)
    expect(shown.map((image) => image.y)).toEqual([2, 2, 2])
    expect(shown[1]!.x).toBe(shown[0]!.x + shown[0]!.width + 1)
    expect(shown[2]!.x).toBe(shown[1]!.x + shown[1]!.width + 1)
    expect(Math.abs((shown[0]!.x + shown[2]!.x + shown[2]!.width) / 2 - 30)).toBeLessThanOrEqual(2)
    expect(rows().slice(0, 5)).toEqual(["Intro", "", expect.stringMatching(/^ +[█▀▄]+ [█▀▄]+ [█▀▄]+$/), "", "Outro"])
    expect(view.renderer.getLinkAt(shown[0]!.x, 2)).toBeFalsy()
    expect(shown.map((image) => [image.width, image.height])).toEqual([
      [4, 1],
      [3, 1],
      [4, 1],
    ])
    const firstBadge = shown[0]!.image!.raw()
    expect(firstBadge.height).toBe(20)
    expect(firstBadge.data[3]).toBe(0)
    expect(firstBadge.data[2 * firstBadge.width * 4 + 3]).toBe(255)
    // An SVG keeps the pixels it was rasterized with, so the terminal doesn't enlarge a nominal-size copy.
    expect(shown.map((image) => image.image?.width)).toEqual([40, 160, 40])
    // Only GitHub's own hosts are contacted; the badge without a proxy is skipped.
    expect(fetchImage.mock.calls.map(([url]) => String(url)).sort()).toEqual([camo("a1"), camo("b2"), workflow].sort())
    expect(proxy).toHaveBeenCalledTimes(1)
    view.resize(10, 10)
    await settle(view)
    expect(shown.map((image) => image.width)).toEqual([4, 3, 4])
    expect(shown[2]!.y).toBe(shown[0]!.y + 1)
    setEnabled(false)
    await settle(view)
    expect(rows().slice(0, 4)).toEqual(["Intro", "", "Outro", ""])
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
    proxy.mockRestore()
  }
})

test("standalone images inherit HTML alignment after wrapper removal without centering ordinary images", async () => {
  const url = "https://github.com/user-attachments/assets/123"
  const img = `<img src="${url}" alt="Diagram" width="128">`
  const [content, setContent] = createSignal("")
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async () => new Response(redScreenshot, { headers: { "content-type": "image/png" } }),
  )
  const view = await testRender(() => <MarkdownSample content={content()} />, {
    width: 60,
    height: 16,
    environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" },
  })
  const descendants = (node: Renderable): Renderable[] => [node, ...node.getChildren().flatMap(descendants)]
  try {
    for (const [html, centered] of [
      [`<div align="center">${img}</div>`, true],
      [`<center><a href="https://example.com/"><picture>${img}</picture></a></center>`, true],
      [`<div style="text-align: center"><p>${img}</p></div>`, true],
      [img.replace("<img ", '<img align="center" '), true],
      [`<p align="center">${img.replace("<img ", '<img style="text-align: left" ')}</p>`, false],
      [`<center><div align="left">${img}</div></center>`, false],
      [img, false],
    ] as const) {
      setContent(html)
      await settle(view)
      const image = descendants(view.renderer.root).find((node) => node instanceof ImageRenderable)!
      expect(image?.width).toBe(16)
      expect(Math.abs(image.x - (view.renderer.width - image.width) / 2) <= 1).toBe(centered)
    }
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("a failed image download is retried instead of leaving the placeholder for good", async () => {
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch")
    .mockImplementationOnce(async () => new Response(null, { status: 503 }))
    .mockImplementation(async () => new Response(redScreenshot, { headers: { "content-type": "image/png" } }))
  const view = await testRender(() => <MarkdownSample content="![Screenshot](https://github.com/user-attachments/assets/123)" />, {
    width: 40,
    height: 12,
    environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" },
  })
  try {
    await settle(view)
    expect(view.captureCharFrame()).toContain("Screenshot")
    expect(fetchImage).toHaveBeenCalledTimes(1)
    await Bun.sleep(1100)
    await settle(view)
    expect(view.captureCharFrame()).not.toContain("Screenshot")
    expect(fetchImage).toHaveBeenCalledTimes(2)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
  }
})

test("an image GitHub refuses anonymously loads through the repository's signed URL", async () => {
  const raw = "https://raw.githubusercontent.com/owner/repo/dev/docs/ui.png"
  const sign = spyOn(githubTransport, "text").mockResolvedValue(`${raw}?token=secret\n`)
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch").mockImplementation(
    async (url) =>
      String(url).includes("token=")
        ? new Response(redScreenshot, { headers: { "content-type": "image/png" } })
        : new Response(null, { status: 404 }),
  )
  const [repo, setRepo] = createSignal("owner/repo")
  const view = await testRender(
    () => (
      <MarkdownSample
        content={`![Screenshot](${raw})`}
        context={{ repositoryUrl: `https://github.com/${repo()}`, ref: "dev", path: "docs/README.md" }}
      />
    ),
    { width: 40, height: 12, environment: { OPENTUI_IMAGE_PROTOCOL: "blocks" } },
  )
  try {
    const displayed = (node: Renderable): boolean => node instanceof ImageRenderable || node.getChildren().some(displayed)
    for (let pass = 0; pass < 10 && !displayed(view.renderer.root); pass++) await settle(view)
    expect(view.captureCharFrame()).not.toContain("Screenshot")
    expect(fetchImage.mock.calls.map(([url]) => String(url))).toEqual([raw, `${raw}?token=secret`])
    expect(sign.mock.calls.map(([endpoint]) => endpoint)).toEqual(["repos/owner/repo/contents/docs/ui.png?ref=dev"])
    setRepo("other/repo")
    await settle(view)
    expect(displayed(view.renderer.root)).toBe(false)
    expect(view.captureCharFrame()).toContain("Screenshot")
    await Bun.sleep(1100)
    await settle(view)
    expect(fetchImage.mock.calls.map(([url]) => String(url))).toEqual([raw, `${raw}?token=secret`, raw])
    expect(sign).toHaveBeenCalledTimes(1)
  } finally {
    view.renderer.destroy()
    fetchImage.mockRestore()
    sign.mockRestore()
  }
})
