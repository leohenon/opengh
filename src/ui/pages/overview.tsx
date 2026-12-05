import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js"
import { defaultConfig, type PageWidth, type DetailsPlacement } from "../../config"
import type { Repo } from "../../models"
import type { RepositoryDocumentState, ResourceState } from "../../repository-state"
import { ResourceStateView } from "../components/resource-state"
import { count } from "../format"
import { detailContentWidth } from "../detail-layout"
import { GitHubMarkdown } from "../components/github-markdown"
import { createReactiveMarkdownStyle } from "../markdown-style"
import { useTheme } from "../theme"
import { useIcons } from "../icon-style"
import { iconPrefix } from "../icons"
import { createScrollbarVisibility } from "../scrollbar-visibility"
import type { MarkdownAnchorRequest, MarkdownAnchorResolver } from "../markdown-anchors"

function extractAboutContent(value: string) {
  const urls: string[] = []
  const description = value
    .replace(/https?:\/\/[^\s]+/g, (match) => {
      const url = match.replace(/[),.;!?]+$/, "")
      if (url) urls.push(url)
      return match.slice(url.length)
    })
    .replace(/\s+([,.;!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .trim()
  return { description, urls }
}

function displayUrl(value: string) {
  return value.replace(/^https?:\/\//, "").replace(/\/$/, "")
}

// Auto shows About only when the terminal leaves room beside the document.
const ABOUT_SIDEBAR_MIN_WIDTH = 100
export type AboutSidebar = "auto" | "show" | "hide"
export const aboutSidebarVisible = (mode: AboutSidebar, width: number) =>
  mode === "show" || (mode === "auto" && width >= ABOUT_SIDEBAR_MIN_WIDTH)

function InlineAbout(props: { repo: Repo; interactive?: boolean }) {
  const { colors } = useTheme()
  const icons = useIcons()
  const about = createMemo(() => extractAboutContent(props.repo.description))
  return (
    <box
      id="overview-inline-about"
      width="100%"
      minWidth={0}
      flexShrink={0}
      paddingBottom={1}
      marginBottom={1}
      border={["bottom"]}
      borderColor={colors.border}
      flexDirection="column"
    >
      <text width="100%" flexShrink={0} fg={colors.text}>
        {about().description}
      </text>
      <For each={about().urls}>
        {(url) => (
          <text width="100%" flexShrink={0} fg={colors.blue}>
            <Show when={props.interactive !== false} fallback={displayUrl(url)}>
              <a href={url}>{displayUrl(url)}</a>
            </Show>
          </text>
        )}
      </For>
      <Show when={props.repo.parentRepository}>
        <text width="100%" flexShrink={0} fg={colors.muted}>
          Forked from{" "}
          <span style={{ fg: colors.blue }}>
            <Show when={props.interactive !== false} fallback={props.repo.parentRepository}>
              <a href={new URL(`/${props.repo.parentRepository}`, props.repo.url).href}>{props.repo.parentRepository}</a>
            </Show>
          </span>
        </text>
      </Show>
      <text width="100%" flexShrink={0} marginTop={1} fg={colors.muted}>
        {iconPrefix(icons().repository.star)}
        {count(props.repo.stars)} stars{" · "}
        {iconPrefix(icons().repository.fork)}
        {count(props.repo.forks)} forks{" · "}
        {iconPrefix(icons().repository.watching)}
        {count(props.repo.watchers)} watching
        <Show when={props.repo.language && props.repo.language !== "Unknown"}>
          {" · "}
          <span style={{ fg: colors.blue }}>{props.repo.language}</span>
        </Show>
        <Show when={props.repo.license && props.repo.license !== "None"}>
          {" · "}
          {props.repo.license}
        </Show>
      </text>
    </box>
  )
}

export function OverviewScreen(props: {
  repo: Repo
  documents: ResourceState<RepositoryDocumentState[]>
  linkedDocuments?: RepositoryDocumentState[]
  currentDocument?: string
  documentAnchor?: MarkdownAnchorRequest
  interactive?: boolean
  showScrollbar: boolean
  aboutSidebar: AboutSidebar
  embedded?: boolean
  inlineAbout?: boolean
  pageWidth?: PageWidth
  detailsPlacement?: DetailsPlacement
  scrollRef: (value: ScrollBoxRenderable | undefined) => void
}) {
  const dimensions = useTerminalDimensions()
  const centered = () => (props.pageWidth ?? defaultConfig.pageWidth) === "centered"
  const { colors, theme } = useTheme()
  const icons = useIcons()
  const bindScrollbar = createScrollbarVisibility(() => props.showScrollbar)
  const repo = () => props.repo
  const about = createMemo(() => extractAboutContent(repo().description))
  const documents = () => props.documents.value ?? []
  const document = () =>
    documents().find((item) => item.id === props.currentDocument) ??
    props.linkedDocuments?.find((item) => item.id === props.currentDocument) ??
    documents()[0]
  // Refresh replaces metadata/resource objects even when the document is unchanged.
  // Only semantic Markdown inputs should invalidate its rendered blocks.
  const markdownContext = createMemo(
    () => {
      const source = document()
      return source
        ? {
            repositoryUrl: new URL(`/${source.repository}`, repo().url).href.replace(/\/$/, ""),
            ref: source.ref,
            path: source.path,
          }
        : undefined
    },
    undefined,
    {
      equals: (previous, next) =>
        previous?.repositoryUrl === next?.repositoryUrl && previous?.ref === next?.ref && previous?.path === next?.path,
    },
  )
  const plainDocument = createMemo(
    () =>
      /(?:^|\/)(?:licen[sc]e|copying|unlicense)(?:$|[._-])/i.test(document()?.path ?? "") &&
      !/\.(?:md|markdown|mdown|mkd)$/i.test(document()?.path ?? ""),
  )
  const documentResource = createMemo<ResourceState<string>>(() => document()?.resource ?? { status: "loading", phase: "load" })
  const documentContent = createMemo(() => documentResource().value ?? "")
  // One view spans the document list and the selected document, so the spinner never remounts between them.
  const viewResource = createMemo<ResourceState<unknown>>(() =>
    props.documents.value === undefined ? props.documents : document() ? documentResource() : { status: "ready", value: null },
  )
  const showAbout = () => (props.inlineAbout ? props.aboutSidebar !== "hide" : aboutSidebarVisible(props.aboutSidebar, dimensions().width))
  const inlineAbout = () => props.inlineAbout || props.detailsPlacement === "inline" || dimensions().width < ABOUT_SIDEBAR_MIN_WIDTH
  const showAboutSidebar = () => showAbout() && !inlineAbout()
  const markdownStyle = createReactiveMarkdownStyle(colors, theme)

  let scroll: ScrollBoxRenderable | undefined
  onCleanup(() => {
    scroll = undefined
    props.scrollRef(undefined)
  })
  const [resolveAnchor, setResolveAnchor] = createSignal<MarkdownAnchorResolver>()
  createEffect(
    on(
      () => [props.documentAnchor, resolveAnchor(), document()?.id] as const,
      ([request, resolve, documentId]) => {
        if (!request || !resolve || request.document !== documentId) return
        let cancelled = false
        onCleanup(() => {
          cancelled = true
        })
        void resolve(request.fragment)
          .then((target) => {
            if (cancelled || !scroll || !target || target.node.isDestroyed || props.interactive === false) return
            scroll.scrollTo(Math.max(0, scroll.scrollTop + target.node.y + target.row - scroll.viewport.y))
          })
          .catch(() => {})
      },
    ),
  )

  return (
    <box
      flexGrow={1}
      minHeight={0}
      flexDirection="row"
      gap={2}
      paddingBottom={1}
      paddingLeft={2}
      paddingRight={2}
      backgroundColor={colors.canvas}
    >
      <scrollbox
        id="overview-document-scroll"
        focusable={false}
        onMouseScroll={(event) => event.stopPropagation()}
        ref={(value) => {
          scroll = value
          bindScrollbar(value)
          props.scrollRef(value)
        }}
        flexGrow={1}
        minWidth={0}
        minHeight={0}
        backgroundColor={colors.canvas}
        contentOptions={{
          paddingX: 2,
          paddingTop: 1,
          paddingBottom: 1,
          alignItems: centered() ? "center" : "stretch",
        }}
        scrollY
      >
        <box width="100%" maxWidth={detailContentWidth(props.pageWidth)} minWidth={0} flexGrow={1} flexShrink={0} flexDirection="column">
          <Show when={showAbout() && inlineAbout()}>
            <InlineAbout repo={repo()} interactive={props.interactive} />
          </Show>
          <ResourceStateView resource={viewResource()}>
            {() => (
              <Show
                when={document()}
                fallback={
                  <Show when={!props.embedded}>
                    <box flexGrow={1} alignItems="center" justifyContent="center">
                      <text fg={colors.muted}>No repository documentation.</text>
                    </box>
                  </Show>
                }
              >
                {(_) => (
                  <GitHubMarkdown
                    content={documentContent()}
                    anchorRef={(resolve) => {
                      setResolveAnchor(() => resolve)
                    }}
                    syntaxStyle={markdownStyle()}
                    context={markdownContext()}
                    plainText={plainDocument()}
                  />
                )}
              </Show>
            )}
          </ResourceStateView>
        </box>
      </scrollbox>

      <Show when={showAboutSidebar()}>
        <box id="overview-about-sidebar" width={32} flexShrink={0} minHeight={0} flexDirection="column">
          <box height={1} flexShrink={0} flexDirection="row" alignItems="center" paddingLeft={2} paddingRight={2}>
            <text fg={colors.text} attributes={TextAttributes.BOLD}>
              About
            </text>
          </box>
          <box height={1} flexShrink={0} border={["bottom"]} borderColor={colors.border} />
          <box flexGrow={1} minHeight={0} flexDirection="column" paddingTop={1} paddingBottom={1} paddingLeft={2} paddingRight={2}>
            <Show when={repo().parentRepository}>
              <text height={1} flexShrink={0} fg={colors.muted}>
                Forked from
              </text>
              <text flexShrink={0} fg={theme.markdownLink} wrapMode="word">
                <Show when={props.interactive !== false} fallback={repo().parentRepository}>
                  <a href={new URL(`/${repo().parentRepository}`, repo().url).href}>{repo().parentRepository}</a>
                </Show>
              </text>
              <box height={1} flexShrink={0} />
            </Show>
            <text flexShrink={0} fg={colors.text} wrapMode="word">
              {about().description}
            </text>
            <Show when={about().urls.length > 0}>
              <box height={1} flexShrink={0} />
              <For each={about().urls}>
                {(url) => (
                  <text height={1} flexShrink={0} wrapMode="none" truncate fg={theme.markdownLink}>
                    <Show when={props.interactive !== false} fallback={displayUrl(url)}>
                      <a href={url}>{displayUrl(url)}</a>
                    </Show>
                  </text>
                )}
              </For>
            </Show>
            <box height={1} flexShrink={0} />
            <text height={1} flexShrink={0} fg={colors.muted}>
              Language
            </text>
            <text height={1} flexShrink={0} fg={colors.blue}>
              {repo().language}
            </text>
            <box height={1} flexShrink={0} />
            <box height={1} flexShrink={0} flexDirection="row">
              <text width={icons().repository.star ? 2 : 0} fg={colors.muted}>
                {icons().repository.star}
              </text>
              <text fg={colors.text}>{count(repo().stars)} stars</text>
            </box>
            <box height={1} flexShrink={0} flexDirection="row">
              <text width={icons().repository.fork ? 2 : 0} fg={colors.muted}>
                {icons().repository.fork}
              </text>
              <text fg={colors.text}>{count(repo().forks)} forks</text>
            </box>
            <box height={1} flexShrink={0} flexDirection="row">
              <text width={icons().repository.watching ? 2 : 0} fg={colors.muted}>
                {icons().repository.watching}
              </text>
              <text fg={colors.text}>{count(repo().watchers)} watching</text>
            </box>
            <box height={1} flexShrink={0} />
            <text height={1} flexShrink={0} fg={colors.muted}>
              License
            </text>
            <text height={1} flexShrink={0} fg={colors.text}>
              {repo().license}
            </text>
          </box>
        </box>
      </Show>
    </box>
  )
}
