import type { BoxRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createContext, createSignal, useContext, type JSX, type Signal } from "solid-js"

// A line knows its width only after its first layout. In a list that mounts rows as they scroll into
// reach, a new row's line starts with the width the same line has in the other rows, unless the
// terminal has been resized since that was measured.
export type LineWidth = { width: number; terminal: number } | undefined
export const ListLineWidth = createContext<() => Signal<LineWidth>>()

export function ListLine(props: { fg: string; attributes?: number; children: (width: number) => JSX.Element }) {
  const renderer = useRenderer()
  const [width, setWidth] = createSignal(0)
  const shared = useContext(ListLineWidth)?.()
  const sharedWidth = () => {
    const line = shared?.[0]()
    return line?.terminal === renderer.width ? line.width : 0
  }
  let box: BoxRenderable | undefined
  const updateWidth = () => {
    setWidth(box?.width ?? 0)
    if (shared && box?.width) shared[1]({ width: box.width, terminal: renderer.width })
  }

  return (
    <box
      ref={(value) => {
        box = value
        updateWidth()
      }}
      onSizeChange={updateWidth}
      width="100%"
      height={1}
      flexShrink={0}
      overflow="hidden"
    >
      <text width="100%" height={1} wrapMode="none" truncate fg={props.fg} attributes={props.attributes}>
        {props.children(width() || sharedWidth() || renderer.width)}
      </text>
    </box>
  )
}
