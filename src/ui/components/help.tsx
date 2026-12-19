import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, For, Show, type JSX } from "solid-js"
import type { UpdateNotice } from "../../update-check"
import { parseKey, type KeyAction } from "../../keybindings"
import { useKeyActions, useKeybindings } from "../keybindings"
import type { Page } from "../../navigation"
import { useTheme } from "../theme"
import { Popup } from "./popup"

type ShortcutEntry = { actions: KeyAction[]; description: string }
// Paging keys everyone expects (PgUp/PgDn, Space) only add noise next to the letter bindings.
const obviousKey = (key: string) => ["pageup", "pagedown", "space"].includes(parseKey(key).name)
const entry = (action: KeyAction | KeyAction[], description: string): ShortcutEntry => ({
  actions: typeof action === "string" ? [action] : action,
  description,
})

const navigationShortcuts: ShortcutEntry[] = [
  entry(["navigation.up", "navigation.down"], "move / scroll"),
  entry(["navigation.halfPageUp", "navigation.halfPageDown"], "half-page up / down"),
  entry(["navigation.pageUp", "navigation.pageDown"], "page up / down"),
  entry(["navigation.first", "navigation.last"], "jump to top / bottom"),
]
const searchShortcuts: ShortcutEntry[] = [
  entry("search.start", "search current page / pane"),
  entry(["search.next", "search.previous"], "next / previous search match"),
]
const applicationShortcuts: ShortcutEntry[] = [
  entry("global.help", "toggle help"),
  entry("global.switchRepository", "switch repository"),
  entry("global.settings", "settings"),
  entry("global.reloadConfig", "reload configuration"),
  entry("global.suspend", "suspend to shell (fg to resume)"),
  entry(["global.quit", "global.interrupt"], "quit"),
]

function Shortcut(props: { keys: string; keyWidth: number; children: JSX.Element }) {
  const { colors } = useTheme()

  const rows = () => Math.max(1, Math.ceil(Bun.stringWidth(props.keys) / Math.max(1, props.keyWidth - 2)))
  return (
    <box height={rows()} flexShrink={0} flexDirection="row" gap={2}>
      <text width={Math.max(1, props.keyWidth - 2)} height={rows()} flexShrink={0} wrapMode="char" fg={colors.text}>
        {props.keys}
      </text>
      <text height={1} flexGrow={1} flexShrink={1} minWidth={0} wrapMode="none" truncate fg={colors.muted}>
        {props.children}
      </text>
    </box>
  )
}

export function Help(props: {
  updateNotice?: UpdateNotice
  onClose: () => void
  focus?: boolean
  canToggleTabBar?: boolean
  view: Page | "inbox" | "run" | "commit" | "issue" | "pull" | "diff"
  hasMoreFiles?: boolean
  hasMoreComments?: boolean
  hasReferences?: boolean
  canComment?: boolean
  hasRepositoryActions?: boolean
  hasIssueActions?: boolean
  command?: string
}) {
  const { colors } = useTheme()
  const dimensions = useTerminalDimensions()
  const keys = useKeybindings()
  const compact = () => dimensions().width < 64
  let scroll: ScrollBoxRenderable | undefined
  useKeyActions(
    {
      "navigation.up": () => scroll?.scrollBy(-1),
      "navigation.down": () => scroll?.scrollBy(1),
      "navigation.halfPageUp": () => scroll?.scrollBy(-Math.max(1, Math.floor((scroll.viewport.height ?? 1) / 2))),
      "navigation.halfPageDown": () => scroll?.scrollBy(Math.max(1, Math.floor((scroll.viewport.height ?? 1) / 2))),
      "navigation.pageUp": () => scroll?.scrollBy(-scroll.viewport.height),
      "navigation.pageDown": () => scroll?.scrollBy(scroll.viewport.height),
      "navigation.first": () => scroll?.scrollTo(0),
      "navigation.last": () => scroll?.scrollTo(scroll.scrollHeight),
    },
    { priority: 110 },
  )

  const viewShortcuts = createMemo<ShortcutEntry[]>(() => {
    switch (props.view) {
      case "inbox":
        return [
          entry("navigation.activate", "open notification / select filter"),
          entry("navigation.back", "clear filter / back"),
          entry(["inbox.focusSidebar", "inbox.focusList"], "filters / notifications"),
          entry("inbox.toggleSidebar", "show / hide sidebar"),
          entry("inbox.toggleUnread", "toggle all / unread"),
          entry("inbox.filter", "filter notifications"),
          entry("inbox.more", "load more notifications"),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy URL"),
        ]
      case "overview":
        return [entry("item.open", "open repo on GitHub"), entry("item.copy", "copy repo URL")]
      case "code":
        return [
          entry("navigation.activate", "expand / collapse folder or open file"),
          entry("navigation.back", "back to parent or file list"),
          ...(props.hasRepositoryActions ? [entry("code.repositoryActions", "repository actions")] : []),
          entry("code.filterFiles", "filter visible tree paths; Esc clears"),
          entry("code.toggleFiles", "show / hide file sidebar"),
          entry("code.switchFocus", "switch files / preview focus"),
          entry("code.toggleWrap", "toggle source line wrapping"),
          entry(["code.panLeft", "code.panRight"], "pan overflowing source; otherwise focus files / preview"),
          entry("commits.chooseBranch", "choose branch"),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy GitHub URL"),
        ]
      case "commits":
        return [
          entry("navigation.activate", "open commit"),
          entry("commits.chooseBranch", "choose branch"),
          entry("item.diff", "view diff"),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy commit SHA"),
        ]
      case "commit":
        return [
          entry("navigation.back", "back to commits"),
          ...(props.hasMoreFiles ? [entry("navigation.activate", "load more files")] : []),
          ...(props.hasReferences ? [entry("detail.references", "open references")] : []),
          entry("item.diff", "view diff"),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy commit SHA"),
        ]
      case "issues":
        return [
          entry("navigation.activate", "open issue"),
          entry("work.toggleState", "toggle open/closed"),
          entry("work.find", "filter issues / PRs on GitHub"),
          entry("work.create", "new issue"),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy issue URL"),
        ]
      case "issue":
        return [
          entry("navigation.back", "back to issues"),
          entry("detail.toggleTimeline", "collapse / expand timeline"),
          ...(props.hasMoreComments ? [entry("navigation.activate", "load more comments")] : []),
          ...(props.canComment ? [entry("issue.comment", "add comment")] : []),
          ...(props.hasIssueActions ? [entry("issue.actions", "issue actions")] : []),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy issue URL"),
          ...(props.hasReferences ? [entry("detail.references", "open references")] : []),
        ]
      case "pulls":
        return [
          entry("navigation.activate", "open pull request"),
          entry("work.toggleState", "toggle open/closed"),
          entry("work.find", "filter issues / PRs on GitHub"),
          entry("work.create", "new pull request"),
          entry("item.diff", "view diff"),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy pull request URL"),
        ]
      case "pull":
        return [
          entry("navigation.back", "back to pull requests"),
          entry("detail.toggleTimeline", "collapse / expand timeline"),
          ...(props.hasMoreComments ? [entry("navigation.activate", "load more comments")] : []),
          ...(props.canComment ? [entry("issue.comment", "add comment")] : []),
          ...(props.hasIssueActions ? [entry("issue.actions", "PR actions")] : []),
          entry("item.diff", "view diff"),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy pull request URL"),
          ...(props.hasReferences ? [entry("detail.references", "open references")] : []),
        ]
      case "actions":
        return [
          entry("navigation.activate", "open workflow run"),
          entry("actions.filter", "filter workflow runs"),
          entry("navigation.back", "clear filter / back"),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy run URL"),
        ]
      case "run":
        return [
          entry("navigation.back", "back to jobs / workflow runs"),
          entry("navigation.activate", "read / scroll selected detail"),
          entry("item.open", "open on GitHub"),
          entry("item.copy", "copy run URL"),
        ]
      case "diff":
        return []
    }
  })
  const shortcuts = createMemo(() => {
    const pageEntries = viewShortcuts()
    const primaryActions: KeyAction[] = ["navigation.back", "navigation.activate", "issue.comment", "issue.actions"]
    const primary = pageEntries.filter((item) => item.actions.some((action) => primaryActions.includes(action)))
    const external = pageEntries.filter((item) => item.actions.includes("item.open") || item.actions.includes("item.copy"))
    const options = pageEntries.filter((item) => !primary.includes(item) && !external.includes(item))
    // Stable sections across every page: primary actions, navigation/options,
    // external actions, then app controls.
    const appShortcuts = [
      ...(props.focus ? [entry("global.openFullApp", "open full app")] : []),
      ...(props.canToggleTabBar ? [entry("global.toggleTabBar", "show / hide tab bar")] : []),
      ...(props.view === "inbox" ? [] : [entry("global.inbox", "notifications inbox")]),
      ...applicationShortcuts,
    ]
    const entries =
      props.view === "diff"
        ? [
            entry("navigation.back", "close diff; return to origin"),
            entry(["diff.previousFile", "diff.nextFile"], "previous / next file"),
            entry("navigation.activate", "error → file list"),
            entry(
              [
                "navigation.up",
                "navigation.down",
                "navigation.halfPageUp",
                "navigation.halfPageDown",
                "navigation.pageUp",
                "navigation.pageDown",
                "navigation.first",
                "navigation.last",
              ],
              "move in Files / scroll diff (j/k, u/d, f/b, Space, g/G)",
            ),
            entry(["diff.panLeft", "diff.panRight"], "pan diff horizontally"),
            ...searchShortcuts,
            entry(["diff.previousHunk", "diff.nextHunk"], "previous / next hunk"),
            entry("diff.toggleFiles", "toggle file sidebar"),
            entry("diff.switchFocus", "switch focus between Files and diff"),
            entry("diff.filterFiles", "filter file paths in the status bar; Esc clears"),
            entry("diff.toggleLayout", "toggle split / unified"),
            entry("diff.toggleWrap", "toggle line wrapping"),
            entry("diff.toggleComments", "collapse / expand review comments"),
            entry("view.refresh", "refresh / retry"),
            entry("item.open", "open diff on GitHub"),
            entry("diff.openViewer", "open diff in external viewer"),
            ...appShortcuts.filter((item) => !item.actions.includes("global.settings")),
          ]
        : [
            ...primary,
            ...navigationShortcuts,
            ...searchShortcuts,
            ...(!props.focus && props.view !== "inbox" ? [entry(["navigation.previousTab", "navigation.nextTab"], "switch tabs")] : []),
            ...options,
            ...(props.command ? [entry("command.clone", props.command)] : []),
            entry("view.refresh", "refresh / retry"),
            ...external,
            ...appShortcuts,
          ]
    return [
      ...entries.flatMap(({ actions, description }) => {
        const label = [...new Set(actions.map((action) => keys.key(action, true, obviousKey)).filter(Boolean))].join(" / ")
        return label ? [{ keys: label, description }] : []
      }),
      { keys: "Right-click", description: "open context menu" },
    ]
  })
  const padding = () => (dimensions().width < 20 ? 0 : compact() ? 2 : 4)
  const width = () =>
    Math.max(
      1,
      Math.min(
        100,
        dimensions().width - 2,
        Math.max(
          64,
          Math.max(...shortcuts().map((item) => Bun.stringWidth(item.keys))) +
            2 +
            Math.max(...shortcuts().map((item) => Bun.stringWidth(item.description))) +
            padding() * 2,
        ),
      ),
    )
  const keyWidth = () =>
    Math.min(
      Math.max(1, Math.floor((width() - padding() * 2) * 0.55)),
      Math.max(1, ...shortcuts().map((item) => Bun.stringWidth(item.keys) + 2)),
    )
  const updateText = () => {
    const notice = props.updateNotice
    return notice ? `Installed: v${notice.currentVersion}\nLatest: v${notice.latestVersion}\n${notice.instruction}` : ""
  }
  const updateRows = () =>
    updateText()
      ? updateText()
          .split("\n")
          .reduce((rows, line) => rows + Math.max(1, Math.ceil(Bun.stringWidth(line) / Math.max(1, width() - padding() * 2))), 1)
      : 0
  const height = () =>
    Math.max(
      1,
      Math.min(
        shortcuts().reduce(
          (rows, item) => rows + Math.max(1, Math.ceil(Bun.stringWidth(item.keys) / Math.max(1, keyWidth() - 2))),
          4 + updateRows(),
        ),
        dimensions().height - 2,
      ),
    )

  return (
    <Popup width={width()} height={height()} zIndex={200} placement="center" onClose={props.onClose}>
      <box flexGrow={1} minHeight={0} flexDirection="column" paddingLeft={padding()} paddingRight={padding()} paddingBottom={1}>
        <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
          <text fg={colors.text} attributes={TextAttributes.BOLD}>
            Help
          </text>
        </box>

        <box height={1} flexShrink={0} />
        <scrollbox
          ref={(value) => {
            scroll = value
          }}
          focusable={false}
          flexGrow={1}
          minHeight={0}
          scrollY
          scrollX={false}
          scrollbarOptions={{ visible: false }}
        >
          <Show when={props.updateNotice}>
            <text id="help-update" flexShrink={0} wrapMode="char" fg={colors.blue}>
              {updateText()}
            </text>
            <box height={1} flexShrink={0} />
          </Show>
          <For each={shortcuts()}>
            {(shortcut) => (
              <Shortcut keys={shortcut.keys} keyWidth={keyWidth()}>
                {shortcut.description}
              </Shortcut>
            )}
          </For>
        </scrollbox>
      </box>
    </Popup>
  )
}
