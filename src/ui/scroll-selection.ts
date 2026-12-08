import type { ScrollBoxRenderable } from "@opentui/core"

export function scrollRowIntoView(list: ScrollBoxRenderable | undefined, index: number, rowHeight: number) {
  if (!list) return
  const rowTop = index * rowHeight
  const rowBottom = rowTop + rowHeight
  const viewportTop = list.scrollTop
  const viewportBottom = viewportTop + list.viewport.height

  // Returns where it asked to scroll. Before layout the scrollbox may not be able to go that far yet.
  const top = rowTop < viewportTop ? rowTop : rowBottom > viewportBottom ? Math.max(0, rowBottom - list.viewport.height) : undefined
  if (top !== undefined) list.scrollTo(top)
  return top
}
