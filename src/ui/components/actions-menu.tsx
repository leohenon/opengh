import { TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, Index, onCleanup, Show } from "solid-js"
import { wrappedRows } from "../format"
import { useKeyActions } from "../keybindings"
import { mouseClick, mouseHover } from "../mouse"
import { scrollRowIntoView } from "../scroll-selection"
import { useTheme } from "../theme"
import { Popup, popupWidth } from "./popup"

const width = 52

export function ActionsMenu<K extends string>(props: {
  name: string
  title: string
  items: readonly { kind: K; label: string; disabled?: boolean }[]
  error?: string
  onSelect(kind: K): void
  onClose(): void
}) {
  const { colors } = useTheme()
  const dimensions = useTerminalDimensions()
  const [selected, setSelected] = createSignal(0)
  const active = () => Math.min(selected(), props.items.length - 1)
  let list: ScrollBoxRenderable | undefined
  // Popup reserves two terminal rows; its padding, title and gap use four more.
  // Keep at least one action visible before reserving space for an error.
  const errorRows = createMemo(() =>
    props.error
      ? Math.min(4, Math.max(0, dimensions().height - 7), wrappedRows(props.error, popupWidth(dimensions().width, width) - 4))
      : 0,
  )
  const hasRows = () => dimensions().height > 6
  const revealSelection = () => {
    if (hasRows() && active() >= 0) scrollRowIntoView(list, active(), 1)
  }
  createEffect(revealSelection)
  onCleanup(() => list?.viewport.off("resize", revealSelection))
  const move = (delta: number) => {
    if (!hasRows()) return
    setSelected(Math.max(0, Math.min(props.items.length - 1, active() + delta)))
    revealSelection()
  }
  const activate = (index = active()) => {
    const item = props.items[index]
    if (!item || item.disabled || !hasRows() || !list || index < list.scrollTop || index >= list.scrollTop + list.viewport.height) return
    setSelected(index)
    props.onSelect(item.kind)
  }
  useKeyActions(
    {
      "dialog.close": () => props.onClose(),
      "navigation.up": () => move(-1),
      "navigation.down": () => move(1),
      "navigation.activate": () => activate(),
    },
    { priority: 100, modal: true },
  )
  return (
    <Popup width={width} height={props.items.length + 5 + errorRows()} placement="center" zIndex={250} onClose={props.onClose}>
      <box flexGrow={1} minHeight={0} paddingX={2} paddingBottom={1} flexDirection="column">
        <text height={1} flexShrink={0} fg={colors.text} attributes={TextAttributes.BOLD}>
          {props.title}
        </text>
        <box height={1} flexShrink={0} />
        <scrollbox
          id={`${props.name}-actions-scroll`}
          ref={(value) => {
            list = value
            list.viewport.on("resize", revealSelection)
          }}
          flexGrow={1}
          flexShrink={1}
          minHeight={0}
          focusable={false}
          scrollX={false}
          scrollY
        >
          <Index each={props.items}>
            {(item, index) => {
              const hover = mouseHover(
                () => !item().disabled,
                () => item().kind,
              )
              return (
                <box
                  id={`${props.name}-menu-${item().kind}`}
                  height={1}
                  flexShrink={0}
                  backgroundColor={active() === index || hover.hovered() ? colors.panelHover : colors.panel}
                  {...mouseClick(
                    () => activate(index),
                    () => !item().disabled,
                    () => item().kind,
                    hover,
                  )}
                >
                  <text
                    selectable={false}
                    fg={item().disabled ? colors.muted : active() === index || hover.hovered() ? colors.blue : colors.text}
                    attributes={hover.hovered() ? TextAttributes.BOLD : TextAttributes.NONE}
                  >
                    {active() === index ? "› " : "  "}
                    {item().label}
                  </text>
                </box>
              )
            }}
          </Index>
        </scrollbox>
        <Show when={errorRows() > 0}>
          <text height={errorRows()} flexShrink={0} fg={colors.red} wrapMode="word" selectable={false}>
            {props.error}
          </text>
        </Show>
      </box>
    </Popup>
  )
}
