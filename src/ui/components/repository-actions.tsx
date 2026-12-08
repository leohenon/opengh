import { createMemo } from "solid-js"
import type { ResourceState } from "../../repository-state"
import { ActionsMenu } from "./actions-menu"

export function RepositoryActions(props: {
  onClone?: () => void
  onStar?: () => void
  star?: ResourceState<boolean>
  onClose: () => void
}) {
  const starLabel = () => {
    const state = props.star
    if (state?.status === "ready") return state.value ? "Unstar repository" : "Star repository"
    if (state?.status === "error") return "Retry star status"
    if (state?.value !== undefined) return state.value ? "Unstarring…" : "Starring…"
    return "Checking star status…"
  }
  const items = createMemo(() => {
    const actions: { kind: "clone" | "star"; label: string; disabled?: boolean }[] = []
    if (props.onClone) actions.push({ kind: "clone", label: "Clone repository" })
    if (props.onStar) {
      const status = props.star?.status
      actions.push({ kind: "star", label: starLabel(), disabled: status !== "ready" && status !== "error" })
    }
    return actions
  })
  return (
    <ActionsMenu
      name="repository"
      title="Repository actions"
      items={items()}
      error={props.star?.status === "error" ? props.star.message : undefined}
      onSelect={(kind) => (kind === "clone" ? props.onClone?.() : props.onStar?.())}
      onClose={props.onClose}
    />
  )
}
