import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { Show } from "solid-js"
import type { CommitSummary, Paginated } from "../../models"
import type { ResourceState } from "../../repository-state"
import { BranchButton } from "../components/branch-button"
import { PageShell } from "../components/page-shell"
import { ListLine } from "../components/list-line"
import { ResourceStateView } from "../components/resource-state"
import { SelectableList } from "../components/selectable-list"
import { ago, fitText } from "../format"
import { useIcons } from "../icon-style"
import { useTheme } from "../theme"
import type { MousePosition } from "../mouse"

export function CommitsScreen(props: {
  commits: ResourceState<Paginated<CommitSummary>>
  commitCount: ResourceState<number>
  currentBranch: string
  active: boolean
  interactive: boolean
  showScrollbar: boolean
  canOpenBranches?: boolean
  onOpenBranches?: () => void
  onEndReached?: () => void
  onContextMenu?: (entry: CommitSummary, position: MousePosition) => void
  onOpenCommit?: (commit: CommitSummary) => void
  onOpenCommitInBrowser?: (commit: CommitSummary) => void
  onCopyCommitSha?: (commit: CommitSummary) => void
  onDiff?: (commit: CommitSummary) => void
}) {
  const { colors } = useTheme()
  const icons = useIcons()
  const checkBadge = {
    success: () => [icons().workflow.success || "passed", colors.green] as const,
    failure: () => [icons().workflow.failure || "failed", colors.red] as const,
    pending: () => [icons().workflow.clock || "pending", colors.yellow] as const,
    unavailable: () => ["?", colors.muted] as const,
  }
  const dimensions = useTerminalDimensions()
  const loadedCount = () => props.commits.value?.items.length ?? 0
  const countLabel = () => {
    const total = props.commitCount.value
    const loaded = loadedCount().toLocaleString("en-US")
    const quantity = total ?? loadedCount()
    const unit = quantity === 1 ? "commit" : "commits"
    if (total !== undefined) return `${loaded} of ${total.toLocaleString("en-US")} ${unit}`
    if (props.commitCount.status === "loading") return `${loaded} of … ${unit}`
    return `${loaded} ${unit}`
  }

  return (
    <PageShell
      header={
        <box flexGrow={1} minWidth={0} flexDirection="row" alignItems="center" gap={2}>
          <Show
            when={props.commits.value !== undefined}
            fallback={
              <text fg={colors.text} attributes={TextAttributes.BOLD}>
                Commits
              </text>
            }
          >
            <text flexShrink={0} fg={colors.text} attributes={TextAttributes.BOLD}>
              {countLabel()}
            </text>
          </Show>
          <BranchButton
            branch={props.currentBranch}
            enabled={props.canOpenBranches !== false}
            interactive={props.active && props.interactive}
            onOpen={props.onOpenBranches}
          />
        </box>
      }
    >
      <ResourceStateView resource={props.commits} loadingLabel="Loading commits…">
        {(commits) => (
          <SelectableList
            items={commits().items}
            itemKey={(commit) => commit.sha}
            active={props.active && props.interactive}
            showScrollbar={props.showScrollbar}
            resetKey={props.currentBranch}
            empty="No commits"
            onEndReached={props.onEndReached}
            onContextMenu={props.onContextMenu}
            onActivate={props.onOpenCommit}
            onOpenInBrowser={props.onOpenCommitInBrowser}
            onCopy={props.onCopyCommitSha}
            onDiff={props.onDiff}
          >
            {(commit, active) => (
              <>
                <box height={2} flexGrow={1} flexBasis={0} minWidth={0} flexDirection="column" overflow="hidden">
                  <box height={1} flexShrink={0} flexDirection="row" overflow="hidden">
                    <text
                      height={1}
                      minWidth={0}
                      flexShrink={1}
                      wrapMode="none"
                      truncate
                      fg={colors.text}
                      attributes={active() ? TextAttributes.BOLD : TextAttributes.NONE}
                    >
                      {commit().message}
                    </text>
                    <Show when={commit().checks}>
                      {(checks) => {
                        const badge = () => checkBadge[checks().state]()
                        const label = () => {
                          const result = checks()
                          return result.state === "unavailable" ? "? CI" : `${badge()[0]} ${result.passed}/${result.total}`
                        }
                        return (
                          <text height={1} marginLeft={1} flexShrink={0} wrapMode="none" fg={badge()[1]}>
                            {label()}
                          </text>
                        )
                      }}
                    </Show>
                  </box>
                  <ListLine fg={colors.muted}>{(width) => fitText(`${commit().author} committed ${ago(commit().date)}`, width)}</ListLine>
                </box>
                <Show when={dimensions().width >= 60}>
                  <box height={2} width={10} flexShrink={0} alignItems="center" justifyContent="flex-end" overflow="hidden">
                    <text fg={colors.blue}>{commit().sha.slice(0, 7)}</text>
                  </box>
                </Show>
              </>
            )}
          </SelectableList>
        )}
      </ResourceStateView>
    </PageShell>
  )
}
