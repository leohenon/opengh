import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, For, Show } from "solid-js"
import type { KeyAction } from "../../keybindings"
import { useKeybindings } from "../keybindings"
import type { DiffTarget, Repo } from "../../models"
import type { Page } from "../../navigation"
import type { RepositoryData } from "../../repository-state"
import { useTheme } from "../theme"
import { useIcons } from "../icon-style"
import { mouseClick, mouseHover } from "../mouse"
import { useLoadingDots } from "../motion"
import { Action } from "./action"

function RepositoryName(props: { repo: Repo; short?: boolean; interactive?: boolean; onOpen?: () => void }) {
  const { colors } = useTheme()
  const pickerMouse = mouseClick(
    () => props.onOpen?.(),
    () => props.interactive !== false && Boolean(props.onOpen),
  )
  return (
    <box id="repository-dropdown" flexDirection="row" flexShrink={1} minWidth={0} maxWidth="100%" {...(props.onOpen ? pickerMouse : {})}>
      <box flexDirection="row" flexShrink={1} minWidth={0} overflow="hidden">
        <Show when={!props.short}>
          <text height={1} wrapMode="none" flexShrink={0} selectable={!props.onOpen} fg={colors.muted}>
            <Show when={!props.onOpen && props.interactive !== false} fallback={`${props.repo.nameWithOwner.split("/")[0]}/`}>
              <a href={props.repo.url}>{props.repo.nameWithOwner.split("/")[0]}/</a>
            </Show>
          </text>
        </Show>
        <text
          height={1}
          wrapMode="none"
          truncate
          flexShrink={1}
          minWidth={0}
          selectable={!props.onOpen}
          fg={props.interactive === false && props.onOpen ? colors.muted : colors.blue}
          attributes={TextAttributes.BOLD}
        >
          <Show when={!props.onOpen && props.interactive !== false} fallback={props.repo.nameWithOwner.split("/").slice(1).join("/")}>
            <a href={props.repo.url}>{props.repo.nameWithOwner.split("/").slice(1).join("/")}</a>
          </Show>
        </text>
      </box>
    </box>
  )
}

export function ReviewHeader(props: {
  repo: Repo
  target: DiffTarget
  totals?: { additions: number; deletions: number }
  interactive?: boolean
  onBack?: () => void
}) {
  const { colors } = useTheme()
  const dimensions = useTerminalDimensions()
  const enabled = () => props.interactive !== false && Boolean(props.onBack)
  const identity = () => props.target
  const hover = mouseHover(enabled, identity)
  const backMouse = mouseClick(() => props.onBack?.(), enabled, identity, hover)
  const label = () =>
    props.target.kind === "pull"
      ? `PR #${props.target.number}`
      : props.target.kind === "compare"
        ? props.target.pullNumber === undefined
          ? `${props.target.base}...${props.target.head}`
          : `PR #${props.target.pullNumber} ${props.target.base.slice(0, 7)}..${props.target.head.slice(0, 7)}`
        : `${dimensions().width < 45 ? "" : "Commit "}${props.target.sha.slice(0, 7)}`
  const totalsLabel = () => (props.totals ? ` (+${props.totals.additions} −${props.totals.deletions})` : undefined)
  const repositoryMaxWidth = () => Math.max(0, Math.floor((dimensions().width - Bun.stringWidth(totalsLabel() ?? "") - 1) / 2))
  return (
    <box height={1} flexShrink={0} minWidth={0} flexDirection="row" backgroundColor={colors.header} overflow="hidden" gap={1}>
      <box height={1} maxWidth={repositoryMaxWidth()} flexShrink={0} minWidth={0} flexDirection="row" overflow="hidden">
        <text
          id="review-repository-back"
          height={1}
          flexShrink={1}
          minWidth={0}
          wrapMode="none"
          truncate
          selectable={false}
          fg={enabled() && hover.hovered() ? colors.text : colors.muted}
          {...backMouse}
        >
          {dimensions().width < 60 ? props.repo.nameWithOwner.split("/").at(-1) : props.repo.nameWithOwner}
        </text>
      </box>
      <box
        height={1}
        flexGrow={1}
        flexBasis={0}
        flexShrink={1}
        minWidth={0}
        flexDirection="row"
        justifyContent="flex-end"
        overflow="hidden"
      >
        <text height={1} flexShrink={1} minWidth={0} wrapMode="none" truncate fg={colors.text} attributes={TextAttributes.BOLD}>
          {label()}
        </text>
        <Show when={totalsLabel()}>
          {(totals) => (
            <text id="review-totals" height={1} flexShrink={0} wrapMode="none" fg={colors.muted}>
              {totals()}
            </text>
          )}
        </Show>
      </box>
    </box>
  )
}

const shortLabels: Record<Page, string> = {
  overview: "Repo",
  commits: "Commits",
  issues: "Issues",
  pulls: "PRs",
  actions: "CI",
  code: "Code",
}

export function Header(props: {
  repo: Repo
  page?: Page
  interactive?: boolean
  onSelect?: (page: Page) => void
  onOpenRepository?: () => void
  onInbox?: () => void
  compact?: boolean
  showTabShortcuts?: boolean
  showTabCounts?: boolean
  workCounts?: RepositoryData["workCounts"]
  tabs: ReadonlyArray<{ page: Page; label: string }>
}) {
  const { colors } = useTheme()
  const dimensions = useTerminalDimensions()
  const keys = useKeybindings()
  const icons = useIcons()
  const dots = useLoadingDots(
    () =>
      props.showTabCounts !== false &&
      !props.workCounts?.value &&
      props.workCounts?.status !== "error" &&
      props.tabs.some((tab) => tab.page === "issues" || tab.page === "pulls"),
  )
  const inboxLabel = () => {
    const key = props.showTabShortcuts !== false && keys.key("global.inbox")
    if (!key) return "Inbox"
    return key === "I" ? "[I]nbox" : `${key} Inbox`
  }
  const tabKey = (index: number) =>
    props.showTabShortcuts !== false && index < 5 ? keys.key(`navigation.tab${index + 1}` as KeyAction) : ""
  const tabLabel = (index: number, label: string) => [tabKey(index), label].filter(Boolean).join(" ")
  const layout = createMemo(() => {
    const width = Math.max(0, dimensions().width - 4)
    let tabs = props.tabs.map((tab, index) => {
      const label = [props.showTabShortcuts !== false ? tabKey(index) : icons().navigation[tab.page], tab.label].filter(Boolean).join(" ")
      if (props.showTabCounts === false || (tab.page !== "issues" && tab.page !== "pulls")) return { ...tab, label, counted: label }
      const count = props.workCounts?.value?.[tab.page]
      const placeholder = props.workCounts?.status === "error" ? "—" : "..."
      return { ...tab, label, counted: `${label} (${count ?? placeholder})` }
    })
    const totalWidth = (labels: string[]) =>
      labels.reduce((sum, label) => sum + Bun.stringWidth(label), 0) + Math.max(0, labels.length - 1) * 3
    if (totalWidth(tabs.map((tab) => tab.counted)) > width) {
      tabs = tabs.map((tab, index) => {
        const label = tabLabel(index, tab.page === "pulls" ? shortLabels.pulls : props.tabs[index]!.label)
        return { ...tab, label, counted: label + tab.counted.slice(tab.label.length) }
      })
    }
    const countedWidth = totalWidth(tabs.map((tab) => tab.counted))
    // Compact headers hide the repository name when it cannot fit beside the tabs.
    // The expanded header keeps its full owner/repository row.
    const shortRepo = props.repo.nameWithOwner.split("/").slice(1).join("/")
    const repositoryWidth = Bun.stringWidth(shortRepo)
    const showRepository = props.compact && countedWidth + 2 + repositoryWidth <= width
    const available = width - (showRepository ? 2 + repositoryWidth : 0)
    const labels = tabs.map((tab) => ({ ...tab, label: countedWidth <= available ? tab.counted : tab.label }))
    const active = Math.max(
      0,
      labels.findIndex((tab) => tab.page === props.page),
    )
    const windowWidth = (start: number, end: number) =>
      totalWidth(labels.slice(start, end).map((tab) => tab.label)) + (start > 0 ? 2 : 0) + (end < labels.length ? 2 : 0)
    let start = active
    let end = Math.min(active + 1, labels.length)
    // Keep the largest contiguous set of whole tabs containing the active tab.
    // Earliest-window ties keep the strip stable until navigation reaches its edge.
    for (let left = 0; left <= active; left++) {
      for (let right = active + 1; right <= labels.length; right++) {
        if (windowWidth(left, right) <= available && (right - left > end - start || (right - left === end - start && left < start))) {
          start = left
          end = right
        }
      }
    }
    // Shorten Overview only when doing so keeps an additional tab visible.
    const overview = labels.findIndex((tab) => tab.page === "overview")
    const repoLabel = overview < 0 ? "" : tabLabel(overview, shortLabels.overview)
    const savedWidth = overview < 0 ? 0 : Bun.stringWidth(labels[overview]!.label) - Bun.stringWidth(repoLabel)
    let shortenOverview = false
    for (let left = 0; left <= active && left <= overview; left++) {
      for (let right = Math.max(active, overview) + 1; right <= labels.length; right++) {
        if (right - left > end - start && windowWidth(left, right) - savedWidth <= available) {
          start = left
          end = right
          shortenOverview = true
        }
      }
    }
    if (shortenOverview) labels[overview] = { ...labels[overview]!, label: repoLabel }
    const visible = labels.slice(start, end)
    // At exceptionally small widths, use a complete short name, never a partial tab.
    if (windowWidth(start, end) > available && visible[0]) {
      visible[0] = { ...visible[0], label: tabLabel(active, shortLabels[visible[0].page]) }
      if (Bun.stringWidth(visible[0].label) + (start > 0 ? 2 : 0) + (end < labels.length ? 2 : 0) > available)
        visible[0] = { ...visible[0], label: tabKey(active) || shortLabels[visible[0].page] }
    }
    return {
      tabs: visible,
      before: start > 0,
      after: end < labels.length,
      previous: labels[start - 1]?.page,
      next: labels[end]?.page,
      showRepository,
    }
  })

  return (
    <box flexDirection="column" flexShrink={0} backgroundColor={colors.header}>
      <Show when={!props.compact}>
        <box height={3} flexDirection="row" alignItems="center" paddingLeft={2} paddingRight={2}>
          <RepositoryName repo={props.repo} interactive={props.interactive} onOpen={props.onOpenRepository} />
          <Show when={props.onInbox && dimensions().width >= 50}>
            <box flexGrow={1} minWidth={1} />
            <Action id="header-inbox" onActivate={() => props.onInbox?.()} disabled={props.interactive === false} fg={colors.muted}>
              {inboxLabel()}
            </Action>
          </Show>
        </box>
      </Show>
      <box height={props.compact ? 1 : 2} minWidth={0} flexDirection="row" paddingLeft={2} paddingRight={2} gap={2}>
        <box minWidth={0} overflow="hidden" flexGrow={1} flexDirection="row">
          <Show when={layout().before}>
            <text
              height={1}
              width={2}
              flexShrink={0}
              fg={colors.muted}
              selectable={false}
              {...mouseClick(
                () => {
                  const page = layout().previous
                  if (page) props.onSelect?.(page)
                },
                () => props.interactive !== false && Boolean(props.onSelect),
              )}
            >
              ‹{" "}
            </text>
          </Show>
          <box flexDirection="row" gap={3} flexShrink={0}>
            <For each={layout().tabs}>
              {(tab) => {
                const active = () => props.page === tab.page
                return (
                  <box
                    height={props.compact ? 1 : 2}
                    width={Bun.stringWidth(tab.label)}
                    flexShrink={0}
                    flexDirection="column"
                    {...mouseClick(
                      () => props.onSelect?.(tab.page),
                      () => props.interactive !== false && Boolean(props.onSelect),
                    )}
                  >
                    <text
                      height={1}
                      wrapMode="none"
                      selectable={false}
                      fg={active() ? (props.compact ? colors.salmon : colors.text) : colors.muted}
                      attributes={active() ? TextAttributes.BOLD : TextAttributes.NONE}
                    >
                      {tab.label.includes("(...)") ? tab.label.replace("(...)", `(${dots()})`) : tab.label}
                    </text>
                    <Show when={!props.compact}>
                      <text selectable={false} fg={colors.salmon}>
                        {active() ? "▁".repeat(Bun.stringWidth(tab.label)) : " ".repeat(Bun.stringWidth(tab.label))}
                      </text>
                    </Show>
                  </box>
                )
              }}
            </For>
          </box>
          <Show when={layout().after}>
            <text
              height={1}
              width={2}
              flexShrink={0}
              fg={colors.muted}
              selectable={false}
              {...mouseClick(
                () => {
                  const page = layout().next
                  if (page) props.onSelect?.(page)
                },
                () => props.interactive !== false && Boolean(props.onSelect),
              )}
            >
              {" "}
              ›
            </text>
          </Show>
        </box>
        <Show when={layout().showRepository}>
          <RepositoryName repo={props.repo} short interactive={props.interactive} onOpen={props.onOpenRepository} />
        </Show>
      </box>
    </box>
  )
}
