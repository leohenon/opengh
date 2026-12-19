import {
  BoxRenderable,
  CodeRenderable,
  MarkdownRenderable,
  measureEditText,
  StyledText,
  TextRenderable,
  TextTableRenderable,
  Yoga,
  type BoxOptions,
  type MarkdownOptions,
  type Renderable,
  type SyntaxStyle,
} from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createMemo, onCleanup, onMount, Show } from "solid-js"
import {
  centeredBlockMarker,
  isBadgeImage,
  assertGitHubMarkdownSource,
  gitHubMarkdownFallback,
  normalizeGitHubMarkdown,
  type GitHubMarkdownContext,
} from "../github-markdown"
import { compactLinkChunks, compactMarkdownLinks } from "../markdown-links"
import { fitImageFilename, imageFilename, imageWidthHint } from "../markdown-images"
import "../markdown-parsers"
import { useTheme } from "../theme"
import { useMarkdownImages, useMarkdownPreference } from "../markdown-preferences"
import { documentImageProxies } from "../../github/document-image-proxies"
import { repositoryImageSigner } from "../../github/private-image"
import { markdownImageURL } from "../markdown-image-source"
import { useHyperlinkMouse } from "../hyperlinks"
import { useIcons } from "../icon-style"
import { imageMarker } from "../icons"
import { wrapAtWhitespace, wrapTableAtWhitespace } from "../whitespace-wrap"
import { LinkedText } from "./linked-text"
import { MarkdownImagePanel } from "./markdown-image-panel"
import {
  anchorMarkers,
  stripAnchorMarkers,
  anchorVisualRow,
  tableAnchorRow,
  sourceLineAnchor,
  type MarkdownCodeSource,
  type MarkdownSourceMap,
  type MarkdownRenderedAnchor,
  type MarkdownAnchorResolver,
} from "../markdown-anchors"

const spacedBlocks = new Set(["code", "table", "blockquote"])

// One prose renderer for repository documents, issue descriptions, and comments.
export function GitHubMarkdown(props: {
  content: string
  syntaxStyle: SyntaxStyle
  preserveImages?: boolean
  renderImages?: boolean
  lineBreaks?: "all" | "unwrapped"
  codePanels?: boolean
  backgroundColor?: string
  context?: GitHubMarkdownContext
  plainText?: boolean
  anchorRef?: (resolver: MarkdownAnchorResolver | undefined) => void
}) {
  const renderer = useRenderer()
  const links = useHyperlinkMouse()
  const { colors, theme, mode } = useTheme()
  const preference = useMarkdownPreference()
  const images = useMarkdownImages()
  const icons = useIcons()
  const minimal = () => preference() === "minimal"
  const proxies = createMemo(() => documentImageProxies(props.context))
  const repositoryUrl = createMemo(() => props.context?.repositoryUrl)
  const documentRef = createMemo(() => props.context?.ref)
  const signer = createMemo(() => repositoryImageSigner(repositoryUrl(), documentRef()))
  const colorScheme = createMemo(mode)
  const prepared = createMemo(() => {
    try {
      // Bound input before allocating a source map, including plain-text documents.
      assertGitHubMarkdownSource(props.content)
      const sourceMap: MarkdownSourceMap | undefined = props.anchorRef
        ? { lineCount: props.content.split(/\r\n?|\n/).length, code: [] }
        : undefined
      return {
        sourceMap,
        markdown: !props.plainText,
        content: props.plainText
          ? props.content
          : normalizeGitHubMarkdown(props.content, {
              preserveImages: props.preserveImages,
              colorScheme: colorScheme(),
              lineBreaks: props.lineBreaks,
              codePanels: props.codePanels,
              context: props.context,
              anchors: !!props.anchorRef,
              layoutHints: true,
              sourceMap,
            }),
      }
    } catch (error) {
      return { sourceMap: undefined, content: gitHubMarkdownFallback(props.content, error), markdown: false }
    }
  })
  const content = () => prepared().content
  const markdownContent = createMemo(() => (prepared().markdown ? content() : undefined))
  let markdown: MarkdownRenderable | undefined
  let plain: TextRenderable | undefined
  const codeNodes = (node: Renderable | undefined = markdown): CodeRenderable[] =>
    node && !node.isDestroyed
      ? [
          ...(node instanceof CodeRenderable && !node.conceal && !node.isDestroyed ? [node] : []),
          ...node.getChildren().flatMap((child) => codeNodes(child)),
        ]
      : []
  let targets = new Map<string, MarkdownRenderedAnchor>()
  let prose = new Set<CodeRenderable>()
  let disposed = false
  const resolveAnchor: MarkdownAnchorResolver = async (fragment) => {
    const document = prepared()
    // The first render starts highlighting. Reading its promises earlier can miss anchor registration.
    await renderer.idle()
    if (disposed || document !== prepared()) return
    await Promise.all([...prose, ...codeNodes()].filter((node) => !node.isDestroyed).map((node) => node.highlightingDone))
    await renderer.idle()
    if (disposed || document !== prepared()) return
    const rawId = fragment.replace(/^#/, "")
    let id: string
    try {
      id = decodeURIComponent(rawId)
    } catch {
      return
    }
    const sourceMap = prepared().sourceMap
    const range = id.match(/^L([1-9]\d*)(?:-L([1-9]\d*))?$/i)
    let target: MarkdownRenderedAnchor | undefined
    if (range && sourceMap) {
      const first = Number(range[1])
      const last = Number(range[2] ?? range[1])
      if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last < first) return
      let line = Math.min(first, sourceMap.lineCount)
      if (props.plainText && plain) target = { node: plain, position: { line: line - 1, column: 0 } }
      else {
        const available = [
          ...new Set([
            ...[...targets.keys()].flatMap((key) => /^opengh-source-L([1-9]\d*)$/.exec(key)?.slice(1).map(Number) ?? []),
            ...sourceMap.code.flatMap((code) => [code.start, code.end]),
          ]),
        ].sort((left, right) => left - right)
        let code = sourceMap.code.find((code) => line >= code.start && line <= code.end)
        if (!code && !targets.has(sourceLineAnchor(line))) {
          line = available.find((candidate) => candidate >= line) ?? available.at(-1) ?? line
          code = sourceMap.code.find((code) => line >= code.start && line <= code.end)
        }
        if (code) {
          const sameCode = (entry: MarkdownCodeSource) => entry.content === code!.content
          const occurrence = sourceMap.code.filter(sameCode).indexOf(code)
          const node = codeNodes().filter((node) => node.content.replace(/\n+$/, "") === code!.content)[occurrence]
          if (node)
            target = {
              node,
              position: { line: Math.max(0, Math.min(line - code.bodyStart, node.content.split("\n").length - 1)), column: 0 },
            }
        } else target = targets.get(sourceLineAnchor(line))
      }
    } else {
      target = targets.get(rawId) ?? targets.get(id) ?? targets.get(id.replace(/^user-content-/, "")) ?? targets.get(`user-content-${id}`)
      if (!target && sourceMap) {
        const code = sourceMap.code.find((code) => code.anchors.includes(id))
        if (code) {
          const occurrence = sourceMap.code.filter((entry) => entry.content === code.content).indexOf(code)
          const node = codeNodes().filter((node) => node.content.replace(/\n+$/, "") === code.content)[occurrence]
          if (node) target = { node, position: { line: 0, column: 0 } }
        }
      }
    }
    if (!target || target.node.isDestroyed) return
    let row = 0
    if ((target.node instanceof CodeRenderable || target.node instanceof TextRenderable) && target.position)
      row = anchorVisualRow(target.node.lineInfo, target.position)
    if (target.node instanceof TextTableRenderable && target.cell && target.position) {
      const cellRow = tableAnchorRow(target.node, target.cell, target.position)
      if (cellRow === undefined) return
      row = cellRow
    }
    return { node: target.node, row }
  }
  onMount(() => props.anchorRef?.(resolveAnchor))
  onCleanup(() => {
    disposed = true
    props.anchorRef?.(undefined)
  })
  const tableOptions = createMemo<MarkdownOptions["tableOptions"]>(() => ({
    style: minimal() ? "columns" : "grid",
    widthMode: "full",
    columnFitter: "balanced",
    wrapMode: "word",
    cellPaddingX: 1,
    borderColor: colors.border,
  }))
  const renderNode = createMemo<MarkdownOptions["renderNode"]>(() => {
    markdownContent()
    targets = new Map<string, MarkdownRenderedAnchor>()
    prose = new Set<CodeRenderable>()
    const anchorTargets = targets
    const proseNodes = prose
    const simple = minimal()
    const renderImages = images() && props.renderImages !== false
    const resolveProxy = renderImages ? proxies() : undefined
    const sign = signer()
    const scheme = colorScheme()
    const marker = imageMarker(icons())
    const background = colors.panel
    const canvas = props.backgroundColor ?? colors.canvas
    const muted = colors.muted
    const foreground = colors.text
    const codePadding = simple || renderer.width < 80 ? 1 : 2
    const panels = props.codePanels !== false
    const syntaxStyle = props.syntaxStyle
    const border = colors.border
    const yellow = theme.markdownWarning ?? colors.yellow
    const red = theme.markdownError ?? colors.red
    const green = theme.markdownSuccess ?? colors.green
    const blue = theme.markdownInfo ?? colors.blue
    const tables = tableOptions()
    const codePanels = new WeakSet<Renderable>()
    const headings = new WeakSet<Renderable>()
    const paragraphs = new WeakSet<Renderable>()
    const codePanel = (source: CodeRenderable, language = source.filetype ?? "text") => {
      const short = !source.content.trimEnd().includes("\n")
      const parent = source.parent
      const index = parent?.getChildren().indexOf(source)
      const panel = new BoxRenderable(renderer, {
        width: "100%",
        minWidth: 0,
        flexShrink: 0,
        flexDirection: "column",
        paddingX: codePadding,
        paddingY: simple || short ? 0 : 1,
        backgroundColor: background,
      })
      // Preserve authored margins, including percentages and auto, before reparenting.
      for (const [edge, property] of [
        [Yoga.Edge.Top, "marginTop"],
        [Yoga.Edge.Right, "marginRight"],
        [Yoga.Edge.Bottom, "marginBottom"],
        [Yoga.Edge.Left, "marginLeft"],
      ] as const) {
        const margin = source.getMargin(edge)
        panel[property] =
          margin.unit === Yoga.Unit.Auto
            ? "auto"
            : margin.unit === Yoga.Unit.Percent
              ? `${margin.value}%`
              : margin.unit === Yoga.Unit.Point
                ? margin.value
                : 0
      }
      source.marginTop = 0
      source.marginRight = 0
      source.marginBottom = 0
      source.marginLeft = 0
      panel.onSizeChange = () => {
        const padding = simple || panel.width < 80 ? 1 : 2
        if (panel.paddingLeft !== padding) {
          panel.paddingLeft = padding
          panel.paddingRight = padding
        }
      }
      source.syntaxStyle = syntaxStyle
      source.bg = background
      source.fg = foreground
      source.wrapMode = "word"
      wrapAtWhitespace(renderer, source)
      if (!simple && !short)
        panel.add(
          new TextRenderable(renderer, {
            content: language.trim().split(/\s+/)[0] || "text",
            height: 1,
            fg: muted,
            bg: background,
          }),
        )
      // Keep the native source, including its plain-code content and concealment.
      panel.add(source)
      if (parent) parent.add(panel, index)
      codePanels.add(panel)
      return panel
    }
    const quoteColor = (text: string) => {
      const alert = stripAnchorMarkers(text)
        .trimStart()
        .match(/^\*\*(Note|Tip|Important|Warning|Caution)\*\*(?:\s|$)/)?.[1]
      return alert === "Warning"
        ? yellow
        : alert === "Caution"
          ? red
          : alert === "Tip"
            ? green
            : alert === "Important"
              ? colors.purple
              : alert
                ? blue
                : border
    }
    const quoteContent = (text: string) =>
      new MarkdownRenderable(renderer, {
        content: text,
        syntaxStyle,
        fg: foreground,
        bg: canvas,
        conceal: true,
        renderNode: renderBlock,
        internalBlockMode: "top-level",
        tableOptions: tables,
        width: "100%",
        minWidth: 0,
        flexShrink: 0,
      })
    const decorateProse = (node: Renderable, list = false) => {
      // Nested Markdown owns its own decorated blocks. Never revisit inserted panels.
      if (codePanels.has(node) || node instanceof MarkdownRenderable) return
      if (node instanceof CodeRenderable) {
        node.syntaxStyle = syntaxStyle
        wrapAtWhitespace(renderer, node)
        if (node.filetype === "markdown" && node.conceal) {
          proseNodes.add(node)
          compactMarkdownLinks(node, {
            padInlineCode: !simple,
            imageMarker: marker,
            onAnchors: (positions) => {
              for (const [id, target] of anchorTargets) if (target.node === node) anchorTargets.delete(id)
              for (const [id, position] of positions) anchorTargets.set(id, { node, position })
            },
          })
        } else if (panels && node.parent) {
          codePanel(node)
          return
        }
      }
      if (node instanceof BoxRenderable) {
        const children = node.getChildren()
        const source = children[0]
        // Native list blockquotes contain one markdown CodeRenderable, not blocks.
        if (children.length === 1 && source instanceof CodeRenderable && source.baseHighlight === "markup.quote") {
          const text = source.content
          if (simple) node.border = []
          else node.borderColor = quoteColor(text)
          source.destroyRecursively()
          node.add(quoteContent(text))
          return
        }
      }
      if (node instanceof TextTableRenderable)
        node.content = wrapTableAtWhitespace(
          renderer,
          node,
          node.content.map((row, rowIndex) =>
            row.map((cell, column) =>
              cell
                ? compactLinkChunks(cell, {
                    imageMarker: marker,
                    linkColor: syntaxStyle.mergeStyles("markup.link").fg,
                    onAnchor: (id, position) => anchorTargets.set(id, { node, position, cell: { row: rowIndex, column } }),
                  })
                : cell,
            ),
          ),
        )
      if (list && node instanceof TextRenderable && node.chunks.length === 1) {
        const marker = node.chunks[0]!.text
        if (/^\s*[-*+]\s$/.test(marker)) {
          node.content = marker.replace(/[-*+](?=\s$)/, "•")
          node.fg = muted
        }
      }
      for (const child of [...node.getChildren()]) decorateProse(child, list)
    }
    const renderBlock: NonNullable<MarkdownOptions["renderNode"]> = (token, context) => {
      let block: Renderable | null
      const centered = (token.type === "heading" || token.type === "paragraph") && token.raw.includes(centeredBlockMarker)
      const markers = anchorMarkers(token.raw)
      if (markers.length && !stripAnchorMarkers(token.raw).trim()) {
        const marker = new BoxRenderable(renderer, { width: "100%", height: 0, flexShrink: 0 })
        for (const { id } of markers) anchorTargets.set(id, { node: marker })
        return marker
      }
      const meaningful = (tokens: (typeof token)[] | undefined) =>
        tokens?.filter((child) => child.type !== "text" || stripAnchorMarkers(child.raw).trim())
      const inline = token.type === "paragraph" ? meaningful(token.tokens) : undefined
      const only = inline?.length === 1 ? inline[0] : undefined
      const link = only?.type === "link" ? only : undefined
      const nested = meaningful(link?.tokens)
      const candidate = link ? (nested?.length === 1 ? nested[0] : undefined) : only
      const image = candidate?.type === "image" ? candidate : undefined
      const images = inline?.flatMap((child) => (child.type === "image" ? [child] : []))
      const badges =
        images?.length &&
        images.length === inline!.filter((child) => child.type !== "br").length &&
        (images.length > 1 || isBadgeImage(images[0]!.href, images[0]!.text))
          ? images
          : undefined
      if (badges) {
        // A badge is an image or nothing: the row takes no space until one is displayed.
        const row = new BoxRenderable(renderer, {
          width: "100%",
          height: 0,
          flexShrink: 0,
          flexDirection: "row",
          flexWrap: "wrap",
          columnGap: 1,
          justifyContent: centered ? "center" : "flex-start",
        })
        const shown = new Set<Renderable>()
        for (const badge of renderImages ? badges : []) {
          const url = markdownImageURL(badge.href) ?? (resolveProxy && ((signal: AbortSignal) => resolveProxy(badge.href, signal)))
          if (!url) continue
          const panel: MarkdownImagePanel = new MarkdownImagePanel(
            renderer,
            { minWidth: 1, minHeight: 1, flexShrink: 0 },
            url,
            (displayed) => (displayed ? shown.add(panel) : shown.delete(panel)),
            undefined,
            scheme,
            isBadgeImage(badge.href, badge.text) ? "badge" : "inline",
            imageWidthHint(badge.text),
            sign,
          )
          row.add(panel)
        }
        // Core resets block margins, so cancel the gap to the next block on every pass while hidden.
        row.onLifecyclePass = () => {
          const height = shown.size ? "auto" : 0
          const margin = shown.size ? 0 : -1
          if (row.height !== height) row.height = height
          if (row.parent && row.parent.marginBottom !== margin) row.parent.marginBottom = margin
        }
        for (const { id } of markers) anchorTargets.set(id, { node: row })
        block = row
      } else if (image) {
        const options: BoxOptions = {
          width: "100%",
          minWidth: 0,
          flexShrink: 0,
          flexDirection: "column",
          ...(centered ? { alignItems: "center" } : { border: ["left"], borderColor: border, paddingLeft: 1 }),
        }
        const direct = renderImages ? markdownImageURL(image.href) : undefined
        const url =
          direct ??
          (resolveProxy && /^https:\/\/[^?#]+\.svg(?:[?#]|$)/i.test(image.href)
            ? (signal: AbortSignal) => resolveProxy(image.href, signal)
            : undefined)
        const description = stripAnchorMarkers(image.text).trim()
        const logo = /\b(?:logo|logotype|wordmark)\b/i.test(`${imageFilename(image.href).replaceAll("_", "-")} ${description}`)
        const filename = image.title || "open image"
        const linked = (text: string) => new StyledText([{ __isChunk: true, text, link: { url: link?.href ?? image.href } }])
        const caption = new TextRenderable(renderer, {
          content: linked(description || filename),
          textAlign: centered ? "center" : "left",
          fg: foreground,
          wrapMode: description ? "word" : "none",
          width: "100%",
          minWidth: 0,
          flexShrink: 0,
          ...(!description ? { height: 1 } : {}),
        })
        const label = new TextRenderable(renderer, { content: "image", fg: muted, height: 1 })
        const panel: BoxRenderable = url
          ? new MarkdownImagePanel(
              renderer,
              options,
              url,
              (shown) => {
                label.visible = !shown
                caption.visible = !shown
                if (centered) return
                panel.border = shown ? false : ["left"]
                panel.paddingLeft = shown ? 0 : 1
              },
              undefined,
              scheme,
              logo ? "logo" : "image",
              imageWidthHint(image.text),
              sign,
            )
          : new BoxRenderable(renderer, options)
        panel.add(label)
        if (!description)
          panel.onSizeChange = () => {
            caption.content = linked(
              fitImageFilename(filename, Math.max(0, panel.width - 2), (text) =>
                measureEditText(text, { widthMethod: renderer.widthMethod }),
              ),
            )
          }
        if (description) wrapAtWhitespace(renderer, caption)
        panel.add(caption)
        for (const { id } of markers) anchorTargets.set(id, { node: panel })
        block = panel
      } else if (token.type === "blockquote") {
        const quote = new BoxRenderable(renderer, {
          width: "100%",
          minWidth: 0,
          flexShrink: 0,
          flexDirection: "column",
          border: simple ? [] : ["left"],
          borderColor: quoteColor(token.text),
          paddingLeft: 1,
        })
        quote.add(quoteContent(token.text))
        block = quote
      } else {
        block = context.defaultRender()
      }
      if (!block) return undefined
      if (centered && (block instanceof CodeRenderable || block instanceof TextRenderable)) {
        block.width = "100%"
        block.textAlign = "center"
      }
      if (token.type === "list") {
        // Core 0.6.6 skips checkbox tokens and always draws a normal list marker.
        const decorateTasks = (list: Extract<typeof token, { type: "list" }>, node: Renderable, followed = false): void => {
          list.items.forEach((item, index) => {
            const row = node.getChildren()[index]
            if (!row) return
            const [marker, content] = row.getChildren()
            if (typeof item.checked === "boolean" && marker instanceof TextRenderable) {
              const scope = item.checked ? "markup.list.checked" : "markup.list.unchecked"
              const style = syntaxStyle.mergeStyles(scope)
              marker.content = item.checked ? "☑ " : "☐ "
              marker.fg = style.fg ?? foreground
              marker.attributes = style.attributes
            }
            const children = item.tokens.filter((child) => child.type !== "checkbox" && child.type !== "space")
            children.forEach((child, childIndex) => {
              const nested = content?.getChildren()[childIndex]
              const more = followed || index < list.items.length - 1 || childIndex < children.length - 1
              if (child.type === "list" && nested) decorateTasks(child as Extract<typeof child, { type: "list" }>, nested, more)
              if (spacedBlocks.has(child.type) && nested && more) nested.marginBottom = 1
            })
          })
        }
        decorateTasks(token as Extract<typeof token, { type: "list" }>, block)
      }
      if (token.type === "heading" && block instanceof CodeRenderable) block.baseHighlight = `markup.heading.${token.depth}`
      block.marginTop = 0
      block.marginBottom = 0
      if (token.type === "code" && block instanceof CodeRenderable) {
        if (panels) block = codePanel(block, token.lang ?? "text")
        else wrapAtWhitespace(renderer, block)
      }
      // Do not interpret markdown-language fence contents as prose.
      if (token.type !== "code") decorateProse(block, token.type === "list")
      const section = token.type === "heading" && token.depth === 1
      const wrapper = new BoxRenderable(renderer, {
        width: "100%",
        minWidth: 0,
        flexShrink: 0,
        flexDirection: "column",
        marginTop: 0,
        ...(section && !simple ? { border: ["bottom"], borderColor: border } : {}),
      })
      if (token.type === "heading") headings.add(wrapper)
      if (token.type === "paragraph" && !badges) {
        paragraphs.add(wrapper)
        wrapper.onLifecyclePass = () => {
          // Core applies margins after renderNode. Settle the whole parent once,
          // then unregister every paragraph hook (including hidden paragraphs).
          // A content/style change replaces renderNode and recreates these blocks.
          if (!wrapper.parent) return
          let previous: Renderable | undefined
          for (const sibling of wrapper.parent.getChildren()) {
            if (paragraphs.has(sibling)) {
              if (previous && headings.has(previous)) sibling.marginTop = 0
              sibling.onLifecyclePass = null
            }
            previous = sibling
          }
        }
      }
      wrapper.add(block)
      return wrapper
    }
    return renderBlock
  })

  return (
    <Show
      when={prepared().markdown}
      fallback={
        <text
          ref={(value) => {
            plain = value
            wrapAtWhitespace(renderer, value)
          }}
          {...links}
          fg={colors.text}
          bg={props.backgroundColor ?? colors.canvas}
          wrapMode="word"
          width="100%"
          minWidth={0}
          flexShrink={0}
        >
          <LinkedText text={content()} repositoryUrl={props.context?.repositoryUrl} />
        </text>
      }
    >
      <markdown
        ref={(value) => {
          markdown = value
        }}
        {...links}
        content={content()}
        syntaxStyle={props.syntaxStyle}
        fg={colors.text}
        bg={props.backgroundColor ?? colors.canvas}
        conceal
        renderNode={renderNode()}
        // In our pinned OpenTUI version, this also preserves custom nodes on style refresh.
        internalBlockMode="top-level"
        tableOptions={tableOptions()}
        width="100%"
        minWidth={0}
        flexShrink={0}
      />
    </Show>
  )
}
