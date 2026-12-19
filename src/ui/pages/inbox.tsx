import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { batch, createEffect, createMemo, createSignal, For, Show } from "solid-js"
import type { Config } from "../../config"
import type { InboxSource, loadGitHubNotifications, NotificationFilter, NotificationThread } from "../../github/notifications"
import { createInboxSession } from "../../inbox-session"
import type { DetailTarget } from "../../navigation"
import { copyText, type ClipboardNotice } from "../clipboard"
import { Action } from "../components/action"
import { ContextMenu } from "../components/context-menu"
import { FilterBar } from "../components/filter-bar"
import { Help } from "../components/help"
import { ListLine } from "../components/list-line"
import { PageShell } from "../components/page-shell"
import { ResourceStateView } from "../components/resource-state"
import { SelectableList } from "../components/selectable-list"
import { Settings } from "../components/settings"
import { StatusBar } from "../components/status-bar"
import { Toast } from "../components/toast"
import { ago, fitMiddle, fitText } from "../format"
import { IconProvider, useIcons } from "../icon-style"
import { iconPrefix } from "../icons"
import { referenceColor, referenceIcon, referenceState } from "../issue-references"
import { useKeyActions, useKeybindings } from "../keybindings"
import { mouseClick, mouseHover, type MousePosition } from "../mouse"
import { createScrollbarVisibility } from "../scrollbar-visibility"
import { SearchProvider } from "../search-context"
import { useTheme } from "../theme"

const folders = { inbox: "Inbox", done: "Done", participating: "Participating" }
const reasons = [
  ["assign", "Assigned"],
  ["participating", "Participating"],
  ["mention", "Mentioned"],
  ["team_mention", "Team mentioned"],
  ["review_requested", "Review requested"],
] as const
const reasonLabel = (item: NotificationThread) => {
  if (item.reason === "assign") return "assigned"
  if (item.reason === "comment") return "commented"
  return item.reason.replaceAll("_", " ")
}
const reference = (item: NotificationThread) => {
  const detail = item.detail
  if (!detail) return item.type
  if (detail.kind === "commit") return detail.sha.slice(0, 7)
  if (detail.kind === "run") return `Run #${detail.id}`
  return `#${detail.number}`
}

type Filter = { key: string; label: string; heading?: string; count?: number | string }

function Filters(props: {
  choices: Filter[]
  selected: string
  active: boolean
  focused: boolean
  showScrollbar: boolean
  onChoose(key: string): void
}) {
  const { colors } = useTheme()
  const icons = useIcons()
  const glyph = (key: string) => {
    if (key === "inbox") return icons().inbox
    if (key === "done") return icons().workflow.success
    return ""
  }
  const bind = createScrollbarVisibility(() => props.showScrollbar)
  const initial = () =>
    Math.max(
      0,
      props.choices.findIndex((item) => item.key === props.selected),
    )
  const [cursor, setCursor] = createSignal(initial())
  let list: ScrollBoxRenderable | undefined
  const move = (index: number) => setCursor(Math.max(0, Math.min(props.choices.length - 1, index)))
  createEffect(() => {
    if (!props.focused || !props.choices[cursor()]) move(initial())
  })
  createEffect(() => {
    if (!props.active) return
    if (cursor() === 0) list?.scrollTo(0)
    else list?.scrollChildIntoView(`inbox-filter-${props.choices[cursor()]?.key}`)
  })
  useKeyActions(
    {
      "navigation.up": () => move(cursor() - 1),
      "navigation.down": () => move(cursor() + 1),
      "navigation.first": () => move(0),
      "navigation.last": () => move(props.choices.length - 1),
      "navigation.activate": () => {
        const choice = props.choices[cursor()]
        if (choice) props.onChoose(choice.key)
      },
    },
    { when: () => props.active && props.focused },
  )
  return (
    <scrollbox
      ref={(value) => {
        list = value
        bind(value)
      }}
      flexGrow={1}
      minHeight={0}
      scrollY
      scrollX={false}
      focusable={false}
    >
      <For each={props.choices}>
        {(choice, index) => {
          const selected = () => props.selected === choice.key
          const highlight = () => (props.focused ? cursor() === index() : selected())
          const hover = mouseHover(() => props.active)
          return (
            <>
              <Show when={choice.heading}>
                <box height={1} flexShrink={0} marginY={1} border={["bottom"]} borderColor={colors.border} />
                <text height={1} flexShrink={0} marginLeft={2} fg={colors.muted} attributes={TextAttributes.BOLD}>
                  {choice.heading}
                </text>
              </Show>
              <box
                id={`inbox-filter-${choice.key}`}
                height={1}
                flexShrink={0}
                flexDirection="row"
                paddingRight={1}
                backgroundColor={highlight() ? colors.panelHover : hover.hovered() ? colors.panel : colors.canvas}
                {...mouseClick(
                  () => props.onChoose(choice.key),
                  () => props.active,
                  undefined,
                  hover,
                )}
              >
                <text width={2} flexShrink={0} selectable={false} fg={colors.blue}>
                  {selected() ? "▌" : highlight() ? "›" : " "}
                </text>
                <box flexGrow={1} flexBasis={0} minWidth={0}>
                  <ListLine
                    fg={highlight() || selected() ? colors.blue : colors.text}
                    attributes={highlight() ? TextAttributes.BOLD : TextAttributes.NONE}
                  >
                    {(width) => fitMiddle(iconPrefix(glyph(choice.key)) + choice.label, width)}
                  </ListLine>
                </box>
                <Show when={choice.count !== undefined}>
                  <text marginLeft={1} flexShrink={0} selectable={false} fg={colors.muted}>
                    {choice.count}
                  </text>
                </Show>
              </box>
            </>
          )
        }}
      </For>
    </scrollbox>
  )
}

function ThreadRow(props: { item: NotificationThread; selected: boolean; width: number }) {
  const { colors } = useTheme()
  const icons = useIcons()
  const icon = () => {
    if (props.item.status) return referenceIcon(props.item.status, icons())
    switch (props.item.type) {
      case "PullRequest":
      case "Issue":
        return ""
      case "Commit":
        return icons().commit
      case "CheckSuite":
        return icons().navigation.actions
      default:
        return icons().comment
    }
  }
  const accent = () => (props.item.status ? referenceColor(colors, props.item.status) : colors.blue)
  const prominent = () => props.selected || props.item.unread
  const reason = () => reasonLabel(props.item)
  const label = () => {
    const item = props.item
    if (icon() || (item.detail?.kind !== "pull" && item.detail?.kind !== "issue")) return reference(item)
    const kind = item.detail.kind === "pull" ? "PR" : "Issue"
    return `${kind} ${reference(item)}${item.status ? ` · ${referenceState(item.status)}` : ""}`
  }
  return (
    <>
      <text width={2} flexShrink={0} fg={colors.blue}>
        {props.item.unread ? "●" : " "}
      </text>
      <Show when={icon()}>
        <text width={Bun.stringWidth(icon()) + 1} height={1} flexShrink={0} fg={accent()}>
          {icon()}
        </text>
      </Show>
      <box height={2} flexGrow={1} flexBasis={0} minWidth={0} overflow="hidden">
        <box height={1} flexDirection="row" gap={2}>
          <box flexGrow={1} flexBasis={0} minWidth={0}>
            <ListLine fg={colors.muted}>
              {(width) => (
                <>
                  <span style={{ fg: prominent() ? colors.blue : colors.muted }}>
                    {fitMiddle(props.item.repository, width - Bun.stringWidth(label()) - 1)}
                  </span>{" "}
                  {label()}
                </>
              )}
            </ListLine>
          </box>
          <Show when={props.width >= 50}>
            <text
              fg={props.item.reason === "review_requested" || props.item.reason.endsWith("mention") ? colors.salmon : colors.muted}
              height={1}
              flexShrink={0}
              wrapMode="none"
            >
              {fitText(reason(), 18)}
            </text>
          </Show>
          <Show when={props.width >= 32}>
            <text height={1} flexShrink={0} fg={colors.muted}>
              {ago(props.item.updatedAt).padStart(9)}
            </text>
          </Show>
        </box>
        <ListLine fg={prominent() ? colors.text : colors.muted} attributes={prominent() ? TextAttributes.BOLD : TextAttributes.NONE}>
          {(width) => fitText(props.item.title, width)}
        </ListLine>
      </box>
    </>
  )
}

export function InboxScreen(props: {
  active: boolean
  config: Config
  configSaving?: boolean
  configError?: string
  onConfigChange(config: Config): Promise<void>
  load: typeof loadGitHubNotifications
  markRead(id: string): Promise<void>
  onOpen(repository: string, detail: DetailTarget, onDetailReady: () => void): void
  onOpenUrl(url: string): Promise<void>
  onCopy(value: string): Promise<boolean>
  onSwitchRepository(): void
  onQuit(): void
  onBack(): void
}) {
  const { colors } = useTheme()
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  const keys = useKeybindings()
  const [source, setSource] = createSignal<InboxSource>("inbox")
  const [filter, setFilter] = createSignal("")
  const [unread, setUnread] = createSignal(false)
  const [query, setQuery] = createSignal("")
  const search = createMemo(() => {
    const remote: NotificationFilter = {}
    const words: string[] = []
    const tests: ((item: NotificationThread) => boolean)[] = []
    for (const term of query().split(/\s+/)) {
      const [, key, value] = /^(owner|repo|reason|since|before):(.+)$/i.exec(term) ?? []
      const lower = value?.toLowerCase()
      switch (key?.toLowerCase()) {
        case "repo":
          remote.repository = value
          tests.push((item) => item.repository.toLowerCase() === lower)
          break
        case "owner":
          tests.push((item) => item.repository.toLowerCase().startsWith(`${lower}/`))
          break
        case "reason":
          tests.push((item) => item.reason.toLowerCase() === lower)
          break
        case "since":
          remote.since = value
          break
        case "before":
          remote.before = value
          break
        default:
          words.push(term.toLowerCase())
      }
    }
    const text = words.join(" ")
    if (text)
      tests.push((item) =>
        [item.title, item.repository, reference(item), reasonLabel(item), item.type].some((part) => part.toLowerCase().includes(text)),
      )
    return { remote, matches: (item: NotificationThread) => tests.every((test) => test(item)) }
  })
  const session = createInboxSession(props.load, props.markRead, () => ({
    source: source(),
    ...search().remote,
    repository: search().remote.repository ?? (filter().includes("/") ? filter() : undefined),
    unread: unread(),
  }))
  const { resource } = session
  const [draft, setDraft] = createSignal<string>()
  const [sidebarFocused, setSidebarFocused] = createSignal(false)
  const [sidebarHidden, setSidebarHidden] = createSignal(false)
  const [overlay, setOverlay] = createSignal<"help" | "settings">()
  const [menu, setMenu] = createSignal<{ item: NotificationThread; position: MousePosition }>()
  const [notice, setNotice] = createSignal<ClipboardNotice>()
  const active = () => props.active && !overlay() && !menu()
  const browsing = () => active() && draft() === undefined
  const narrow = () => dimensions().width < 86
  const sidebarVisible = () => sidebarFocused() || (!narrow() && !sidebarHidden())
  const sidebarWidth = () => (narrow() ? dimensions().width : Math.max(26, Math.min(36, Math.floor(dimensions().width * 0.23))))
  const width = () => dimensions().width - (narrow() || !sidebarVisible() ? 0 : sidebarWidth()) - 4
  const items = createMemo(() => {
    const loaded = resource().value?.items ?? []
    return unread() ? loaded.filter((item) => item.unread) : loaded
  })
  const participatingCount = () => {
    const value = session.participating()
    if (value === "loading") return "…"
    if (value === "error") return "—"
    return `${value.count}${value.hasMore ? "+" : ""}`
  }
  const choices = createMemo(() => {
    const counts = new Map<string, number>()
    const repositories = new Map<string, number>()
    for (const item of items()) {
      counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1)
      repositories.set(item.repository, (repositories.get(item.repository) ?? 0) + 1)
    }
    if (filter().includes("/") && !repositories.has(filter())) repositories.set(filter(), 0)
    const reasonCount = (key: string) => {
      if (key === "participating") return participatingCount()
      if (!resource().value) return resource().status === "error" ? "—" : "…"
      return counts.get(key) ?? 0
    }
    const options: Filter[] = [
      { key: "inbox", label: "Inbox" },
      { key: "done", label: "Done" },
      ...reasons.map(([key, label], index) => ({
        key,
        label,
        heading: index === 0 ? "Filters" : undefined,
        count: reasonCount(key),
      })),
      ...Array.from(repositories, ([key, count], index) => ({ key, label: key, count, heading: index === 0 ? "Repositories" : undefined })),
    ]
    return options
  })
  const selected = () => filter() || source()
  const filterLabel = () => choices().find((option) => option.key === selected())?.label ?? folders[source()]
  const matching = createMemo(() => {
    let matches = items()
    if (filter()) matches = matches.filter((item) => filter() === item.repository || filter() === item.reason)
    return query() ? matches.filter(search().matches) : matches
  })
  const unreadCount = createMemo(() => (unread() ? matching().length : matching().filter((item) => item.unread).length))
  const identity = () => JSON.stringify([source(), filter(), unread(), query()])
  const openUrl = async (item: NotificationThread) => {
    try {
      await props.onOpenUrl(item.url)
      if (!item.fallback) void session.opened(item)
    } catch (error) {
      if (props.active) setNotice({ title: "Could not open GitHub", message: error instanceof Error ? error.message : String(error) })
    }
  }
  const open = (item: NotificationThread) =>
    item.detail ? props.onOpen(item.repository, item.detail, () => void session.opened(item)) : void openUrl(item)
  const copy = async (item: NotificationThread) => setNotice(await copyText(renderer, props.onCopy, item.url, "URL", () => props.active))
  const choose = (key: string) =>
    batch(() => {
      if (key === "inbox" || key === "done" || key === "participating") {
        setSource(key)
        setFilter("")
        setUnread(false)
      } else {
        if (source() === "participating" && !key.includes("/")) setSource("inbox")
        setFilter(key)
      }
      setSidebarFocused(false)
    })
  const startFilter = () => {
    setSidebarFocused(false)
    setDraft(query())
  }
  const back = () => {
    if (sidebarFocused()) setSidebarFocused(false)
    else if (query()) setQuery("")
    else if (filter()) setFilter("")
    else props.onBack()
  }
  const toggleSidebar = () => {
    const hide = sidebarVisible()
    if (!narrow()) setSidebarHidden(hide)
    setSidebarFocused(!hide)
  }
  const toggleUnread = () => {
    if (source() !== "done") setUnread((value) => !value)
  }
  useKeyActions(
    {
      "inbox.focusSidebar": () => setSidebarFocused(true),
      "inbox.focusList": () => setSidebarFocused(false),
      "navigation.back": back,
      "inbox.toggleSidebar": toggleSidebar,
      "inbox.toggleUnread": toggleUnread,
      "inbox.filter": startFilter,
      "inbox.more": session.more,
      "view.refresh": session.refresh,
      "global.help": () => setOverlay("help"),
      "global.settings": () => setOverlay("settings"),
      "global.switchRepository": props.onSwitchRepository,
    },
    { when: browsing, priority: -10 },
  )
  useKeyActions(
    {
      "dialog.close": () => setOverlay(),
      "global.help": () => setOverlay(),
      "global.quit": props.onQuit,
    },
    { when: () => props.active && overlay() === "help", priority: 100, modal: true },
  )

  const tab = (label: string, count: number) =>
    props.config.showTabCounts && resource().value && width() >= 45 ? `${label} (${count}${resource().value?.hasMore ? "+" : ""})` : label
  const status = () => {
    const current = resource()
    if (current.status !== "loading" || !current.value) return
    return current.phase === "pagination" ? "loading-more" : "refreshing"
  }
  const error = () => {
    const current = resource()
    return current.status === "error" && current.value ? current.message : session.readError()
  }
  const empty = () => {
    if (query() || filter()) return resource().value?.hasMore ? "No matches in loaded notifications" : "No matching notifications"
    if (resource().value?.hasMore && unread()) return "No unread notifications loaded"
    if (unread()) return "No unread notifications"
    if (source() === "inbox") return "You're all caught up!"
    return "No notifications"
  }
  const hint = () => {
    if (resource().status === "error") return keys.hint("view.refresh", "retry")
    if (session.readError()) return keys.hint("view.refresh", "refresh")
    if (!props.config.showStatusBarHints) return
    if (draft() !== undefined) return keys.hints(["input.submit", "search"], ["dialog.close", "cancel"])
    if (sidebarFocused())
      return keys.hints(["navigation.activate", "select"], ["inbox.focusList", "notifications"], ["inbox.toggleSidebar", "sidebar"])
    return keys.hints(
      ["navigation.activate", "open"],
      ["inbox.focusSidebar", "filters"],
      ["inbox.toggleSidebar", "sidebar"],
      ["inbox.toggleUnread", "unread"],
      ["inbox.filter", "filter"],
      ["view.refresh", "refresh"],
      ["item.open", "GitHub"],
      ["item.copy", "copy"],
      ["navigation.back", "back"],
    )
  }

  return (
    <IconProvider style={props.config.iconStyle}>
      <box width="100%" height="100%" flexDirection="column" backgroundColor={colors.canvas}>
        <SearchProvider
          enabled={props.active && !menu() && !sidebarFocused() && draft() === undefined && overlay() !== "help"}
          identity={identity()}
          scope={overlay()}
          footer={<StatusBar kind={status()} error={error()} hint={hint()} />}
        >
          <box
            height={props.config.compactHeader || dimensions().height < 18 ? 1 : 3}
            flexShrink={0}
            flexDirection="row"
            alignItems="center"
            paddingX={2}
            backgroundColor={colors.header}
          >
            <text fg={colors.blue} height={1} attributes={TextAttributes.BOLD} selectable={false} truncate {...mouseClick(back, browsing)}>
              <span style={{ fg: colors.muted }}>‹</span> Notifications
            </text>
          </box>

          <box flexGrow={1} minHeight={0} flexDirection="row" paddingTop={dimensions().height >= 18 ? 1 : 0}>
            <Show when={sidebarVisible()}>
              <box
                width={sidebarWidth()}
                flexShrink={0}
                minHeight={0}
                border={narrow() ? [] : ["right"]}
                borderColor={colors.border}
                paddingX={1}
              >
                <Filters
                  choices={choices()}
                  selected={selected()}
                  active={browsing()}
                  focused={sidebarFocused()}
                  showScrollbar={props.config.showScrollbars}
                  onChoose={choose}
                />
              </box>
            </Show>
            <box visible={!narrow() || !sidebarFocused()} flexGrow={1} flexBasis={0} minWidth={0} minHeight={0}>
              <Show when={narrow()}>
                <box height={1} marginLeft={2} flexDirection="row" overflow="hidden">
                  <Action id="inbox-filters" disabled={!browsing()} onActivate={() => setSidebarFocused(true)}>
                    {fitMiddle(`‹ ${filterLabel()}  ·  Filters`, width())}
                  </Action>
                </box>
              </Show>
              <PageShell
                header={
                  <box width="100%" height={1} flexDirection="row" gap={2} overflow="hidden">
                    <Show
                      when={source() !== "done"}
                      fallback={
                        <text fg={colors.text} attributes={TextAttributes.BOLD}>
                          {tab("Done", matching().length)}
                        </text>
                      }
                    >
                      <For each={[false, true]}>
                        {(onlyUnread) => (
                          <text
                            height={1}
                            flexShrink={0}
                            selectable={false}
                            fg={onlyUnread === unread() ? colors.blue : colors.muted}
                            attributes={onlyUnread === unread() ? TextAttributes.BOLD : TextAttributes.NONE}
                            {...mouseClick(() => setUnread(onlyUnread), browsing)}
                          >
                            {onlyUnread ? tab("Unread", unreadCount()) : unread() ? "All" : tab("All", matching().length)}
                          </text>
                        )}
                      </For>
                    </Show>
                    <FilterBar
                      id="inbox-query"
                      action="inbox.filter"
                      subject="notifications"
                      placeholder="owner:github repo:github/docs reason:mention"
                      hideHint={sidebarFocused()}
                      active={active()}
                      query={query()}
                      draft={draft()}
                      onOpen={startFilter}
                      onInput={setDraft}
                      onApply={(value) => {
                        setQuery(value)
                        setDraft(undefined)
                      }}
                      onClose={() => setDraft(undefined)}
                    />
                  </box>
                }
              >
                <ResourceStateView resource={resource()} loadingLabel="Loading notifications…">
                  {(page) => (
                    <>
                      <Show
                        when={page().items.length > 0}
                        fallback={
                          <box flexGrow={1} minHeight={0} alignItems="center" justifyContent="center" gap={1}>
                            <text height={1} fg={colors.text} attributes={TextAttributes.BOLD}>
                              {empty()}
                            </text>
                            <Action onActivate={session.refresh} disabled={!browsing() || resource().status === "loading"}>
                              {keys.hint("view.refresh", "Refresh") || "Refresh"}
                            </Action>
                          </box>
                        }
                      >
                        <SelectableList
                          windowed
                          items={matching()}
                          itemKey={(item) => item.id}
                          resetKey={identity()}
                          rowHeight={dimensions().height < 32 ? 2 : 3}
                          active={browsing() && !sidebarFocused()}
                          mouseActive={browsing()}
                          onMouseFocus={() => setSidebarFocused(false)}
                          dimSelection={sidebarFocused()}
                          showScrollbar={props.config.showScrollbars}
                          empty={empty()}
                          onActivate={open}
                          onOpenInBrowser={openUrl}
                          onCopy={copy}
                          onContextMenu={(item, position) => setMenu({ item, position })}
                          endOnInputOnly={!!query() || !!filter() || unread()}
                          onEndReached={session.more}
                        >
                          {(item, selected) => <ThreadRow item={item()} selected={selected()} width={width()} />}
                        </SelectableList>
                      </Show>
                      <Show when={page().hasMore}>
                        <box height={1} flexDirection="row" gap={2} justifyContent="flex-end">
                          <text fg={colors.muted}>{items().length} loaded</text>
                          <Action disabled={!browsing() || resource().status !== "ready"} onActivate={session.more}>
                            {keys.hint("inbox.more", "Load more") || "Load more"}
                          </Action>
                        </box>
                      </Show>
                    </>
                  )}
                </ResourceStateView>
              </PageShell>
            </box>
          </box>
          <Show when={overlay() === "help"}>
            <Help view="inbox" onClose={() => setOverlay()} />
          </Show>
          <Show when={overlay() === "settings"}>
            <Settings
              config={props.config}
              saving={props.configSaving}
              loadError={props.configError}
              onChange={props.onConfigChange}
              onClose={() => setOverlay()}
            />
          </Show>
          <Show when={menu()} keyed>
            {({ item, position }) => (
              <ContextMenu
                position={position}
                items={[
                  ...(item.detail ? [{ label: "Open", run: () => open(item) }] : []),
                  { label: "Open on GitHub", run: () => void openUrl(item) },
                  { label: "Copy URL", run: () => void copy(item) },
                  { label: "Filter by repository", run: () => choose(item.repository) },
                ]}
                onSelect={(action) => {
                  setMenu()
                  action.run()
                }}
                onClose={() => setMenu()}
              />
            )}
          </Show>
          <Show when={props.active && notice()} keyed>
            {(value) => <Toast {...value} enabled={props.config.showToasts} onDismiss={() => setNotice()} />}
          </Show>
        </SearchProvider>
      </box>
    </IconProvider>
  )
}
