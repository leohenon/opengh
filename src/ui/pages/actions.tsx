import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, type JSX } from "solid-js"
import type { Paginated, WorkflowRunSummary } from "../../models"
import type { ResourceState } from "../../repository-state"
import { PageShell } from "../components/page-shell"
import { ListLine } from "../components/list-line"
import { ResourceStateView } from "../components/resource-state"
import { SelectableList } from "../components/selectable-list"
import { ago, fitText } from "../format"
import { useTheme } from "../theme"
import { useIcons } from "../icon-style"
import type { MousePosition } from "../mouse"
import { runColor, runIcon, runState } from "../workflow-status"
import { useSpinner } from "../motion"

export function filterRuns(runs: WorkflowRunSummary[], terms: string[]) {
  if (!terms.length) return runs
  return runs.filter((run) => {
    const name = run.name.toLowerCase()
    const state = runState(run).toLowerCase()
    const text = `${run.id} ${name} ${run.title.toLowerCase()} ${state} ${run.status} ${run.conclusion}`
    return terms.every((term) => {
      if (term.startsWith("workflow:")) return name.includes(term.slice("workflow:".length))
      if (term.startsWith("status:")) {
        const value = term.slice("status:".length)
        return run.status.startsWith(value) || run.conclusion.startsWith(value)
      }
      return text.includes(term)
    })
  })
}

export function ActionsScreen(props: {
  runs: ResourceState<Paginated<WorkflowRunSummary> & { hasWorkflows?: boolean }>
  filterBar?: JSX.Element
  filter?: { query: string; items: WorkflowRunSummary[] }
  active: boolean
  interactive: boolean
  showScrollbar: boolean
  onEndReached?: () => void
  onContextMenu?: (run: WorkflowRunSummary, position: MousePosition) => void
  onOpenRun?: (run: WorkflowRunSummary) => void
  onOpenRunInBrowser?: (run: WorkflowRunSummary) => void
  onCopyRunUrl?: (run: WorkflowRunSummary) => void
}) {
  const { colors } = useTheme()
  const icons = useIcons()
  const dimensions = useTerminalDimensions()
  const runCount = () => {
    const total = props.runs.value?.items.length
    if (total === undefined) return "Workflow runs"
    const matches = props.filter?.items.length
    const loaded = `${total}${props.filter && props.runs.value?.hasMore ? "+" : ""}`
    const count = matches !== undefined && matches !== total ? `${matches}${dimensions().width < 32 ? "/" : " of "}${loaded}` : loaded
    if (dimensions().width < 32) return count
    if (dimensions().width < 48) return `${count} ${total === 1 ? "run" : "runs"}`
    return `${count} ${total === 1 ? "workflow run" : "workflow runs"}`
  }
  const working = createMemo(
    () =>
      props.active &&
      props.interactive &&
      Boolean(icons().workflow.clock) &&
      Boolean((props.filter?.items ?? props.runs.value?.items)?.some((run) => run.status === "in_progress")),
  )
  const spinner = useSpinner(working)

  return (
    <PageShell
      header={
        <box width="100%" height={1} flexDirection="row" alignItems="center" gap={dimensions().width < 32 ? 1 : 2} overflow="hidden">
          <text height={1} flexShrink={0} fg={colors.text} attributes={TextAttributes.BOLD}>
            {runCount()}
          </text>
          {props.filterBar}
        </box>
      }
    >
      <ResourceStateView resource={props.runs} loadingLabel="Loading workflow runs…">
        {(runs) => (
          <SelectableList
            items={props.filter?.items ?? runs().items}
            itemKey={(run) => run.id}
            resetKey={props.filter?.query}
            active={props.active && props.interactive}
            showScrollbar={props.showScrollbar}
            empty={
              props.filter
                ? runs().hasMore
                  ? "No matching workflow runs yet. Scroll for more."
                  : "No matching workflow runs"
                : runs().hasWorkflows === false
                  ? "No workflows configured"
                  : "No workflow runs yet"
            }
            onEndReached={props.onEndReached}
            endOnInputOnly={!!props.filter}
            onActivate={props.onOpenRun}
            onContextMenu={props.onContextMenu}
            onOpenInBrowser={props.onOpenRunInBrowser}
            onCopy={props.onCopyRunUrl}
          >
            {(run, active) => (
              <>
                <box height={2} width={runIcon(run(), icons().workflow) ? 3 : 0} flexShrink={0} alignItems="flex-start">
                  <text fg={runColor(run(), colors)}>
                    {run().status === "in_progress" && icons().workflow.clock ? spinner() : runIcon(run(), icons().workflow)}
                  </text>
                </box>
                <box height={2} flexGrow={1} flexBasis={0} minWidth={0} flexDirection="column" overflow="hidden">
                  <ListLine fg={colors.text} attributes={active() ? TextAttributes.BOLD : TextAttributes.NONE}>
                    {(width) => fitText(run().title, width)}
                  </ListLine>
                  <ListLine fg={colors.muted}>
                    {(width) => {
                      const prefix = `${run().name} · `
                      const state = runState(run())
                      const value = fitText(`${prefix}${state} · ${ago(run().createdAt)}`, width)
                      const stateStart = Math.min(prefix.length, value.length)
                      const stateEnd = Math.min(prefix.length + state.length, value.length)
                      return (
                        <>
                          {value.slice(0, stateStart)}
                          <span style={{ fg: runColor(run(), colors) }}>{value.slice(stateStart, stateEnd)}</span>
                          {value.slice(stateEnd)}
                        </>
                      )
                    }}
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
