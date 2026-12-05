import {
  CodeRenderable,
  LineNumberRenderable,
  TextAttributes,
  type BoxRenderable,
  type MouseEvent,
  type ScrollBoxRenderable,
} from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { batch, createEffect, createMemo, createSignal, Match, on, onCleanup, Show, Switch, type JSX } from "solid-js"
import type { CodeExplorerState } from "../../code-explorer"
import type { CodeEntry, CodePreview } from "../../github/code"
import type { Repo } from "../../models"
import { BranchButton } from "../components/branch-button"
import { GitHubMarkdown } from "../components/github-markdown"
import { ListLine } from "../components/list-line"
import { PageShell } from "../components/page-shell"
import { ResourceStateView } from "../components/resource-state"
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

function SourcePreview(props: {
  path: string
  content: string
  wrap: boolean
  active: boolean
  onToggleWrap: () => void
  sourceRef: (value?: CodeRenderable) => void
}) {
  const renderer = useRenderer()
  const { colors, theme } = useTheme()
  const style = createReactiveMarkdownStyle(colors, theme)
  const [host, setHost] = createSignal<BoxRenderable>()
  createEffect(
    on(host, (parent) => {
      if (!parent) return
      const code = new CodeRenderable(renderer, {
        content: props.content,
        filetype: languages.get(props.path.split(".").at(-1)?.toLowerCase() ?? ""),
        fg: colors.text,
        syntaxStyle: style(),
        drawUnstyledText: true,
        wrapMode: "char",
        width: "100%",
      })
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
        code.syntaxStyle = style()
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
  onOpen: (entry: CodeEntry) => void
  onSelect: (entry: CodeEntry) => void
  onBack: () => void
  onOpenGitHub?: (entry?: CodeEntry) => void
  onCopyUrl?: (entry?: CodeEntry) => void
}) {
  const { colors, theme } = useTheme()
  const icons = useIcons()
  const markdownStyle = createReactiveMarkdownStyle(colors, theme)
  const [wrap, setWrap] = createSignal(true)
  const entries = createMemo(() => props.state.directory.value?.entries ?? [])
  const file = () => props.state.file
  const folder = () => props.state.folders.at(-1)
  const [query, setQuery] = createSignal("")
  const [editingFilter, setEditingFilter] = createSignal(false)
  const needle = createMemo(() => query().trim().toLowerCase())
  const matches = createMemo(() => (needle() ? entries().filter((entry) => entry.name.toLowerCase().includes(needle())) : entries()))
  const selectedName = () => {
    const name = folder()?.selected
    return !needle() || matches().some((entry) => entry.name === name) ? name : matches()[0]?.name
  }
  let originalSelection: string | undefined
  const resetFilter = (restore: boolean) =>
    batch(() => {
      const original = restore && entries().find((entry) => entry.name === originalSelection)
      originalSelection = undefined
      setEditingFilter(false)
      setQuery("")
      if (original) props.onSelect(original)
    })
  const directoryKey = createMemo(() => JSON.stringify([props.repo.id, props.branch, props.state.folders.map((item) => item.name)]))
  createEffect(on(directoryKey, () => resetFilter(false), { defer: true }))
  const prompt = useStatusPrompt()
  createEffect(() => {
    if (props.interactive && editingFilter() && prompt)
      onCleanup(
        prompt.open({
          id: "code-file-filter",
          prefix: "filter:",
          placeholder: "type to filter this directory",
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
        if (!needle()) originalSelection = folder()?.selected ?? entries()[0]?.name
        props.onFocus("files")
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
  const path = createMemo(() =>
    [...props.state.folders.slice(1).map((segment) => segment.name), ...(file() ? [file()!.entry.name] : [])].join("/"),
  )
  const markdownContext = createMemo(() => ({ repositoryUrl: props.repo.url, ref: props.state.snapshot?.commit, path: path() }))
  const rootOverview = () => !file() && props.state.folders.length <= 1
  const truncated = () => props.state.directory.value?.truncated === true
  const bindScrollbar = createScrollbarVisibility(() => props.showScrollbar)
  let scroll: ScrollBoxRenderable | undefined
  let source: CodeRenderable | undefined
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
  useKeyActions(
    {
      // Claim pan keys even when there is no overflow so they never fall through to tab navigation.
      "code.panLeft": () => {
        if (source && !wrap()) source.scrollX = Math.max(0, source.scrollX - 4)
      },
      "code.panRight": () => {
        if (source && !wrap()) source.scrollX = Math.min(source.maxScrollX, source.scrollX + 4)
      },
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
    { when: () => props.interactive && !props.filesFocused && !!file() },
  )

  return (
    <PageShell
      header={
        <box flexDirection="row" alignItems="center" flexGrow={1} minWidth={0} gap={2}>
          <BranchButton
            id="code-branch-dropdown"
            branch={props.branch}
            enabled={props.canOpenBranches}
            interactive={props.interactive}
            onOpen={props.onOpenBranches}
          />
          <Show when={needle()}>
            <text fg={colors.muted} flexShrink={0}>
              filter: {matches().length}/{entries().length}
            </text>
          </Show>
          <Show when={path()}>
            <box flexDirection="row" flexGrow={2} flexBasis={0} minWidth={0}>
              <text fg={colors.blue} flexShrink={0} {...mouseClick(props.onBack, () => props.interactive)}>
                ‹{" "}
              </text>
              <ListLine fg={colors.text} attributes={TextAttributes.BOLD}>
                {(width) => fitMiddle(`/${displayName(path())}`, width)}
              </ListLine>
            </box>
          </Show>
        </box>
      }
    >
      <box flexDirection="row" flexGrow={1} minHeight={0} minWidth={0}>
        <box
          visible={props.showFiles}
          id="code-directory"
          width={props.wide && (file() || rootOverview()) ? 32 : "100%"}
          minWidth={0}
          minHeight={0}
          flexShrink={0}
          flexDirection="column"
        >
          <ResourceStateView resource={props.state.directory} loadingLabel="Loading files…">
            {() => (
              <>
                <SelectableList
                  items={matches()}
                  itemKey={(entry) => entry.name}
                  selectedItemKey={selectedName()}
                  resetKey={folder()?.sha}
                  rowHeight={1}
                  active={props.interactive && props.filesFocused}
                  dimSelection={!props.filesFocused}
                  onMouseFocus={() => props.onFocus("files")}
                  mouseActive={props.interactive}
                  showScrollbar={props.showScrollbar}
                  empty={needle() ? "No matching files." : truncated() ? "No files returned" : "No files"}
                  onSelect={props.onSelect}
                  onActivate={props.onOpen}
                  onOpenInBrowser={props.onOpenGitHub}
                  onCopy={props.onCopyUrl}
                >
                  {(entry, active) => (
                    <box flexGrow={1} flexBasis={0} minWidth={0}>
                      <ListLine
                        fg={entry().kind === "directory" ? colors.blue : colors.text}
                        attributes={active() ? TextAttributes.BOLD : TextAttributes.NONE}
                      >
                        {(width) =>
                          fitText(
                            `${iconPrefix(entry().kind === "directory" ? icons().navigation.code : icons().file)}${displayName(entry().name)}${entry().kind === "directory" ? "/" : ""}`,
                            width,
                          )
                        }
                      </ListLine>
                    </box>
                  )}
                </SelectableList>
                <Show when={truncated()}>
                  <text height={1} flexShrink={0} fg={colors.muted}>
                    Showing a partial file list.
                  </text>
                </Show>
              </>
            )}
          </ResourceStateView>
        </box>
        <Show when={rootOverview()}>
          <box
            id="code-overview"
            visible={props.wide || !props.filesFocused}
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
            {props.overview}
          </box>
        </Show>
        <Show when={file()?.entry} keyed>
          {(entry) => (
            <box
              id="code-preview"
              visible={props.wide || !props.filesFocused}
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
                        <scrollbox
                          ref={(value) => {
                            scroll = value
                            bindScrollbar(value)
                          }}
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
                          contentOptions={{ paddingX: 1, alignItems: "stretch" }}
                        >
                          <Show
                            when={/\.(md|markdown|mdown|mkd)$/i.test(path())}
                            fallback={
                              <SourcePreview
                                path={entry.name}
                                content={previewText(value())}
                                sourceRef={(value) => (source = value)}
                                wrap={wrap()}
                                active={props.interactive && !props.filesFocused}
                                onToggleWrap={() => setWrap((enabled) => !enabled)}
                              />
                            }
                          >
                            <GitHubMarkdown content={previewText(value())} syntaxStyle={markdownStyle()} context={markdownContext()} />
                          </Show>
                        </scrollbox>
                      )}
                    </Match>
                  </Switch>
                )}
              </ResourceStateView>
            </box>
          )}
        </Show>
      </box>
    </PageShell>
  )
}
