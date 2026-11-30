import { TextAttributes, type InputRenderable, type TextareaRenderable } from "@opentui/core"
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import type { PullMergeDraft, PullMergeMessage, PullMergeMethod } from "../../models"
import { KeyInput, replaceEditorText, useKeyActions, useKeybindings } from "../keybindings"
import { editComposeDraftExternally } from "../external-editor"
import { mouseClick, mouseHover } from "../mouse"
import { useTheme } from "../theme"
import { Action } from "./action"
import { LoadingText } from "./loading-text"
import { MarkdownTextarea } from "./markdown-textarea"
import { insetPopupSize, Popup } from "./popup"
import { wrappedRows } from "../format"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { wrapAtWhitespace } from "../whitespace-wrap"

const labels: Record<PullMergeMethod, string> = {
  merge: "Merge pull request",
  squash: "Squash and merge",
  rebase: "Rebase and merge",
}

export function PullMergeDialog(props: {
  number: number
  headSha: string
  methods: PullMergeMethod[]
  reason?: string
  checking?: boolean
  onLoadMessage(): Promise<PullMergeDraft>
  onSubmit(method: PullMergeMethod, headSha: string, message?: PullMergeMessage): void
  onHintChange(hint: string | undefined): void
  onClose(): void
}) {
  const { colors } = useTheme()
  const keys = useKeybindings()
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  const [selected, setSelected] = createSignal(0)
  const [method, setMethod] = createSignal<PullMergeMethod>()
  const [stage, setStage] = createSignal<"methods" | "edit" | "confirm">("methods")
  const expanded = () => stage() !== "methods" && method() === "squash"
  const confirmSquash = () => stage() === "confirm" && method() === "squash"
  const popupWidth = () => (expanded() ? 86 : 64)
  const reason = () => (props.checking ? undefined : props.reason)
  const noticeRows = (width: number) => (reason() ? 1 + Math.min(8, wrappedRows(reason()!, width)) : 0)
  const confirmTextWidth = () => insetPopupSize(dimensions().width, 64) - 4
  const [message, setMessage] = createSignal<PullMergeDraft>()
  const [field, setField] = createSignal<"headline" | "body">("headline")
  const [loading, setLoading] = createSignal(false)
  const [loadError, setLoadError] = createSignal<string>()
  const [externalEditing, setExternalEditing] = createSignal(false)
  const [editorError, setEditorError] = createSignal<string>()
  let disposed = false
  let titleInput: InputRenderable | undefined
  let writer: TextareaRenderable | undefined
  const active = () => Math.min(selected(), Math.max(0, props.methods.length - 1))
  const validMessage = () => !!message()?.headline.trim() && !/[\r\n]/.test(message()!.headline)
  const available = () => !props.reason && !!method() && props.methods.includes(method()!)
  const canConfirm = () => available() && (method() !== "squash" || (validMessage() && message()?.headSha === props.headSha))
  const changeMessage = (update: Partial<PullMergeDraft>) => {
    const current = message()
    if (!current || loading()) return
    setMessage({ ...current, ...update })
  }
  const openExternalEditor = async () => {
    const draft = message()
    const title = titleInput
    const body = writer
    if (!draft || loading() || externalEditing() || !title || !body) return
    setEditorError(undefined)
    setExternalEditing(true)
    try {
      const next = await editComposeDraftExternally(renderer, { title: draft.headline, body: draft.body })
      if (disposed || title.isDestroyed || body.isDestroyed) return
      if (next.title !== title.plainText) replaceEditorText(title, next.title)
      if (next.body !== body.plainText) replaceEditorText(body, next.body)
    } catch (error) {
      if (!disposed) setEditorError(error instanceof Error ? error.message : "Could not open editor. Draft kept unchanged.")
    } finally {
      if (!disposed) {
        setExternalEditing(false)
        setField("body")
      }
    }
  }
  const loadMessage = async () => {
    if (loading() || message()) return
    setLoading(true)
    setLoadError(undefined)
    try {
      const draft = await props.onLoadMessage()
      if (!disposed) setMessage(draft)
    } catch (error) {
      if (!disposed) setLoadError(error instanceof Error ? error.message : "Could not load GitHub's commit message.")
    } finally {
      if (!disposed) setLoading(false)
    }
  }
  const choose = () => {
    const next = props.methods[active()]
    if (props.reason || !next) return
    setMethod(next)
    setStage(next === "squash" ? "edit" : "confirm")
    if (next === "squash") void loadMessage()
  }
  const reviewMessage = () => {
    if (!available() || loading() || externalEditing() || !validMessage()) return
    setStage("confirm")
  }
  const close = () => {
    if (externalEditing()) return
    if (stage() === "confirm") setStage(method() === "squash" ? "edit" : "methods")
    else if (stage() === "edit") {
      setStage("methods")
      setMessage(undefined)
      setField("headline")
      setLoadError(undefined)
      setEditorError(undefined)
    } else props.onClose()
  }
  const submit = () => {
    if (!canConfirm()) return
    props.onSubmit(method()!, props.headSha, method() === "squash" ? { headline: message()!.headline, body: message()!.body } : undefined)
  }
  createEffect(() =>
    props.onHintChange(
      stage() === "confirm"
        ? keys.hints(["dialog.confirm", "merge"], ["dialog.close", "back"])
        : stage() === "edit"
          ? externalEditing()
            ? undefined
            : loading()
              ? keys.hints(["dialog.close", "back"])
              : loadError()
                ? keys.hints(["dialog.submit", "retry"], ["dialog.close", "back"])
                : keys.hints(
                    ["dialog.submit", "review"],
                    ["dialog.close", "back"],
                    [["dialog.nextField", "dialog.previousField"], "field"],
                    ["dialog.externalEditor", "editor"],
                  )
          : keys.hints(["navigation.activate", "select"], ["dialog.close", "cancel"]),
    ),
  )
  onCleanup(() => {
    disposed = true
    props.onHintChange(undefined)
  })
  useKeyActions(
    {
      "dialog.close": close,
      "navigation.up": () => setSelected(Math.max(0, active() - 1)),
      "navigation.down": () => setSelected(Math.min(props.methods.length - 1, active() + 1)),
      "navigation.activate": choose,
      "dialog.submit": choose,
    },
    { when: () => stage() === "methods", priority: 100, modal: true },
  )
  useKeyActions({}, { when: externalEditing, priority: 200, modal: true })
  const nextField = () => setField((current) => (current === "headline" ? "body" : "headline"))
  useKeyActions(
    {
      "dialog.close": close,
      "dialog.submit": () => (loadError() ? void loadMessage() : reviewMessage()),
      "dialog.nextField": nextField,
      "dialog.previousField": nextField,
      "dialog.externalEditor": () => void openExternalEditor(),
    },
    { when: () => stage() === "edit", priority: 100, modal: true },
  )
  useKeyActions(
    {
      "dialog.close": close,
      "dialog.confirm": submit,
    },
    { when: () => stage() === "confirm", priority: 150, modal: true },
  )

  const mergePopup = (
    <Popup
      visible={!confirmSquash()}
      width={popupWidth()}
      expanded={expanded()}
      height={
        (expanded() ? 27 : stage() === "confirm" ? 10 : props.methods.length + 6) +
        noticeRows(insetPopupSize(dimensions().width, popupWidth(), expanded()) - 4)
      }
      placement="center"
      zIndex={250}
      onClose={close}
    >
      <box flexGrow={1} minHeight={0} paddingX={2} paddingBottom={1} flexDirection="column">
        <text height={1} flexShrink={0} attributes={TextAttributes.BOLD} fg={colors.text}>
          Merge PR #{props.number}
        </text>
        <text height={1} flexShrink={0} marginTop={1} fg={colors.muted}>
          Head commit: {props.headSha.slice(0, 12)}
        </text>
        <Show when={stage() === "methods"}>
          <box marginTop={1} flexDirection="column" flexShrink={0}>
            <For each={props.methods}>
              {(item, index) => {
                const hover = mouseHover(
                  () => !props.reason,
                  () => item,
                )
                return (
                  <box
                    id={`merge-method-${item}`}
                    height={1}
                    flexShrink={0}
                    backgroundColor={active() === index() || hover.hovered() ? colors.panelHover : colors.panel}
                    {...mouseClick(
                      () => {
                        setSelected(index())
                        choose()
                      },
                      () => !props.reason,
                      () => item,
                      hover,
                    )}
                  >
                    <text
                      selectable={false}
                      fg={props.reason ? colors.muted : active() === index() || hover.hovered() ? colors.blue : colors.text}
                      attributes={hover.hovered() ? TextAttributes.BOLD : TextAttributes.NONE}
                    >
                      {active() === index() ? "› " : "  "}
                      {labels[item]}
                    </text>
                  </box>
                )
              }}
            </For>
          </box>
        </Show>
        <Show when={stage() !== "methods" && method() === "squash"}>
          <box visible={stage() === "edit"} flexGrow={1} minHeight={0} flexDirection="column">
            <Show when={loading()}>
              <box marginTop={1} flexShrink={0}>
                <LoadingText text="Loading GitHub's commit message…" />
              </box>
            </Show>
            <Show when={loadError()}>
              <text marginTop={1} fg={colors.red} wrapMode="word">
                {loadError()}
              </text>
              <Action id="merge-message-retry" onActivate={() => void loadMessage()}>
                Retry loading message
              </Action>
            </Show>
            <Show when={!!message() && !loading()}>
              <text height={1} flexShrink={0} marginTop={1} fg={colors.muted}>
                Commit title
              </text>
              <KeyInput
                id="merge-message-headline"
                ref={(value) => {
                  titleInput = value
                }}
                width="100%"
                value={message()?.headline ?? ""}
                focused={stage() === "edit" && !externalEditing() && field() === "headline"}
                onMouseDown={() => setField("headline")}
                onSubmit={() => setField("body")}
                onKeyDown={(event) => {
                  if (!keys.matches(event, "editor.move-down")) return
                  event.preventDefault()
                  setField("body")
                }}
                textColor={colors.text}
                focusedTextColor={colors.text}
                backgroundColor={colors.panel}
                focusedBackgroundColor={colors.panel}
                cursorColor={colors.blue}
                onInput={(headline) => changeMessage({ headline })}
              />
              <text height={1} flexShrink={0} marginTop={1} fg={colors.muted}>
                Description (optional)
              </text>
              <MarkdownTextarea
                id="merge-message-body"
                ref={(value) => {
                  writer = value
                }}
                initialValue={message()?.body ?? ""}
                flexGrow={1}
                flexBasis={0}
                minHeight={1}
                width="100%"
                wrapMode="word"
                focused={stage() === "edit" && !externalEditing() && field() === "body"}
                onMouseDown={() => setField("body")}
                onKeyDown={(event) => {
                  if (!writer || !keys.matches(event, "editor.move-up") || writer.scrollY !== 0 || writer.visualCursor.visualRow !== 0)
                    return
                  event.preventDefault()
                  setField("headline")
                }}
                textColor={colors.text}
                focusedTextColor={colors.text}
                backgroundColor={colors.panel}
                focusedBackgroundColor={colors.panel}
                cursorColor={colors.blue}
                onContentChange={() => {
                  if (writer && stage() === "edit") changeMessage({ body: writer.plainText })
                }}
              />
            </Show>
            <Show when={editorError()}>
              <text fg={colors.red} flexShrink={0} wrapMode="word">
                {editorError()}
              </text>
            </Show>
            <box flexGrow={message() ? 0 : 1} minHeight={1} />
            <box height={1} flexShrink={0}>
              <Action
                id="merge-message-continue"
                disabled={!available() || loading() || externalEditing() || !validMessage()}
                onActivate={reviewMessage}
              >
                Continue
              </Action>
            </box>
          </box>
        </Show>
        <Show when={stage() === "confirm" && !confirmSquash()}>
          <text marginTop={1} flexShrink={0} fg={colors.text} wrapMode="word">
            {method() === "merge" ? "Merge pull request" : `${labels[method()!]} PR`} #{props.number}?
          </text>
        </Show>
        <Show when={reason()}>
          <text marginTop={1} flexShrink={0} fg={colors.yellow} wrapMode="word">
            {reason()}
          </text>
        </Show>
        <Show when={stage() === "confirm" && !confirmSquash()}>
          <box flexGrow={1} minHeight={1} />
          <box height={1} flexShrink={0} flexDirection="row">
            <Action id="merge-confirm" disabled={!canConfirm()} onActivate={submit}>
              Confirm merge
            </Action>
          </box>
        </Show>
      </box>
    </Popup>
  )

  return (
    <>
      {mergePopup}
      <Show when={confirmSquash()}>
        <Popup
          width={64}
          height={4 + wrappedRows(message()?.headline ?? "", confirmTextWidth()) + noticeRows(confirmTextWidth())}
          placement="center"
          zIndex={300}
          onClose={close}
        >
          <box flexGrow={1} minHeight={0} paddingX={2} paddingBottom={1} flexDirection="column">
            <text
              id="merge-squash-confirm-title"
              ref={(node) => wrapAtWhitespace(renderer, node)}
              minHeight={0}
              fg={colors.text}
              attributes={TextAttributes.BOLD}
              wrapMode="word"
            >
              {message()?.headline}
            </text>
            <Show when={reason()}>
              <text marginTop={1} fg={colors.yellow} wrapMode="word">
                {reason()}
              </text>
            </Show>
            <box height={1} flexShrink={0} marginTop={1}>
              <Action id="merge-confirm" disabled={!canConfirm()} onActivate={submit}>
                Confirm merge
              </Action>
            </box>
          </box>
        </Popup>
      </Show>
    </>
  )
}
