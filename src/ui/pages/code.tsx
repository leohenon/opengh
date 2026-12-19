import {
  CodeRenderable,
  LineNumberRenderable,
  StyledText,
  TextAttributes,
  TextRenderable,
  fg,
  type TextChunk,
  type TextBufferRenderable,
  type BoxRenderable,
  type MouseEvent,
  type ScrollBoxRenderable,
} from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { batch, createEffect, createMemo, createSignal, Match, on, onCleanup, Show, Switch, useContext, type JSX } from "solid-js"
import { visibleTree, type TreeEntry, type CodeExplorerState } from "../../code-explorer"
import type { PageWidth } from "../../config"
import { ReadingColumn } from "../components/reading-column"
import type { CodePreview } from "../../github/code"
import type { Repo } from "../../models"
import { BranchButton } from "../components/branch-button"
import { GitHubMarkdown } from "../components/github-markdown"
import { ListLine } from "../components/list-line"
import { ResourceStateView } from "../components/resource-state"
import { PaneVisible } from "../components/retained-pane"
import { SearchSurface } from "../components/search-surface"
import { SelectableList } from "../components/selectable-list"
import { fitMiddle, fitText } from "../format"
import { useIcons } from "../icon-style"
import { iconPrefix } from "../icons"
import { useKeyActions } from "../keybindings"
import { createReactiveMarkdownStyle } from "../markdown-style"
import { mouseClick } from "../mouse"
import { createScrollbarVisibility } from "../scrollbar-visibility"
import { useStatusPrompt } from "../status-prompt"
import { useTheme } from "../theme"

const previewText = (value: CodePreview) => (value.kind === "text" ? value.text : "")
const previewReason = (value: CodePreview) => (value.kind === "unsupported" ? value.reason : "Preview unavailable")

const displayName = (name: string) => name.replace(/[\x00-\x1f\x7f-\x9f]/g, "�")
const languages: ReadonlyMap<string, string> = new Map([
  [".bashrc", "bash"],
  [".bash_profile", "bash"],
  [".bash_logout", "bash"],
  [".babelrc", "json"],
  [".gitignore", "gitignore"],
  ["js", "javascript"],
  ["mjs", "javascript"],
  ["cjs", "javascript"],
  ["jsx", "javascript"],
  ["ts", "typescript"],
  ["tsx", "tsx"],
  ["json", "json"],
  ["sh", "bash"],
  ["bash", "bash"],
  ["py", "python"],
  ["rs", "rust"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
  ["diff", "diff"],
  ["patch", "diff"],
])

function ignorePatterns(content: string, muted: string, accent: string) {
  const chunks: TextChunk[] = []
  let start = 0
  for (const match of content.matchAll(/^#[^\n]*|^!/gm)) {
    if (start < match.index) chunks.push({ __isChunk: true, text: content.slice(start, match.index) })
    chunks.push(fg(match[0] === "!" ? accent : muted)(match[0]))
    start = match.index + match[0].length
  }
  if (!chunks.length) return content
  chunks.push({ __isChunk: true, text: content.slice(start) })
  return new StyledText(chunks)
}

function SourcePreview(props: {
  path: string
  content: string
  wrap: boolean
  active: boolean
  onToggleWrap: () => void
  sourceRef: (value?: TextBufferRenderable) => void
}) {
  const renderer = useRenderer()
  const { colors, theme } = useTheme()
  const style = createReactiveMarkdownStyle(colors, theme)
  const [host, setHost] = createSignal<BoxRenderable>()
  createEffect(
    on(host, (parent) => {
      if (!parent) return
      const suffix = props.path.lastIndexOf(".")
      const filetype =
        suffix === 0 ? languages.get(props.path) : suffix > 0 ? languages.get(props.path.slice(suffix + 1).toLowerCase()) : undefined
      const options = { fg: colors.text, wrapMode: "char", width: "100%" } as const
      const code =
        filetype === "gitignore"
          ? new TextRenderable(renderer, options)
          : new CodeRenderable(renderer, { ...options, content: props.content, filetype, syntaxStyle: style(), drawUnstyledText: true })
      const lines = new LineNumberRenderable(renderer, {
        target: code,
        width: "100%",
        minWidth: 3,
        paddingRight: 1,
        fg: colors.muted,
        bg: colors.canvas,
      })
      parent.add(lines)
      props.sourceRef(code)
      useKeyActions({ "code.toggleWrap": props.onToggleWrap }, { when: () => props.active })
      createEffect(() => {
        if (props.wrap) code.scrollX = 0
        code.wrapMode = props.wrap ? "char" : "none"
      })
      createEffect(() => {
        if (code instanceof CodeRenderable) code.syntaxStyle = style()
        else code.content = ignorePatterns(props.content, colors.muted, colors.blue)
        code.fg = colors.text
        lines.fg = colors.muted
        lines.bg = colors.canvas
      })
      onCleanup(() => {
        props.sourceRef(undefined)
        if (!lines.isDestroyed) lines.destroyRecursively()
      })
    }),
  )
  return <box ref={(value) => setHost(value)} width="100%" flexShrink={0} />
}

export function CodeScreen(props: {
  renderMarkdown: boolean
  pageWidth: PageWidth
  sharedReadme: boolean
  overview: JSX.Element
  state: CodeExplorerState
  repo: Repo
  branch: string
  interactive: boolean
  wide: boolean
  showFiles: boolean
  filesFocused: boolean
  onFocus: (pane: "files" | "preview") => void
  canOpenBranches: boolean
  showScrollbar: boolean
  onOpenBranches: () => void
  onOpen: (entry: TreeEntry) => void
  onSelect: (entry: TreeEntry) => void
  onBack: () => void
  onOpenGitHub?: (entry?: TreeEntry) => void
  onCopyUrl?: (entry?: TreeEntry) => void
}) {
  const { colors, theme } = useTheme()
  const icons = useIcons()
  const markdownStyle = createReactiveMarkdownStyle(colors, theme)
  const [wrap, setWrap] = createSignal(true)
  const paneVisible = useContext(PaneVisible)
  const directory = createMemo(() => props.state.directory.value)
  const expanded = createMemo(() => props.state.expanded)
  const entries = createMemo(() => visibleTree(directory()?.entries ?? [], expanded()))
  const file = createMemo(() => props.state.file)
  const ref = createMemo(() => props.state.snapshot?.commit)
  const [query, setQuery] = createSignal("")
  const [editingFilter, setEditingFilter] = createSignal(false)
  const needle = createMemo(() => query().trim().toLowerCase())
  const matches = createMemo(() => (needle() ? entries().filter((entry) => entry.path.toLowerCase().includes(needle())) : entries()))
  const selectedName = () => {
    const name = props.state.selected
    return !needle() || matches().some((entry) => entry.path === name) ? name : matches()[0]?.path
  }
  const [branchSelected, setBranchSelected] = createSignal(false)
  const branchActive = () => props.filesFocused && props.canOpenBranches && branchSelected()
  const filesActive = () => props.interactive && props.filesFocused
  const previewActive = () => props.interactive && !props.filesFocused
  const previewVisible = () => props.wide || !props.filesFocused
  createEffect(() => {
    if (!props.filesFocused || !props.canOpenBranches) setBranchSelected(false)
  })
  useKeyActions(
    {
      "navigation.up": () => {
        if (!branchActive() && selectedName() !== matches()[0]?.path && matches().length) return false
        setBranchSelected(true)
      },
      "navigation.down": () => {
        if (!branchActive()) return false
        const first = matches()[0]
        if (first) {
          props.onSelect(first)
          setBranchSelected(false)
        }
      },
      "navigation.activate": () => {
        if (!branchActive()) return false
        props.onOpenBranches()
      },
    },
    { when: () => filesActive() && props.canOpenBranches && !editingFilter(), priority: 2 },
  )
  let originalSelection: string | undefined
  const resetFilter = (restore: boolean) =>
    batch(() => {
      const original = restore && entries().find((entry) => entry.path === originalSelection)
      originalSelection = undefined
      setEditingFilter(false)
      setQuery("")
      if (original) props.onSelect(original)
    })
  const directoryKey = createMemo(() => JSON.stringify([props.repo.id, props.branch]))
  createEffect(on(directoryKey, () => resetFilter(false), { defer: true }))
  const prompt = useStatusPrompt()
  createEffect(() => {
    if (props.interactive && editingFilter() && prompt)
      onCleanup(
        prompt.open({
          id: "code-file-filter",
          prefix: "filter:",
          placeholder: "type to filter the file tree",
          value: query,
          onInput: setQuery,
          detail: () => (needle() ? `${matches().length}/${entries().length}` : ""),
        }),
      )
  })
  const finishFilter = () => (needle() ? setEditingFilter(false) : resetFilter(true))
  useKeyActions(
    {
      "code.filterFiles": () => {
        if (!needle()) originalSelection = props.state.selected ?? entries()[0]?.path
        props.onFocus("files")
        setBranchSelected(false)
        setEditingFilter(true)
      },
      "navigation.back": () => {
        if (!needle()) return false
        resetFilter(true)
      },
    },
    { when: () => props.interactive },
  )
  useKeyActions(
    {
      "dialog.close": () => resetFilter(true),
      "input.submit": finishFilter,
      "dialog.nextField": finishFilter,
      "dialog.previousField": finishFilter,
    },
    { when: () => props.interactive && editingFilter(), modal: true, priority: 50 },
  )
  const path = () => file()?.entry.path ?? ""
  const renderMarkdown = () => props.renderMarkdown && /\.(md|markdown|mdown|mkd)$/i.test(path())
  const label = (entry: TreeEntry) => {
    const subtree = expanded().get(entry.path)
    const prefix = entry.kind === "directory" ? (subtree ? "▾ " : "▸ ") : iconPrefix(icons().file(entry.name))
    const suffix =
      subtree?.status === "loading"
        ? " (…)"
        : subtree?.status === "error"
          ? ` (${displayName(subtree.message)}; Enter to retry)`
          : subtree?.value?.truncated
            ? " (partial)"
            : subtree && !subtree.value?.entries.length
              ? " (empty)"
              : ""
    const name = displayName(needle() ? entry.path : entry.name)
    return `${needle() ? "" : "  ".repeat(entry.depth)}${prefix}${name}${entry.kind === "directory" ? "/" : ""}${suffix}`
  }
  const markdownContext = createMemo(() => ({ repositoryUrl: props.repo.url, ref: ref(), path: path() }))
  const truncated = () => props.state.directory.value?.truncated === true
  const bindScrollbar = createScrollbarVisibility(() => props.showScrollbar)
  let scroll: ScrollBoxRenderable | undefined
  let source: TextBufferRenderable | undefined
  const previewWheel = (event: MouseEvent) => {
    if (!props.interactive || !event.scroll) return
    props.onFocus("preview")
    const { direction, delta } = event.scroll
    const sideways = direction === "left" || direction === "right"
    if (!source || (!sideways && !event.modifiers.shift)) return
    // Consume the gesture before the scrollbox turns a shifted wheel into a vertical scroll.
    event.stopPropagation()
    if (wrap()) return
    // CodeRenderable already handles horizontal events that land directly on text.
    if (!sideways || event.target !== source) {
      const sign = direction === "left" || direction === "up" ? -1 : 1
      source.scrollX += sign * Math.max(1, Math.round(delta * 4))
    }
  }
  const move = (direction: number, fraction?: number) => {
    if (!scroll || scroll.isDestroyed) return false
    scroll.scrollBy(direction * (fraction ? Math.max(1, Math.floor(scroll.viewport.height * fraction)) : 1))
  }
  const pan = (delta: number) => {
    if (!source || wrap() || source.maxScrollX <= 0) return false
    source.scrollX = Math.max(0, Math.min(source.maxScrollX, source.scrollX + delta))
    return true
  }
  const panOrFocus = (delta: number, pane: "files" | "preview") => {
    if (previewActive() && pan(delta)) return
    if (props.wide && !props.showFiles) return false
    props.onFocus(pane)
  }
  useKeyActions(
    {
      "code.panLeft": () => panOrFocus(-4, "files"),
      "code.panRight": () => panOrFocus(4, "preview"),
    },
    { when: () => props.interactive },
  )
  useKeyActions(
    {
      "navigation.up": () => move(-1),
      "navigation.down": () => move(1),
      "navigation.halfPageUp": () => move(-1, 0.5),
      "navigation.halfPageDown": () => move(1, 0.5),
      "navigation.pageUp": () => move(-1, 1),
      "navigation.pageDown": () => move(1, 1),
      "navigation.first": () => {
        if (!scroll || scroll.isDestroyed) return false
        scroll.scrollTo(0)
      },
      "navigation.last": () => {
        if (!scroll || scroll.isDestroyed) return false
        scroll.scrollTo(Math.max(0, scroll.scrollHeight - scroll.viewport.height))
      },
    },
    { when: () => previewActive() && !!file() && !props.sharedReadme },
  )

  const PathHeader = () => (
    <>
      <box flexDirection="row" height={1} flexShrink={0} minWidth={0} paddingX={1}>
        <box
          minWidth={0}
          maxWidth="100%"
          width={Bun.stringWidth(displayName(path())) + 3}
          {...mouseClick(props.onBack, () => props.interactive, path)}
        >
          <ListLine fg={colors.text} attributes={TextAttributes.BOLD}>
            {(width) => (
              <>
                <span style={{ fg: colors.blue }}>‹ </span>
                {fitMiddle(`/${displayName(path())}`, Math.max(0, width - 2))}
              </>
            )}
          </ListLine>
        </box>
      </box>
      <box height={1} flexShrink={0} border={["bottom"]} borderColor={colors.border} />
    </>
  )
  return (
    <box flexDirection="row" paddingX={2} flexGrow={1} minHeight={0} minWidth={0} backgroundColor={colors.canvas}>
      <box
        visible={props.showFiles}
        id="code-directory"
        width={props.wide ? "30%" : "100%"}
        maxWidth={props.wide ? 32 : undefined}
        minWidth={0}
        minHeight={0}
        flexShrink={0}
        flexDirection="column"
      >
        <box height={1} flexShrink={0} flexDirection="row" backgroundColor={branchActive() ? colors.panelHover : colors.canvas}>
          <text width={2} fg={colors.blue}>
            {branchActive() ? "▌" : " "}
          </text>
          <BranchButton
            id="code-branch-dropdown"
            branch={props.branch}
            enabled={props.canOpenBranches}
            interactive={props.interactive}
            onOpen={props.onOpenBranches}
          />
          <Show when={needle()}>
            <text fg={colors.muted} flexShrink={0}>
              {" "}
              filter: {matches().length}/{entries().length}
            </text>
          </Show>
        </box>
        <ResourceStateView resource={props.state.directory} loadingLabel="Loading files…">
          {() => (
            <>
              <PaneVisible.Provider value={() => paneVisible() && props.showFiles}>
                <SelectableList
                  windowed
                  items={matches()}
                  itemKey={(entry) => entry.path}
                  selectedItemKey={selectedName()}
                  resetKey={directoryKey()}
                  rowHeight={1}
                  active={filesActive() && !branchActive()}
                  searchActive={filesActive()}
                  hideSelection={branchActive()}
                  dimSelection={!props.filesFocused}
                  onMouseFocus={() => {
                    setBranchSelected(false)
                    props.onFocus("files")
                  }}
                  mouseActive={props.interactive}
                  showScrollbar={props.showScrollbar}
                  empty={needle() ? "No matching files." : truncated() ? "No files returned" : "No files"}
                  onSelect={(entry) => {
                    setBranchSelected(false)
                    props.onSelect(entry)
                  }}
                  onActivate={(entry) => {
                    if (entry.kind === "directory") resetFilter(false)
                    props.onOpen(entry)
                  }}
                  onOpenInBrowser={props.onOpenGitHub}
                  onCopy={props.onCopyUrl}
                >
                  {(entry, active) => (
                    <box flexGrow={1} flexBasis={0} minWidth={0}>
                      <ListLine
                        fg={entry().kind === "directory" ? colors.blue : colors.text}
                        attributes={active() ? TextAttributes.BOLD : TextAttributes.NONE}
                      >
                        {(width) => fitText(label(entry()), width)}
                      </ListLine>
                    </box>
                  )}
                </SelectableList>
              </PaneVisible.Provider>
              <Show when={truncated()}>
                <text height={1} flexShrink={0} fg={colors.muted}>
                  Showing a partial file list.
                </text>
              </Show>
            </>
          )}
        </ResourceStateView>
      </box>
      <Show when={!file() || props.sharedReadme}>
        <box
          id="code-overview"
          visible={previewVisible()}
          flexGrow={1}
          minWidth={0}
          minHeight={0}
          flexDirection="column"
          border={props.wide && props.showFiles ? ["left"] : []}
          borderColor={colors.border}
          onMouseDown={() => {
            if (props.interactive) props.onFocus("preview")
          }}
        >
          <Show when={props.sharedReadme}>
            <PathHeader />
          </Show>
          <SearchSurface active={previewVisible()} searchActive={previewActive()} searchId="code-overview">
            {props.overview}
          </SearchSurface>
        </box>
      </Show>
      <Show when={!props.sharedReadme && file()?.entry} keyed>
        {(entry) => (
          <box
            id="code-preview"
            visible={previewVisible()}
            onMouseDown={() => {
              if (props.interactive) props.onFocus("preview")
            }}
            flexGrow={1}
            minHeight={0}
            minWidth={0}
            flexDirection="column"
            border={props.wide && props.showFiles ? ["left"] : []}
            borderColor={colors.border}
          >
            <PathHeader />
            <ResourceStateView resource={file()!.resource} loadingLabel="Loading file…">
              {(preview) => (
                <Switch>
                  <Match when={preview().kind === "unsupported" && preview()}>
                    {(value) => (
                      <box flexGrow={1} justifyContent="center" alignItems="center" flexDirection="column">
                        <text fg={colors.muted}>{previewReason(value())}</text>
                        <Show when={props.onOpenGitHub}>
                          <text
                            fg={colors.blue}
                            {...mouseClick(
                              () => props.onOpenGitHub?.(),
                              () => props.interactive,
                            )}
                          >
                            Open on GitHub
                          </text>
                        </Show>
                      </box>
                    )}
                  </Match>
                  <Match when={preview().kind === "text" && preview()}>
                    {(value) => (
                      <SearchSurface active={previewVisible()} searchActive={previewActive()} searchId="code-file">
                        <scrollbox
                          ref={(value) => {
                            scroll = value
                            bindScrollbar(value)
                          }}
                          marginX={renderMarkdown() ? 2 : 0}
                          viewportOptions={{ onMouseScroll: previewWheel }}
                          focusable={false}
                          onMouseScroll={(event) => {
                            if (props.interactive) props.onFocus("preview")
                            event.stopPropagation()
                          }}
                          flexGrow={1}
                          minWidth={0}
                          minHeight={0}
                          scrollY
                          contentOptions={{ paddingX: renderMarkdown() ? 2 : 1, alignItems: "stretch" }}
                        >
                          <Show
                            when={renderMarkdown()}
                            fallback={
                              <SourcePreview
                                path={entry.name}
                                content={previewText(value())}
                                sourceRef={(value) => (source = value)}
                                wrap={wrap()}
                                active={previewActive()}
                                onToggleWrap={() => setWrap((enabled) => !enabled)}
                              />
                            }
                          >
                            <ReadingColumn id="file-reading-column" pageWidth={props.pageWidth}>
                              <GitHubMarkdown content={previewText(value())} syntaxStyle={markdownStyle()} context={markdownContext()} />
                            </ReadingColumn>
                          </Show>
                        </scrollbox>
                      </SearchSurface>
                    )}
                  </Match>
                </Switch>
              )}
            </ResourceStateView>
          </box>
        )}
      </Show>
    </box>
  )
}
