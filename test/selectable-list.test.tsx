import { afterEach, describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { ScrollBoxRenderable, type Renderable } from "@opentui/core"
import { createSignal } from "solid-js"
import { App } from "../src/ui/app"
import { githubDataFixture, repositoryOperationsFixture } from "./fixtures/github-data"
import { SelectableList } from "../src/ui/components/selectable-list"
import { KeybindingsProvider } from "../src/ui/keybindings"
import { SearchProvider } from "../src/ui/search-context"

const active: Array<{ renderer: { destroy(): void; isDestroyed: boolean } }> = []
afterEach(() => {
  for (const setup of active.splice(0)) if (!setup.renderer.isDestroyed) setup.renderer.destroy()
})

function visibleRows(frame: string) {
  return frame.split("\n").filter((row) => /row \d/.test(row))
}

describe("SelectableList", () => {
  test("full-row clicks activate once on release while drags, nested controls, and stale presses do not", async () => {
    const [items, setItems] = createSignal(Array.from({ length: 3 }, (_, id) => ({ id, label: `row ${id}` })))
    const [interactive, setInteractive] = createSignal(true)
    const activated: number[] = []
    let selected = -1
    let nested = 0
    const view = await testRender(
      () => (
        <SelectableList
          items={items()}
          itemKey={(item) => item.id}
          active={interactive()}
          empty="empty"
          onSelect={(item) => {
            selected = item.id
          }}
          onActivate={(item) => {
            activated.push(item.id)
          }}
        >
          {(item) => (
            <box flexGrow={1} flexDirection="column">
              <text>{item().label}</text>
              <text
                onMouseDown={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  if (event.button === 0) nested++
                }}
              >
                Nested action
              </text>
            </box>
          )}
        </SelectableList>
      ),
      { width: 50, height: 11 },
    )
    active.push(view)
    await view.flush()

    await view.mockMouse.pressDown(49, 5) // The second row's trailing blank line and padding.
    await view.flush()
    expect(activated).toEqual([])
    await view.mockMouse.release(49, 5)
    await view.flush()
    expect(activated).toEqual([1])
    expect(selected).toBe(1)
    expect(view.renderer.currentFocusedRenderable).toBeNull()
    for (const button of [1, 2] as const) await view.mockMouse.click(4, 0, button)
    await view.mockMouse.drag(4, 0, 9, 0) // Selecting text must not open the row.
    await view.mockMouse.drag(49, 8, 48, 6)
    await view.mockMouse.click(4, 1)
    await view.flush()
    expect(nested).toBe(1)
    expect(activated).toEqual([1])
    expect(selected).toBe(1)

    await view.mockMouse.pressDown(4, 6)
    setItems((current) => [...current.slice(0, 2), { id: 9, label: "row 9" }])
    await view.flush()
    await view.mockMouse.release(4, 6)
    expect(activated).toEqual([1]) // Index re-use during refresh must not activate a different key.
    await view.mockMouse.pressDown(49, 2)
    setInteractive(false)
    await view.flush()
    setInteractive(true)
    await view.flush()
    await view.mockMouse.release(49, 2)
    expect(activated).toEqual([1])
    setInteractive(false)
    await view.mockMouse.click(4, 3)
    expect(activated).toEqual([1])
    setInteractive(true)
    view.mockInput.pressArrow("down")
    await view.flush()
    expect(selected).toBe(9)
    await view.mockMouse.pressDown(4, 0)
    await view.flush() // Hover-out from the previous row must not cancel this new press.
    await view.mockMouse.release(4, 0)
    await view.flush()
    expect(activated).toEqual([1, 0])
    expect(selected).toBe(0)
  })

  test("wheel browsing paginates without changing selection or jumping when a page appends", async () => {
    const rows = Array.from({ length: 60 }, (_, id) => ({ id, label: `row ${id}` }))
    const [items, setItems] = createSignal(rows.slice(0, 30))
    const [interactive, setInteractive] = createSignal(true)
    let selected = -1
    let endCalls = 0
    const view = await testRender(
      () => (
        <SelectableList
          items={items()}
          itemKey={(item) => item.id}
          active={interactive()}
          showScrollbar={false}
          empty="empty"
          onSelect={(item) => {
            selected = item.id
          }}
          onEndReached={() => {
            endCalls++
          }}
        >
          {(item) => <text>{item().label}</text>}
        </SelectableList>
      ),
      { width: 50, height: 17 },
    )
    active.push(view)
    await view.flush()
    const list = view.renderer.root.getChildren()[0]!.getChildren()[0] as ScrollBoxRenderable
    expect(list).toBeInstanceOf(ScrollBoxRenderable)
    expect(endCalls).toBe(0)

    for (let step = 0; step < 80 && endCalls === 0; step++) {
      await view.mockMouse.scroll(10, 7, "down", { delayMs: 0 })
      await view.flush()
    }
    expect(endCalls).toBeGreaterThan(0)
    expect(selected).toBe(0)
    const scrollTop = list.scrollTop
    expect(scrollTop).toBeGreaterThan(0)
    const visible = visibleRows(view.captureCharFrame())
    setInteractive(false)
    await view.flush()
    setInteractive(true)
    await view.flush()
    expect(list.scrollTop).toBe(scrollTop)
    setItems(rows)
    await view.flush()
    expect(list.scrollTop).toBe(scrollTop)
    expect(visibleRows(view.captureCharFrame())).toEqual(visible)

    await view.mockMouse.scroll(10, 7, "up")
    await view.flush()
    expect(list.scrollTop).toBeLessThan(scrollTop)
    const clicked = Math.floor((list.scrollTop + 7 - list.viewport.y) / 3)
    await view.mockMouse.click(10, 7)
    expect(selected).toBe(clicked)
    expect(view.renderer.currentFocusedRenderable).toBeNull()
    view.mockInput.pressArrow("down")
    await view.flush()
    expect(selected).toBe(clicked + 1)
    expect(
      view
        .captureCharFrame()
        .split("\n")
        .find((row) => row.includes(`row ${clicked + 1}`)),
    ).toContain("▌")

    setInteractive(false)
    const calls = endCalls
    list.scrollTo(list.scrollHeight)
    await view.mockMouse.scroll(10, 7, "down")
    await view.flush()
    expect(endCalls).toBe(calls)

    setItems(rows.slice(0, 5))
    setInteractive(true)
    await view.flush()
    expect(list.scrollTop).toBe(0)
    const beforeUnderfilledWheel = endCalls
    await view.mockMouse.scroll(10, 7, "down")
    await view.flush()
    expect(endCalls).toBeGreaterThan(beforeUnderfilledWheel)
  })

  test("input-only pagination waits for the bottom and never chains on new results", async () => {
    const [items, setItems] = createSignal([0, 1, 2, 3, 4, 5])
    let loads = 0
    const view = await testRender(
      () => (
        <SelectableList items={items()} itemKey={(id) => id} active empty="empty" endOnInputOnly onEndReached={() => loads++}>
          {(item) => <text>{`row ${item()}`}</text>}
        </SelectableList>
      ),
      { width: 50, height: 9 },
    )
    active.push(view)
    await view.flush()
    const list = view.renderer.root.getChildren()[0]!.getChildren()[0] as ScrollBoxRenderable
    for (let step = 0; step < 20 && list.scrollTop + list.viewport.height < list.scrollHeight; step++) {
      expect(loads).toBe(0)
      await view.mockMouse.scroll(5, 4, "down", { delayMs: 0 })
      await view.flush()
    }
    expect(loads).toBe(1)
    setItems([...items()])
    await view.flush()
    expect(loads).toBe(1)
    view.mockInput.pressKey("G")
    await view.flush()
    expect(loads).toBe(2)
    setItems([...items(), 6])
    await view.flush()
    expect(loads).toBe(2)
    view.mockInput.pressKey("j")
    await view.flush()
    expect(loads).toBe(3)
  })

  test("a refresh keeps the browsed row and line offset through prepends and reorders", async () => {
    const rows = Array.from({ length: 30 }, (_, id) => ({ id }))
    const [items, setItems] = createSignal(rows)
    const [filter, setFilter] = createSignal("all")
    let selected = -1
    let endCalls = 0
    const view = await testRender(
      () => (
        <SelectableList
          items={items()}
          itemKey={(item) => item.id}
          resetKey={filter()}
          active
          empty="empty"
          onSelect={(item) => {
            selected = item.id
          }}
          onEndReached={() => endCalls++}
        >
          {(item) => <text>{`row ${item().id}`}</text>}
        </SelectableList>
      ),
      { width: 50, height: 15 },
    )
    active.push(view)
    await view.flush()
    const list = view.renderer.root.getChildren()[0]!.getChildren()[0] as ScrollBoxRenderable
    list.scrollTo(13)
    await view.flush()
    const frame = view.captureCharFrame()
    setItems([{ id: 31 }, { id: 30 }, ...rows])
    await view.flush()
    expect(list.scrollTop).toBe(19)
    expect(view.captureCharFrame()).toBe(frame)
    setItems([...rows.slice(10), { id: 31 }, { id: 30 }, ...rows.slice(0, 10)])
    await view.flush()
    expect(list.scrollTop).toBe(79)
    expect(view.captureCharFrame()).toBe(frame)
    expect(selected).toBe(0)
    const calls = endCalls
    setItems([...Array.from({ length: 10 }, (_, i) => ({ id: 40 + i })), ...items()])
    await view.flush()
    expect(list.scrollTop).toBe(109)
    expect(view.captureCharFrame()).toBe(frame)
    expect(endCalls).toBe(calls)
    setItems(items().map((item) => (item.id === 0 ? { id: 99 } : item)))
    await view.flush()
    expect(selected).toBe(99)
    expect(view.captureCharFrame()).toBe(frame)
    view.mockInput.pressKey("j")
    await view.flush()
    expect(selected).toBe(1)
    expect(visibleRows(view.captureCharFrame()).find((line) => line.includes("row 1"))).toContain("▌")
    list.scrollTo(13)
    setFilter("open")
    await view.flush()
    expect(list.scrollTop).toBe(0)
    expect(selected).toBe(items()[0]!.id)
  })

  test("shows ready rows on the first frame when a hidden list becomes visible", async () => {
    const view = await testRender(() => <App data={githubDataFixture} operations={repositoryOperationsFixture} />, {
      width: 100,
      height: 24,
    })
    active.push(view)
    await view.flush()
    expect(view.captureCharFrame()).not.toContain("avoid duplicate key events")
    let first = ""
    view.renderer.once("frame", () => {
      first = view.captureCharFrame()
    })
    view.mockInput.pressKey("2")
    await view.flush()
    expect(first).toContain("avoid duplicate key events")
  })

  test("renders only complete rows for its measured viewport", async () => {
    const items = Array.from({ length: 8 }, (_, id) => ({ id, label: `row ${id}` }))
    const view = await testRender(
      () => (
        <box width="100%" height="100%">
          <SelectableList items={items} itemKey={(item) => item.id} active empty="empty">
            {(item) => <text>{item().label}</text>}
          </SelectableList>
        </box>
      ),
      { width: 50, height: 17 },
    )
    active.push(view)
    await view.flush()

    expect(visibleRows(view.captureCharFrame())).toHaveLength(5)

    for (let index = 0; index < 4; index++) {
      view.mockInput.pressKey("j")
      await view.flush()
    }

    const frame = view.captureCharFrame()
    expect(visibleRows(frame)).toHaveLength(5)
    expect(frame).toContain("row 4")
    expect(frame.split("▌").length - 1).toBe(1)

    view.mockInput.pressKey("g", { shift: true })
    await view.flush()
    expect(view.captureCharFrame()).toContain("row 7")

    view.renderer.resize(50, 8)
    await view.flush()
    expect(
      view
        .captureCharFrame()
        .split("\n")
        .find((row) => row.includes("row 7")),
    ).toContain("▌")

    view.renderer.resize(50, 17)
    await view.flush()
    view.mockInput.pressKey("g")
    await view.flush()
    expect(view.captureCharFrame()).toContain("row 0")

    view.mockInput.pressKey("d")
    await view.flush()
    expect(
      view
        .captureCharFrame()
        .split("\n")
        .find((row) => row.includes("row 2")),
    ).toContain("▌")

    view.mockInput.pressKey("u")
    await view.flush()
    expect(
      view
        .captureCharFrame()
        .split("\n")
        .find((row) => row.includes("row 0")),
    ).toContain("▌")
  })
})

describe("a windowed list longer than 300 rows", () => {
  const find = (node: Renderable): ScrollBoxRenderable | undefined =>
    node instanceof ScrollBoxRenderable ? node : node.getChildren().map(find).find(Boolean)
  const mounted = (list: ScrollBoxRenderable) => list.content.getChildren().filter((row) => row.getChildren().length).length

  test("mounts only the rows around its viewport, and behaves as if every row were there", async () => {
    const all = Array.from({ length: 1030 }, (_, id) => ({ id, label: `row ${id}` }))
    const [items, setItems] = createSignal(all.slice(0, 1000))
    let selected = -1
    const activated: number[] = []
    const view = await testRender(
      () => (
        <KeybindingsProvider>
          <box height="100%" flexDirection="column">
            <SearchProvider identity="list" enabled>
              <SelectableList
                windowed
                items={items()}
                itemKey={(item) => item.id}
                active
                rowHeight={1}
                showScrollbar={false}
                empty="empty"
                onSelect={(item) => {
                  selected = item.id
                }}
                onActivate={(item) => {
                  activated.push(item.id)
                }}
              >
                {(item) => <text>{item().label}</text>}
              </SelectableList>
            </SearchProvider>
          </box>
        </KeybindingsProvider>
      ),
      { width: 50, height: 12 },
    )
    active.push(view)
    await view.flush()
    const list = find(view.renderer.root)!
    // The frame must show exactly the rows a fully mounted list would at this scroll position.
    const expectRows = () => {
      const shown = visibleRows(view.captureCharFrame()).map((row) => Number(/row (\d+)/.exec(row)![1]))
      expect(shown).toEqual(Array.from({ length: list.viewport.height }, (_, index) => list.scrollTop + index))
      expect(mounted(list)).toBeLessThanOrEqual(3 * 13) // Three screens of rows at most, not a thousand.
    }
    const press = async (key: string) => {
      view.mockInput.pressKey(key)
      await view.flush()
    }

    expect(list.scrollHeight).toBe(1000)
    expectRows()
    const rows = list.content.getChildren().map((row) => row.id)
    await view.mockMouse.scroll(10, 5, "down", { delayMs: 0 })
    await view.flush()
    expectRows()
    expect(list.content.getChildren().map((row) => row.id)).toEqual(rows) // Scrolling within the mounted rows remounts none.
    await press("G")
    expect(selected).toBe(999)
    expect(list.scrollTop).toBe(1000 - list.viewport.height)
    expectRows()
    for (let step = 0; step < 40; step++) {
      await press("k")
      expectRows()
    }
    expect(selected).toBe(959)
    await press("g")
    expect(selected).toBe(0)
    expectRows()
    for (let step = 0; step < 30; step++) {
      await view.mockMouse.scroll(10, 5, "down", { delayMs: 0 })
      await view.flush()
      expectRows()
    }
    expect(list.scrollTop).toBeGreaterThan(26) // Past the rows mounted at the top, by the wheel alone.
    expect(selected).toBe(0)
    await view.mockMouse.click(10, list.viewport.y + 4)
    expect(selected).toBe(list.scrollTop + 4)
    expect(activated).toEqual([selected])
    await press("j")
    expect(selected).toBe(activated[0]! + 1)

    // A page appended while browsing keeps the viewport where it was.
    const top = list.scrollTop
    setItems(all)
    await view.flush()
    expect(list.scrollTop).toBe(top)
    expect(list.scrollHeight).toBe(1030)
    expectRows()

    // Search reads rendered rows, so starting one mounts them all and finds a row that was not mounted.
    await press("/")
    expect(mounted(list)).toBe(1030)
    await view.mockInput.typeText("row 1017")
    await view.flush()
    expect(selected).toBe(1017)
    expect(view.captureCharFrame()).toContain("1/1")
    expect(
      view
        .captureCharFrame()
        .split("\n")
        .find((row) => row.includes("▌")),
    ).toContain("row 1017")
  })

  test("shows the right rows on the first frame after its selection or its items move far away", async () => {
    const long = Array.from({ length: 530 }, (_, id) => ({ id, label: `row ${id}` }))
    const [state, setState] = createSignal({ items: long, key: "long", selected: 498 })
    const view = await testRender(
      () => (
        <SelectableList
          windowed
          items={state().items}
          itemKey={(item) => item.id}
          selectedItemKey={state().selected}
          resetKey={state().key}
          active
          rowHeight={1}
          empty="empty"
        >
          {(item) => <text>{item().label}</text>}
        </SelectableList>
      ),
      { width: 50, height: 13 },
    )
    active.push(view)
    const selectedRow = () =>
      view
        .captureCharFrame()
        .split("\n")
        .find((row) => row.includes("▌"))
    // One frame each: a later frame would hide rows that were mounted too late for the first.
    await view.renderOnce()
    expect(selectedRow()).toContain("row 498")
    setState({ items: long.slice(0, 3), key: "short", selected: 1 })
    await view.flush()
    setState({ items: long, key: "long", selected: 529 }) // As Back does from a small folder to a long one.
    await view.renderOnce()
    expect(selectedRow()).toContain("row 529")
    expect(visibleRows(view.captureCharFrame()).at(-1)).toContain("row 529")
    expect(mounted(find(view.renderer.root)!)).toBeLessThan(60)
    // Two filter edits before layout: the first reveal is superseded by one already in view.
    setState({ items: long.slice(0, 350), key: "filter", selected: 345 })
    await view.flush()
    setState({ items: long, key: "filter", selected: 498 })
    setState({ items: long, key: "filter", selected: 345 })
    await view.renderOnce()
    expect(selectedRow()).toContain("row 345")
  })

  test("keeps selected text while its rows scroll out of reach", async () => {
    const view = await testRender(
      () => (
        <SelectableList
          windowed
          items={Array.from({ length: 530 }, (_, id) => ({ id }))}
          itemKey={(item) => item.id}
          active
          rowHeight={1}
          empty="empty"
        >
          {(item) => <text>{item().id} hello world</text>}
        </SelectableList>
      ),
      { width: 50, height: 13 },
    )
    active.push(view)
    await view.flush()
    const list = find(view.renderer.root)!
    const wheel = async (direction: "up" | "down", count: number) => {
      for (let step = 0; step < count; step++) {
        await view.mockMouse.scroll(15, 6, direction, { delayMs: 0 })
        await view.flush()
      }
    }
    await wheel("down", 20)
    await view.mockMouse.pressDown(5, 6)
    await view.mockMouse.emitMouseEvent("drag", 15, 6)
    await view.flush()
    const text = view.renderer.getSelection()?.getSelectedText()
    expect(text).toBeTruthy()
    await wheel("down", 70) // With the button still held, well past the rows that were mounted.
    expect(view.renderer.getSelection()?.getSelectedText()).toBe(text)
    await view.mockMouse.release(15, 6)
    await wheel("up", 70)
    expect(view.renderer.getSelection()?.getSelectedText()).toBe(text)
    expect(mounted(list)).toBeGreaterThan(100) // Its rows stayed, along with those scrolled through.
    view.renderer.clearSelection()
    await wheel("down", 40)
    expect(mounted(list)).toBeLessThanOrEqual(3 * 14)
  })

  test("is rendered whole at 300 rows, and without `windowed` at any length", async () => {
    for (const [count, windowed] of [
      [300, true],
      [500, false],
    ] as const) {
      const view = await testRender(
        () => (
          <SelectableList
            windowed={windowed}
            items={Array.from({ length: count }, (_, id) => ({ id }))}
            itemKey={(item) => item.id}
            active
            rowHeight={1}
            empty="empty"
          >
            {(item) => <text>row {item().id}</text>}
          </SelectableList>
        ),
        { width: 50, height: 12 },
      )
      active.push(view)
      await view.flush()
      const list = find(view.renderer.root)!
      expect(list.content.getChildren()).toHaveLength(count)
      expect(mounted(list)).toBe(count)
    }
  })
})
