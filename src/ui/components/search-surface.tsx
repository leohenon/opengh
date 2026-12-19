import { RGBA, type BoxRenderable } from "@opentui/core"
import { onCleanup, useContext, type JSX } from "solid-js"
import { createRenderedSearch } from "../rendered-search"
import { useSearchTarget } from "../search-context"
import { PaneVisible } from "./retained-pane"
import { useTheme } from "../theme"

export function SearchSurface(props: { active: boolean; searchActive?: boolean; searchId?: string; children: JSX.Element }) {
  const { colors } = useTheme()
  const parentVisible = useContext(PaneVisible)
  const visible = () => parentVisible() && props.active
  let adapter: ReturnType<typeof createRenderedSearch> | undefined
  useSearchTarget({
    fallback: props.searchId === undefined,
    id: () => props.searchId ?? "page",
    active: () => visible() && props.searchActive !== false,
    search: (query) => adapter?.search(query) ?? [],
    highlight: (id) => adapter?.highlight(id),
    clear: () => adapter?.clear(),
    snapshot: () => adapter?.snapshot() ?? (() => {}),
    position: () => adapter?.position() ?? 0,
  })
  onCleanup(() => adapter?.dispose())
  return (
    <PaneVisible.Provider value={visible}>
      <box
        ref={(root: BoxRenderable) => {
          adapter = createRenderedSearch(root, {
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
          })
        }}
        visible={props.active}
        flexGrow={1}
        minHeight={0}
        flexDirection="column"
      >
        {props.children}
      </box>
    </PaneVisible.Provider>
  )
}
