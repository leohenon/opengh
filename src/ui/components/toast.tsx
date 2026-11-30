import type { TextRenderable } from "@opentui/core"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, Match, on, onCleanup, Switch } from "solid-js"
import { useKeyActions } from "../keybindings"
import { floatingPanelColor, useTheme } from "../theme"
import { wrapAtWhitespace } from "../whitespace-wrap"
import { Action } from "./action"
import { Popup } from "./popup"
import { StatusBar } from "./status-bar"

export function Toast(props: {
  title: string
  message: string
  zIndex?: number
  duration?: number
  tone?: "error" | "success" | "info"
  enabled?: boolean
  whenMuted?: "status" | "dialog"
  onDismiss: () => void
}) {
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  const { colors } = useTheme()
  const content = () => props.title + (props.message ? `: ${props.message}` : "")
  const longest = () =>
    Math.max(
      ...content()
        .split(/\s+/)
        .map((word) => Bun.stringWidth(word)),
    )
  const width = () =>
    Math.max(1, Math.min(Math.max(48, Math.min(longest() + 5, 72)), dimensions().width - 4, Bun.stringWidth(content()) + 5))

  const mode = createMemo<"toast" | "status" | "dialog" | "drop">((previous) => {
    if (previous && previous !== "toast") return previous
    if (props.enabled !== false) return "toast"
    return props.whenMuted ?? (props.tone === undefined || props.tone === "error" ? "status" : "drop")
  })
  createEffect(
    on(mode, (current) => {
      if (current === "drop") props.onDismiss()
      else if (current !== "dialog") {
        const timeout = setTimeout(props.onDismiss, props.duration ?? 5000)
        onCleanup(() => clearTimeout(timeout))
      }
    }),
  )

  return (
    <Switch>
      <Match when={mode() === "status"}>
        <box id="notice-status" position="absolute" bottom={1} left={0} right={0} zIndex={props.zIndex ?? 350}>
          <StatusBar error={props.tone !== "info" ? content() : undefined} context={props.tone === "info" ? content() : undefined} />
        </box>
      </Match>
      <Match when={mode() === "dialog"}>
        <NoticeDialog title={props.title} message={props.message} onDismiss={props.onDismiss} />
      </Match>
      <Match when={mode() === "toast"}>
        <box
          id="toast"
          position="absolute"
          top={2}
          right={2}
          width={width()}
          minHeight={3}
          zIndex={props.zIndex ?? 150}
          flexDirection="row"
          backgroundColor={floatingPanelColor(colors)}
        >
          <box
            width={1}
            flexShrink={0}
            backgroundColor={props.tone === "success" ? colors.green : props.tone === "info" ? colors.blue : colors.red}
          />
          <box flexGrow={1} minWidth={0} flexDirection="column" paddingTop={1} paddingBottom={1} paddingLeft={2} paddingRight={2}>
            <text
              ref={(node: TextRenderable) => wrapAtWhitespace(renderer, node, "/")}
              selectable={false}
              flexGrow={1}
              minWidth={0}
              fg={colors.text}
              wrapMode="word"
            >
              {content()}
            </text>
          </box>
        </box>
      </Match>
    </Switch>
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
