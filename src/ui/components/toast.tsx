import type { CliRenderer } from "@opentui/core"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { fitText } from "../format"
import { useKeyActions } from "../keybindings"
import { mouseClick } from "../mouse"
import { useTheme } from "../theme"
import { Action } from "./action"
import { Popup } from "./popup"

type Notice = {
  title: string
  message: string
  duration?: number
  hint?: string
  tone?: "error" | "success" | "info"
  enabled?: boolean
  whenMuted?: "status" | "dialog"
  onDismiss: () => void
}
const stores = new WeakMap<CliRenderer, ReturnType<typeof createStore>>()
function createStore() {
  const [notices, setNotices] = createSignal<(Notice & { openDetails(): void })[]>([])
  return {
    current: () => notices().findLast(isError) ?? notices().at(-1),
    add(notice: Notice & { openDetails(): void }) {
      setNotices((list) => [...list, notice])
      return () => setNotices((list) => list.filter((item) => item !== notice))
    },
  }
}
const isError = (notice: Notice) => !notice.tone || notice.tone === "error"
export function useStatusNotices() {
  const renderer = useRenderer()
  let store = stores.get(renderer)
  if (!store) stores.set(renderer, (store = createStore()))
  return store
}

export function Toast(props: Notice) {
  const store = useStatusNotices()
  const [details, setDetails] = createSignal(false)
  const modal = () => props.enabled === false && props.whenMuted === "dialog"
  createEffect(() => {
    if (modal()) return
    if (props.enabled === false && !props.whenMuted && !isError(props)) return props.onDismiss()
    onCleanup(store.add({ ...props, openDetails: () => setDetails(true) }))
  })
  return (
    <Show when={modal() || details()}>
      <NoticeDialog
        {...props}
        onDismiss={() => {
          setDetails(false)
          props.onDismiss()
        }}
      />
    </Show>
  )
}

export function StatusNotice(props: { notice: Notice & { openDetails(): void } }) {
  const { colors } = useTheme()
  const dimensions = useTerminalDimensions()
  const content = () => props.notice.title + (props.notice.message ? `: ${props.notice.message}` : "")
  createEffect(() => {
    const notice = props.notice
    if (isError(notice)) return
    const timer = setTimeout(notice.onDismiss, notice.duration ?? 5000)
    onCleanup(() => clearTimeout(timer))
  })
  const label = () => {
    const width = dimensions().width
    const hint = props.notice.hint ? ` · ${props.notice.hint}` : ""
    const suffix = Bun.stringWidth(hint) + 8 <= width ? hint : ""
    return fitText((isError(props.notice) ? "× " : "") + content().replace(/\s+/g, " "), width - Bun.stringWidth(suffix)) + suffix
  }
  return (
    <text
      id="notice-status"
      height={1}
      width="100%"
      wrapMode="none"
      selectable={false}
      fg={isError(props.notice) ? colors.red : props.notice.tone === "success" ? colors.green : colors.blue}
      {...mouseClick(props.notice.openDetails, () => isError(props.notice))}
    >
      {label()}
    </text>
  )
}

function NoticeDialog(props: { title: string; message: string; onDismiss: () => void }) {
  const { colors } = useTheme()
  useKeyActions({ "dialog.close": () => props.onDismiss() }, { priority: 500 })
  return (
    <Popup height={10} placement="center" zIndex={500} onClose={props.onDismiss}>
      <box paddingX={2} gap={1} flexGrow={1} minHeight={0}>
        <text fg={colors.red} flexShrink={0} wrapMode="word">
          {props.title}
        </text>
        <scrollbox flexGrow={1} minHeight={0}>
          <text fg={colors.text} wrapMode="word">
            {props.message}
          </text>
        </scrollbox>
        <Action onActivate={props.onDismiss}>Dismiss</Action>
      </box>
    </Popup>
  )
}
