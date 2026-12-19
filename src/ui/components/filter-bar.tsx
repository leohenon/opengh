import { createSignal, Show } from "solid-js"
import { KeyInput, useKeyActions } from "../keybindings"
import { mouseClick } from "../mouse"
import { useSearching } from "../search-context"
import { useTheme } from "../theme"
import { Action } from "./action"

export function FilterBar(props: {
  id: string
  action: "inbox.filter" | "work.find" | "actions.filter"
  subject: string
  placeholder: string
  hideHint?: boolean
  active: boolean
  query?: string
  draft?: string
  onOpen(): void
  onInput(value: string): void
  onApply(query: string): void
  onClose(): void
}) {
  const { colors } = useTheme()
  const [width, setWidth] = createSignal(0)
  const editing = () => props.draft !== undefined
  const searching = useSearching()
  const apply = () => props.onApply(props.draft?.trim() ?? "")
  const keys = useKeyActions(
    {
      "dialog.close": () => props.onClose(),
      "input.submit": apply,
    },
    { when: () => props.active && editing(), priority: 200, modal: true },
  )
  const hint = () => {
    if (props.hideHint || (!editing() && (!props.query || searching()))) return
    const key = keys.key(editing() ? "input.submit" : "navigation.back")
    if (!key) return
    const label = editing() ? `${key === "enter" ? "↵" : key} Search` : `[${key}]`
    if (width() >= Bun.stringWidth(label) + 12) return label
  }
  const prompt = () => {
    const key = keys.key(props.action)
    const label = key === "F" ? "[F]ilter" : key ? `${key} Filter` : "Filter"
    const full = `${label} ${props.subject}`
    return width() && Bun.stringWidth(full) > width() ? label : full
  }

  return (
    <box
      flexGrow={1}
      flexBasis={0}
      minWidth={0}
      height={1}
      flexDirection="row"
      overflow="hidden"
      backgroundColor={editing() ? colors.panelHover : colors.panel}
      paddingX={1}
      gap={1}
      onSizeChange={function () {
        setWidth(this.width - 2)
      }}
    >
      <Show
        when={editing()}
        fallback={
          <text
            flexGrow={1}
            flexBasis={0}
            minWidth={0}
            height={1}
            truncate
            wrapMode="none"
            selectable={false}
            fg={props.query ? colors.blue : colors.muted}
            {...mouseClick(
              () => props.onOpen(),
              () => props.active,
            )}
          >
            {props.query ? `Filter: ${props.query}` : prompt()}
          </text>
        }
      >
        <KeyInput
          id={props.id}
          flexGrow={1}
          flexBasis={0}
          minWidth={0}
          focused
          value={props.draft!}
          onInput={props.onInput}
          placeholder={props.placeholder}
          placeholderColor={colors.muted}
          textColor={colors.text}
          focusedBackgroundColor={colors.panelHover}
          cursorColor={colors.blue}
        />
      </Show>
      <Show when={hint()}>
        {(label) => (
          <Action fg={colors.muted} disabled={!props.active} onActivate={apply}>
            {label()}
          </Action>
        )}
      </Show>
    </box>
  )
}
