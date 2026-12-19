import { MouseButton, RGBA, type BoxRenderable, type MouseEvent, type Renderable, type ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { useKeyActions } from "../keybindings"
import { createEffect, createMemo, createSignal, Index, on, onCleanup, Show, useContext, type Accessor, type JSX } from "solid-js"
import { mouseHover, type MousePosition } from "../mouse"
import { fitText } from "../format"
import { scrollRowIntoView } from "../scroll-selection"
import { ListLine, ListLineWidth, type LineWidth } from "./list-line"
import { PaneVisible } from "./retained-pane"
import { useTheme } from "../theme"
import { createScrollbarVisibility } from "../scrollbar-visibility"
import { createRenderedSearch } from "../rendered-search"
import { useSearchTarget, useSearching } from "../search-context"

type ItemKey = string | number
// A mounted row costs memory whether or not it is on screen. A `windowed` list longer than this mounts
// only the rows around its viewport, except while a search of its page needs the rendered text of them all.
const WINDOW_ABOVE = 300

export function SelectableList<T>(props: {
  items: readonly T[]
  itemKey: (item: T) => ItemKey
  selectedItemKey?: ItemKey
  active: boolean
  hideSelection?: boolean
  dimSelection?: boolean
  // For lists that can arrive thousands of rows long at once.
  windowed?: boolean
  searchActive?: boolean
  mouseActive?: boolean
  onMouseFocus?: (event: MouseEvent) => void
  showScrollbar?: boolean
  backgroundColor?: string
  resetKey?: string | number
  empty: string
  rowHeight?: number
  endThreshold?: number
  endOnInputOnly?: boolean
  onEndReached?: () => void
  onContextMenu?: (item: T, position: MousePosition) => void
  onActivate?: (item: T) => void
  onOpenInBrowser?: (item: T) => void
  onCopy?: (item: T) => void
  onDiff?: (item: T) => void
  onSelect?: (item: T) => void
  children: (item: Accessor<T>, active: Accessor<boolean>) => JSX.Element
}) {
  const { colors } = useTheme()
  const [selectedKey, setSelectedKey] = createSignal<ItemKey>()
  const [searchSelection, setSearchSelection] = createSignal(false)
  const searchRows = new Map<number, ReturnType<typeof createRenderedSearch>>()
  const matchingRows = new Map<string, { adapter: ReturnType<typeof createRenderedSearch>; first: string }>()
  const [containerHeight, setContainerHeight] = createSignal(0)
  let selectedIndex = 0
  let mousePress: { key: ItemKey; x: number; y: number; button: number } | undefined
  const mouseActive = () => props.mouseActive ?? props.active
  let followSelection = true
  let previousResetKey = props.resetKey
  let previousItems = props.items
  let pendingTop: number | undefined
  let restoringTop = false
  let container: BoxRenderable | undefined
  let list: ScrollBoxRenderable | undefined
  const bindScrollbar = createScrollbarVisibility(() => props.showScrollbar === true)

  const rowHeight = () => props.rowHeight ?? 3
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  // Where the viewport is, or is about to be once the scrollbox has laid out the rows.
  const [scrollTop, setScrollTop] = createSignal(0)
  const searching = useSearching()
  const paneVisible = useContext(PaneVisible)
  const windowing = () => props.windowed === true && props.items.length > WINDOW_ABOVE && !(searching() && paneVisible())
  const inList = (node: Renderable | null) => {
    for (; node; node = node.parent) if (node === list) return true
    return false
  }
  const selecting = () => {
    const selection = renderer.getSelection()
    if (!selection) return false
    return inList(renderer.getSelectionContainer()) || [...selection.selectedRenderables, ...selection.touchedRenderables].some(inList)
  }
  // The mounted rows: [first, end). A screen is the most rows the viewport can show, one of them partly.
  const mounted = createMemo<readonly [number, number]>(
    (previous) => {
      const count = props.items.length
      if (!windowing()) return [0, count]
      const screen = Math.ceil(dimensions().height / rowHeight()) + 1
      const top = Math.max(0, Math.min(Math.floor(scrollTop() / rowHeight()), count - screen))
      const first = previous[0]
      const end = Math.min(previous[1], count)
      // Selected text belongs to its rows, so none of them unmounts while the selection lasts.
      const held = selecting()
      // Rows that still cover the screen stay as they are, so scrolling within them changes nothing.
      if (first <= top && top + screen <= end && (held || end - first <= 3 * screen)) return [first, end]
      const around = [Math.max(0, top - screen), Math.min(count, top + 2 * screen)] as const
      return held ? [Math.min(first, around[0]), Math.max(end, around[1])] : around
    },
    [0, 0],
    { equals: (a, b) => a[0] === b[0] && a[1] === b[1] },
  )
  const listHeight = () => Math.floor(Math.max(0, containerHeight()) / rowHeight()) * rowHeight()
  const updateContainerHeight = () => {
    const height = container?.height ?? 0
    setContainerHeight((current) => (current === height ? current : height))
  }
  // Appending a page must not reveal an unchanged selection after wheel browsing.
  const indexOfSelection = createMemo(() => {
    const key = props.selectedItemKey ?? selectedKey()
    return key === undefined ? -1 : props.items.findIndex((item) => props.itemKey(item) === key)
  })

  const revealSelection = () => {
    const index = indexOfSelection()
    let top: number | undefined
    if (followSelection && (props.active || props.selectedItemKey !== undefined) && list && index >= 0) {
      top = scrollRowIntoView(list, index, rowHeight())
      // Selection-driven scrolling emits the same native change event as the mouse.
      followSelection = true
    }
    // Before layout the scrollbox may not reach a position yet: mount the rows it is heading for. Anything
    // asked for earlier and since superseded is dropped here.
    if (list) setScrollTop(top ?? pendingTop ?? list.scrollTop)
  }

  const restoreTop = () => {
    if (!list || pendingTop === undefined) return
    restoringTop = true
    try {
      list.scrollTo(pendingTop)
      if (list.scrollTop === pendingTop) pendingTop = undefined
    } finally {
      restoringTop = false
    }
  }

  const onContentResize = () => {
    restoreTop()
    revealSelection()
  }

  const selectIndex = (index: number, fromSearch = false, follow = true) => {
    setSearchSelection(fromSearch)
    mousePress = undefined
    followSelection = follow
    if (follow) pendingTop = undefined
    if (!props.items.length) {
      selectedIndex = 0
      setSelectedKey(undefined)
      return
    }
    selectedIndex = Math.max(0, Math.min(props.items.length - 1, index))
    const item = props.items[selectedIndex]
    if (!item) return
    setSelectedKey(props.itemKey(item))
    props.onSelect?.(item)
    revealSelection()
  }

  useSearchTarget({
    id: () => `list:${props.resetKey ?? ""}`,
    active: () => props.searchActive ?? props.active,
    position: () => Math.max(0, indexOfSelection()),
    selection: () => (indexOfSelection() < 0 ? undefined : String(props.selectedItemKey ?? selectedKey())),
    search: (query) => {
      matchingRows.clear()
      return props.items.flatMap((item, index) => {
        const adapter = searchRows.get(index)
        const matches = adapter?.search(query) ?? []
        if (!adapter || !matches.length) return []
        const id = String(props.itemKey(item))
        matchingRows.set(id, { adapter, first: matches[0]!.id })
        return [{ id, position: index, reveal: () => selectIndex(index, true) }]
      })
    },
    highlight: (id) => {
      for (const [key, row] of matchingRows) row.adapter.highlight(key === id ? row.first : undefined)
    },
    clear: () => {
      for (const adapter of searchRows.values()) adapter.clear()
    },
    snapshot: () => {
      const key = props.selectedItemKey ?? selectedKey()
      const top = list?.scrollTop ?? 0
      const follow = followSelection
      return () => {
        const index = props.items.findIndex((item) => props.itemKey(item) === key)
        if (index >= 0) selectIndex(index, true)
        list?.scrollTo(top)
        followSelection = follow
      }
    },
  })

  const move = (delta: number) => {
    const next = Math.max(0, indexOfSelection()) + delta
    selectIndex(next)
    if (props.endOnInputOnly && delta > 0 && next >= props.items.length - 1) props.onEndReached?.()
  }
  const halfPage = () => Math.max(1, Math.floor(listHeight() / rowHeight() / 2))

  createEffect(() => {
    if (!mouseActive()) mousePress = undefined
  })
  useKeyboard(() => {
    mousePress = undefined
  })

  const activate = (callback: ((item: T) => void) | undefined) => {
    mousePress = undefined
    const item = props.items[indexOfSelection()]
    if (!callback || item === undefined) return false
    callback(item)
  }
  useKeyActions(
    {
      "navigation.up": () => move(-1),
      "navigation.down": () => move(1),
      "navigation.halfPageUp": () => move(-halfPage()),
      "navigation.halfPageDown": () => move(halfPage()),
      "navigation.pageUp": () => move(-Math.max(1, Math.floor(listHeight() / rowHeight()))),
      "navigation.pageDown": () => move(Math.max(1, Math.floor(listHeight() / rowHeight()))),
      "navigation.first": () => selectIndex(0),
      "navigation.last": () => move(Math.max(1, props.items.length)),
      "navigation.activate": () => activate(props.onActivate),
      "item.open": () => activate(props.onOpenInBrowser),
      "item.copy": () => activate(props.onCopy),
      "item.diff": () => activate(props.onDiff),
    },
    { when: () => props.active },
  )

  createEffect(() => {
    const items = props.items
    const resetKey = props.resetKey
    const oldItems = previousItems
    previousItems = items
    if (resetKey !== previousResetKey) {
      previousResetKey = resetKey
      pendingTop = undefined
      followSelection = true
      if (props.selectedItemKey === undefined) {
        selectIndex(0)
        return
      }
      revealSelection()
    } else if (oldItems !== items && list) {
      const top = pendingTop ?? list.scrollTop
      pendingTop = undefined
      const height = rowHeight()
      const index = Math.floor(top / height)
      const anchor = oldItems[index]
      if (top > 0 && anchor !== undefined) {
        const key = props.itemKey(anchor)
        const next = items.findIndex((item) => props.itemKey(item) === key)
        if (next >= 0) {
          const maxTop = Math.max(0, items.length * height - list.viewport.height)
          pendingTop = Math.min(next * height + (top % height), maxTop)
          restoreTop()
          revealSelection()
        }
      }
    }

    const current = indexOfSelection()
    if (current >= 0) selectedIndex = current
    else if (props.selectedItemKey === undefined)
      selectIndex(Math.min(selectedIndex, Math.max(0, items.length - 1)), false, followSelection)
  })

  createEffect(revealSelection)
  // External navigation reveals its row without emitting an onSelect feedback loop.
  // Observe only key changes so wheel browsing can leave an unchanged selection offscreen.
  createEffect(
    on(
      () => props.selectedItemKey,
      (key) => {
        if (key === undefined) return
        pendingTop = undefined
        followSelection = true
        revealSelection()
      },
    ),
  )

  const checkScrollEnd = (source: "wheel" | "scrollbar") => {
    const box = list
    if (!props.endOnInputOnly || !props.active || !box) return
    const before = box.scrollTop
    // OpenTUI applies wheel and scrollbar movement after the mouse handler.
    queueMicrotask(() => {
      if (box.isDestroyed || !props.active || !props.endOnInputOnly) return
      if (source === "scrollbar" && box.scrollTop <= before) return
      if (box.scrollTop + box.viewport.height >= box.scrollHeight) props.onEndReached?.()
    })
  }
  const onScrollChange = () => {
    if (list) setScrollTop(list.scrollTop)
    // Native wheel/scrollbar browsing may intentionally leave the selected row offscreen.
    if (restoringTop) return
    pendingTop = undefined
    followSelection = false
    if (props.endOnInputOnly || searchSelection() || !props.active || !list || list.viewport.height <= 0 || !props.items.length) return
    const lastVisibleIndex = Math.ceil((list.scrollTop + list.viewport.height) / rowHeight()) - 1
    if (lastVisibleIndex >= props.items.length - (props.endThreshold ?? 3)) props.onEndReached?.()
  }
  onCleanup(() => {
    list?.content.off("resize", onContentResize)
    list?.viewport.off("resize", revealSelection)
    list?.verticalScrollBar.off("change", onScrollChange)
  })

  createEffect(() => {
    if (props.endOnInputOnly) return
    const index = indexOfSelection()
    const threshold = props.endThreshold ?? 3
    if (!searchSelection() && props.active && (props.items.length === 0 || index >= props.items.length - threshold)) props.onEndReached?.()
  })

  // The widths of a row's lines, in the order the row creates them.
  const lineWidths: ReturnType<typeof createSignal<LineWidth>>[] = []
  const Row = (row: { item: Accessor<T>; index: number }) => {
    const active = () => !props.hideSelection && (props.selectedItemKey ?? selectedKey()) === props.itemKey(row.item())
    const hover = mouseHover(mouseActive, () => props.itemKey(row.item()))
    onCleanup(() => {
      searchRows.get(row.index)?.dispose()
      searchRows.delete(row.index)
    })
    return (
      <box
        ref={(box) => {
          searchRows.set(
            row.index,
            createRenderedSearch(box, {
              exclude: (node) => node === box.getChildren()[0],
              get matchBackground() {
                return RGBA.fromHex(colors.searchMatchBg)
              },
              get matchForeground() {
                return RGBA.fromHex(colors.searchMatchFg)
              },
              get activeBackground() {
                return RGBA.fromHex(colors.searchCurrentMatchBg)
              },
              get activeForeground() {
                return RGBA.fromHex(colors.searchCurrentMatchFg)
              },
            }),
          )
        }}
        width="100%"
        minWidth={0}
        overflow="hidden"
        height={rowHeight()}
        flexShrink={0}
        flexDirection="row"
        alignItems="flex-start"
        paddingRight={1}
        {...hover.handlers}
        opacity={active() && props.dimSelection ? 0.55 : 1}
        backgroundColor={active() ? colors.panelHover : hover.hovered() ? colors.panel : (props.backgroundColor ?? colors.canvas)}
        onMouseDown={(event) => {
          mousePress = undefined
          if (!mouseActive() || (event.button !== MouseButton.LEFT && (event.button !== MouseButton.RIGHT || !props.onContextMenu))) return
          event.preventDefault()
          event.stopPropagation()
          props.onMouseFocus?.(event)
          mousePress = { key: props.itemKey(row.item()), x: event.x, y: event.y, button: event.button }
        }}
        onMouseUp={(event) => {
          const press = mousePress
          mousePress = undefined
          const clicked = row.item()
          if (
            !press ||
            !mouseActive() ||
            event.button !== press.button ||
            press.key !== props.itemKey(clicked) ||
            press.x !== event.x ||
            press.y !== event.y
          )
            return
          event.preventDefault()
          event.stopPropagation()
          selectIndex(row.index)
          if (event.button === MouseButton.RIGHT) props.onContextMenu?.(clicked, { x: event.x, y: event.y })
          else props.onActivate?.(clicked)
        }}
      >
        <text width={2} fg={colors.blue}>
          {active() && !props.dimSelection ? "▌" : " "}
        </text>
        {props.children(row.item, active)}
      </box>
    )
  }

  return (
    <box
      ref={(value) => {
        container = value
        updateContainerHeight()
      }}
      onSizeChange={updateContainerHeight}
      flexGrow={1}
      minWidth={0}
      minHeight={0}
      flexDirection="column"
      overflow="hidden"
    >
      <scrollbox
        ref={(value) => {
          list = value
          bindScrollbar(value)
          // Resize events run after ScrollBox updates its viewport and scrollbar bounds.
          list.content.on("resize", onContentResize)
          list.viewport.on("resize", revealSelection)
          list.verticalScrollBar.on("change", onScrollChange)
        }}
        focusable={false}
        scrollbarOptions={{
          trackOptions: {
            onMouse: (event) => {
              if (event.type === "down" || event.type === "drag") checkScrollEnd("scrollbar")
              if (event.type === "down" && event.button === MouseButton.LEFT && mouseActive()) {
                setSearchSelection(false)
                props.onMouseFocus?.(event)
              }
            },
          },
        }}
        onMouse={(event) => {
          // The previous hit target's hover-out can arrive after a new press at these cells.
          if (event.type === "out" && mousePress?.x === event.x && mousePress?.y === event.y) return
          if (event.type === "down" || event.type === "up" || event.type === "drag" || event.type === "scroll" || event.type === "out")
            mousePress = undefined
        }}
        onMouseScroll={(event) => {
          setSearchSelection(false)
          if (mouseActive()) props.onMouseFocus?.(event)
          event.stopPropagation()
          // An underfilled list or a wheel at the bottom may not emit a position change.
          if (event.scroll?.direction !== "down" || event.modifiers.shift) return
          if (props.endOnInputOnly) checkScrollEnd("wheel")
          else if (list && list.scrollTop + list.viewport.height >= list.scrollHeight) onScrollChange()
        }}
        height={listHeight()}
        flexShrink={0}
        minHeight={0}
        backgroundColor={props.backgroundColor ?? colors.canvas}
        scrollX={false}
        scrollY
      >
        <Show
          when={props.items.length > 0}
          fallback={
            <box width="100%" minWidth={0} height={rowHeight()} alignItems="center" paddingLeft={2}>
              <ListLine fg={colors.muted}>{(width) => fitText(props.empty, width)}</ListLine>
            </box>
          }
        >
          <Show when={mounted()[0] > 0}>
            <box height={mounted()[0] * rowHeight()} flexShrink={0} />
          </Show>
          <Index each={props.items}>
            {(item, index) =>
              props.windowed ? (
                <Show when={mounted()[0] <= index && index < mounted()[1]}>
                  {(() => {
                    let line = 0
                    return (
                      <ListLineWidth.Provider value={() => (lineWidths[line++] ??= createSignal<LineWidth>())}>
                        <Row item={item} index={index} />
                      </ListLineWidth.Provider>
                    )
                  })()}
                </Show>
              ) : (
                <Row item={item} index={index} />
              )
            }
          </Index>
          <Show when={mounted()[1] < props.items.length}>
            <box height={(props.items.length - mounted()[1]) * rowHeight()} flexShrink={0} />
          </Show>
        </Show>
      </scrollbox>
      <box flexGrow={1} minHeight={0} />
    </box>
  )
}
