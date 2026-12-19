import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { children, type JSX } from "solid-js"
import type { IssueSummary, ListState, Paginated, PullRequestSummary } from "../../models"
import type { ResourceState } from "../../repository-state"
import { PageShell } from "../components/page-shell"
import { ListLine } from "../components/list-line"
import { ResourceStateView } from "../components/resource-state"
import { SelectableList } from "../components/selectable-list"
import { ago, fitText } from "../format"
import { issueIcon, pullRequestIcon } from "../issue-references"
import { useTheme } from "../theme"
import { useIcons } from "../icon-style"
import { useLoadingDots } from "../motion"
import { mouseClick, type MousePosition } from "../mouse"

export function WorkScreen(props: {
  kind: "issue" | "pull"
  state: ListState
  find?: string
  emptyRepository?: boolean
  createShortcut?: string
  filterBar?: JSX.Element
  counts: { open: string; closed: string }
  resource: ResourceState<Paginated<IssueSummary | PullRequestSummary>>
  active: boolean
  interactive: boolean
  showScrollbar: boolean
  onEndReached?: () => void
  onStateChange?: (state: ListState) => void
  onContextMenu?: (entry: IssueSummary | PullRequestSummary, position: MousePosition) => void
  onOpen?: (entry: IssueSummary | PullRequestSummary) => void
  onOpenInBrowser?: (entry: IssueSummary | PullRequestSummary) => void
  onCopy?: (entry: IssueSummary | PullRequestSummary) => void
  onDiff?: (entry: IssueSummary | PullRequestSummary) => void
}) {
  const { colors } = useTheme()
  const icons = useIcons()
  const dots = useLoadingDots(() => props.active && (props.counts.open === "…" || props.counts.closed === "…"))
  const dimensions = useTerminalDimensions()
  const filterBar = children(() => props.filterBar)
  const showBothTabs = () => !filterBar() || dimensions().width >= 28
  const count = (value: string) => {
    if (filterBar() && dimensions().width < 46) return ""
    return ` (${value === "…" ? dots() : value})`
  }
  const merged = (entry: IssueSummary | PullRequestSummary) => props.kind === "pull" && "merged" in entry && entry.merged
  const subject = () => (props.kind === "issue" ? "issues" : "pull requests")
  const entryColor = (entry: IssueSummary | PullRequestSummary) => {
    if (merged(entry)) return colors.purple
    if (props.kind === "pull" && "merged" in entry && entry.draft && entry.state === "open") return colors.muted
    if (entry.state === "open") return colors.openState
    return props.kind === "pull" ? colors.red : colors.closedState
  }
  const entryIcon = (entry: IssueSummary | PullRequestSummary) => {
    if (props.kind === "issue") return issueIcon(entry.state, icons())
    return pullRequestIcon({ state: entry.state, merged: merged(entry), draft: "merged" in entry && entry.draft }, icons())
  }

  return (
    <PageShell
      header={
        <box width="100%" height={1} flexDirection="row" alignItems="center" gap={2} overflow="hidden">
          <text
            height={1}
            flexShrink={0}
            visible={showBothTabs() || props.state === "open"}
            fg={props.state === "open" ? colors.openState : colors.muted}
            attributes={props.state === "open" ? TextAttributes.BOLD : TextAttributes.NONE}
            selectable={false}
            {...mouseClick(
              () => props.onStateChange?.("open"),
              () => props.active && props.interactive && Boolean(props.onStateChange),
            )}
          >
            Open{count(props.counts.open)}
          </text>
          <text
            height={1}
            flexShrink={0}
            visible={showBothTabs() || props.state === "closed"}
            fg={props.state === "closed" ? colors.closedState : colors.muted}
            attributes={props.state === "closed" ? TextAttributes.BOLD : TextAttributes.NONE}
            selectable={false}
            {...mouseClick(
              () => props.onStateChange?.("closed"),
              () => props.active && props.interactive && Boolean(props.onStateChange),
            )}
          >
            Closed{count(props.counts.closed)}
          </text>
          {filterBar()}
        </box>
      }
    >
      <ResourceStateView resource={props.resource} loadingLabel={`Loading ${subject()}…`}>
        {(page) => (
          <SelectableList
            items={page().items}
            itemKey={(item) => item.number}
            active={props.active && props.interactive}
            showScrollbar={props.showScrollbar}
            resetKey={`${props.state}:${props.find ?? ""}`}
            empty={
              props.emptyRepository
                ? `No ${subject()} yet${props.createShortcut ? ` · ${props.createShortcut} to create one` : ""}`
                : `No ${props.state} ${subject()}${props.find ? " found" : page().hasMore ? " loaded yet" : ""}`
            }
            onEndReached={props.onEndReached}
            onContextMenu={props.onContextMenu}
            onActivate={props.onOpen}
            onOpenInBrowser={props.onOpenInBrowser}
            onCopy={props.onCopy}
            onDiff={props.kind === "pull" ? props.onDiff : undefined}
          >
            {(entry, active) => (
              <>
                <box height={2} width={entryIcon(entry()) ? 2 : 0} flexShrink={0} alignItems="flex-start">
                  <text fg={entryColor(entry())}>{entryIcon(entry())}</text>
                </box>
                <box height={2} flexGrow={1} flexBasis={0} minWidth={0} flexDirection="column" overflow="hidden">
                  <ListLine fg={colors.text} attributes={active() ? TextAttributes.BOLD : TextAttributes.NONE}>
                    {(width) => fitText(entry().title, width)}
                  </ListLine>
                  <ListLine fg={colors.muted}>
                    {(width) => fitText(`#${entry().number} opened ${ago(entry().createdAt)} by ${entry().author}`, width)}
                  </ListLine>
                </box>
              </>
            )}
          </SelectableList>
        )}
      </ResourceStateView>
    </PageShell>
  )
}
