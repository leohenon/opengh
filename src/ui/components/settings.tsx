import { CliRenderEvents, RGBA, TextAttributes, type ScrollBoxRenderable } from "@opentui/core"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js"
import type { Config } from "../../config"
import { mouseClick, mouseHover } from "../mouse"
import { useTheme } from "../theme"
import { Action } from "./action"
import { Popup } from "./popup"
import { ThemePicker } from "./theme-picker"
import { useKeyActions, useKeybindings } from "../keybindings"
import { createRenderedSearch } from "../rendered-search"
import { useSearchTarget } from "../search-context"

type Setting =
  | "tab-shortcuts"
  | "theme"
  | "color-mode"
  | "reduced-motion"
  | "markdown-style"
  | "render-images"
  | "scrollbars"
  | "page-width"
  | "details-placement"
  | "status-bar-hints"
  | "show-toasts"
  | "icon-style"
  | "compact-header"
  | "hide-documents-tab"
  | "tab-counts"
  | "diff-layout"
  | "diff-wrap"
  | "diff-fullscreen"
  | "copy-on-select"

const sectionOrder = ["Appearance", "Layout", "Usability", "Diffs"] as const
type Section = (typeof sectionOrder)[number]
const sectionSettings: Record<Section, readonly Setting[]> = {
  Appearance: ["theme", "color-mode", "markdown-style", "render-images"],
  Layout: ["compact-header", "tab-counts", "hide-documents-tab", "page-width", "details-placement"],
  Usability: ["icon-style", "status-bar-hints", "scrollbars", "reduced-motion", "tab-shortcuts", "copy-on-select", "show-toasts"],
  Diffs: ["diff-layout", "diff-wrap", "diff-fullscreen"],
}
const settingOrder = sectionOrder.flatMap((section) => sectionSettings[section])
const settingDefinitions: Record<Setting, { title: string; value: (config: Config) => string }> = {
  theme: { title: "Theme", value: (config) => config.theme },
  "color-mode": { title: "Color mode", value: (config) => config.colorMode },
  "markdown-style": { title: "Markdown style", value: (config) => config.markdownStyle },
  "render-images": { title: "Render images", value: (config) => (config.renderImages ? "on" : "off") },
  "compact-header": { title: "Compact header", value: (config) => (config.compactHeader ? "on" : "off") },
  "tab-shortcuts": { title: "Tab shortcuts", value: (config) => (config.showTabShortcuts ? "on" : "off") },
  "tab-counts": { title: "Tab counts", value: (config) => (config.showTabCounts ? "on" : "off") },
  "hide-documents-tab": { title: "Document tabs", value: (config) => (config.hideDocumentsTab ? "off" : "on") },
  "page-width": { title: "Page width", value: (config) => config.pageWidth },
  "details-placement": { title: "Details placement", value: (config) => config.detailsPlacement },
  "icon-style": {
    title: "Icon style",
    value: (config) => (config.iconStyle === "nerd" ? "Nerd Font" : config.iconStyle === "none" ? "None" : "Unicode"),
  },
  "status-bar-hints": { title: "Shortcut hints", value: (config) => (config.showStatusBarHints ? "on" : "off") },
  scrollbars: { title: "Scrollbars", value: (config) => (config.showScrollbars ? "on" : "off") },
  "reduced-motion": { title: "Reduced motion", value: (config) => (config.reducedMotion ? "on" : "off") },
  "copy-on-select": { title: "Copy on selection", value: (config) => (config.copyOnSelect ? "on" : "off") },
  "show-toasts": { title: "Show toasts", value: (config) => (config.showToasts ? "on" : "off") },
  "diff-layout": { title: "Diff layout", value: (config) => config.diffLayout },
  "diff-wrap": { title: "Diff wrapping", value: (config) => (config.diffWrap ? "on" : "off") },
  "diff-fullscreen": { title: "Fullscreen diffs", value: (config) => (config.diffFullscreen ? "on" : "off") },
}
const diffLayoutValues = ["auto", "split", "unified"] as const
const colorModeValues = ["system", "dark", "light"] as const

export function Settings(props: {
  config: Config
  saving?: boolean
  loadError?: string
  onChange: (config: Config) => Promise<void>
  onHintChange?: (hint: string | undefined) => void
  onClose: () => void
}) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const keys = useKeybindings()
  const theme = useTheme()
  const { colors } = theme
  let settingsScroll: ScrollBoxRenderable | undefined
  let descriptionScroll: ScrollBoxRenderable | undefined
  const [screen, setScreen] = createSignal<"settings" | "themes">("settings")
  const [selected, setSelected] = createSignal<Setting>("theme")
  createEffect(on(selected, () => descriptionScroll?.scrollTo(0)))
  const [saving, setSaving] = createSignal(false)
  const busy = () => saving() || props.saving === true
  const [error, setError] = createSignal("")
  const rowHeight = () => 1
  const popupHeight = () => settingOrder.length * rowHeight() + 11 + (sectionOrder.length - 1) * 3
  const split = () => dimensions().width >= 110
  createEffect(() =>
    props.onHintChange?.(
      screen() === "themes"
        ? keys.hints(["picker.accept", "confirm"], ["dialog.close", "back"])
        : keys.hints(
            ["navigation.activate", selected() === "theme" ? "open" : "change"],
            ["dialog.close", "close"],
            ["search.start", "search"],
          ),
    ),
  )
  onCleanup(() => props.onHintChange?.(undefined))
  const revealSetting = () => {
    if (selected() === settingOrder[0]) settingsScroll?.scrollTo(0)
    else settingsScroll?.scrollChildIntoView(`setting-${selected()}`)
  }
  createEffect(
    on(
      () => [rowHeight(), dimensions().height],
      () => {
        renderer.once(CliRenderEvents.FRAME, revealSetting)
        renderer.requestRender()
        onCleanup(() => renderer.off(CliRenderEvents.FRAME, revealSetting))
      },
    ),
  )
  const searchRows = new Map<Setting, ReturnType<typeof createRenderedSearch>>()
  const matchingRows = new Map<Setting, string>()
  useSearchTarget({
    scope: "settings",
    id: () => "settings",
    active: () => screen() === "settings" && !busy(),
    position: () => settingOrder.indexOf(selected()),
    selection: selected,
    search(query) {
      matchingRows.clear()
      return settingOrder.flatMap((setting, index) => {
        const matches = searchRows.get(setting)?.search(query) ?? []
        if (!matches.length) return []
        matchingRows.set(setting, matches[0]!.id)
        return [
          {
            id: setting,
            position: index,
            reveal() {
              setSelected(setting)
              revealSetting()
            },
          },
        ]
      })
    },
    highlight(id) {
      for (const [setting, first] of matchingRows) searchRows.get(setting)?.highlight(setting === id ? first : undefined)
    },
    clear() {
      for (const row of searchRows.values()) row.clear()
    },
    snapshot() {
      const setting = selected()
      const top = settingsScroll?.scrollTop ?? 0
      return () => {
        setSelected(setting)
        if (settingsScroll && !settingsScroll.isDestroyed) settingsScroll.scrollTo(top)
      }
    },
  })
  const moveSetting = (delta: number) => {
    const current = settingOrder.indexOf(selected())
    setSelected(settingOrder[Math.max(0, Math.min(settingOrder.length - 1, current + delta))]!)
    revealSetting()
  }

  const toggleBoolean = async (
    key:
      | "renderImages"
      | "reducedMotion"
      | "copyOnSelect"
      | "showToasts"
      | "showScrollbars"
      | "showStatusBarHints"
      | "compactHeader"
      | "hideDocumentsTab"
      | "showTabCounts"
      | "showTabShortcuts"
      | "diffWrap"
      | "diffFullscreen",
  ) => {
    if (busy()) return
    setSaving(true)
    setError("")
    try {
      await props.onChange({ ...props.config, [key]: !props.config[key] })
    } catch (error) {
      setError(error instanceof Error ? error.message : "Settings save failed")
    } finally {
      setSaving(false)
    }
  }

  const changeColorMode = async (direction: number) => {
    if (busy()) return
    const current = colorModeValues.indexOf(props.config.colorMode)
    const next = colorModeValues[(current + direction + colorModeValues.length) % colorModeValues.length]!
    setSaving(true)
    setError("")
    try {
      await props.onChange({ ...props.config, colorMode: next })
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save settings")
    } finally {
      setSaving(false)
    }
  }

  const changeDiffLayout = async (direction: number) => {
    if (busy()) return
    const current = diffLayoutValues.indexOf(props.config.diffLayout)
    const next = diffLayoutValues[(current + direction + diffLayoutValues.length) % diffLayoutValues.length]!
    setSaving(true)
    setError("")
    try {
      await props.onChange({ ...props.config, diffLayout: next })
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save settings")
    } finally {
      setSaving(false)
    }
  }

  const changeMarkdownStyle = async () => {
    if (busy()) return
    setSaving(true)
    setError("")
    try {
      await props.onChange({ ...props.config, markdownStyle: props.config.markdownStyle === "rich" ? "minimal" : "rich" })
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save settings")
    } finally {
      setSaving(false)
    }
  }

  const changePageWidth = async () => {
    if (busy()) return
    setSaving(true)
    setError("")
    try {
      await props.onChange({ ...props.config, pageWidth: props.config.pageWidth === "centered" ? "wide" : "centered" })
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save settings")
    } finally {
      setSaving(false)
    }
  }

  const changeDetailsPlacement = async () => {
    if (busy()) return
    setSaving(true)
    setError("")
    try {
      await props.onChange({ ...props.config, detailsPlacement: props.config.detailsPlacement === "inline" ? "auto" : "inline" })
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save settings")
    } finally {
      setSaving(false)
    }
  }

  const changeIconStyle = async () => {
    if (busy()) return
    setSaving(true)
    setError("")
    try {
      await props.onChange({
        ...props.config,
        iconStyle: props.config.iconStyle === "unicode" ? "nerd" : props.config.iconStyle === "nerd" ? "none" : "unicode",
      })
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save settings")
    } finally {
      setSaving(false)
    }
  }

  const openThemes = () => {
    setError("")
    setScreen("themes")
  }
  const closeThemes = () => {
    theme.preview()
    setScreen("settings")
  }
  const requestClose = () => {
    if (busy()) return
    if (screen() === "themes") closeThemes()
    else props.onClose()
  }

  const changeSetting = (setting: Setting, direction: number) => {
    if (busy()) return
    setSelected(setting)
    revealSetting()
    switch (setting) {
      case "theme":
        openThemes()
        break
      case "color-mode":
        void changeColorMode(direction)
        break
      case "reduced-motion":
        void toggleBoolean("reducedMotion")
        break
      case "copy-on-select":
        void toggleBoolean("copyOnSelect")
        break
      case "show-toasts":
        void toggleBoolean("showToasts")
        break
      case "render-images":
        void toggleBoolean("renderImages")
        break
      case "markdown-style":
        void changeMarkdownStyle()
        break
      case "scrollbars":
        void toggleBoolean("showScrollbars")
        break
      case "tab-shortcuts":
        void toggleBoolean("showTabShortcuts")
        break
      case "tab-counts":
        void toggleBoolean("showTabCounts")
        break
      case "hide-documents-tab":
        void toggleBoolean("hideDocumentsTab")
        break
      case "compact-header":
        void toggleBoolean("compactHeader")
        break
      case "status-bar-hints":
        void toggleBoolean("showStatusBarHints")
        break
      case "page-width":
        void changePageWidth()
        break
      case "details-placement":
        void changeDetailsPlacement()
        break
      case "icon-style":
        void changeIconStyle()
        break
      case "diff-layout":
        void changeDiffLayout(direction)
        break
      case "diff-wrap":
        void toggleBoolean("diffWrap")
        break
      case "diff-fullscreen":
        void toggleBoolean("diffFullscreen")
        break
    }
  }
  useKeyActions({}, { when: () => screen() === "settings" && busy(), priority: 200, modal: true })
  useKeyActions(
    {
      "dialog.close": requestClose,
      "navigation.up": () => moveSetting(-1),
      "navigation.down": () => moveSetting(1),
      "navigation.pageUp": () => {
        if (split() || !descriptionScroll) return false
        descriptionScroll.scrollBy(-Math.max(1, descriptionScroll.viewport.height))
      },
      "navigation.pageDown": () => {
        if (split() || !descriptionScroll) return false
        descriptionScroll.scrollBy(Math.max(1, descriptionScroll.viewport.height))
      },
      "settings.previousValue": () => changeSetting(selected(), -1),
      "settings.nextValue": () => changeSetting(selected(), 1),
      "navigation.activate": () => changeSetting(selected(), 1),
    },
    { when: () => screen() === "settings" && !busy(), priority: 100, modal: true },
  )

  const settingRow = (setting: Setting) => {
    const definition = settingDefinitions[setting]
    const active = () => selected() === setting
    const hover = mouseHover(
      () => !busy(),
      () => setting,
    )
    onCleanup(() => {
      searchRows.get(setting)?.dispose()
      searchRows.delete(setting)
    })
    return (
      <box
        id={`setting-${setting}`}
        ref={(row) =>
          searchRows.set(
            setting,
            createRenderedSearch(row, {
              exclude: (node) =>
                node === row.getChildren()[0] || node.id === `setting-${setting}-previous` || node.id === `setting-${setting}-next`,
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
        }
        {...mouseClick(
          () => changeSetting(setting, 1),
          () => !busy(),
          () => setting,
          hover,
        )}
        height={rowHeight()}
        flexShrink={0}
        flexDirection="row"
        alignItems="flex-start"
        backgroundColor={active() || hover.hovered() ? colors.panelHover : colors.panel}
        paddingLeft={1}
        paddingRight={1}
      >
        <text width={2} fg={colors.blue}>
          {active() ? "›" : " "}
        </text>
        <box flexGrow={1} minWidth={0} flexDirection="column">
          <text width="100%" height={1} wrapMode="none" fg={colors.text} attributes={active() ? TextAttributes.BOLD : TextAttributes.NONE}>
            {definition.title}
          </text>
        </box>
        <box
          width={split() ? 24 : Math.min(24, Math.max(12, Math.floor((dimensions().width - 10) * 0.35)))}
          height={1}
          flexShrink={0}
          flexDirection="row"
        >
          <Action
            id={`setting-${setting}-previous`}
            onActivate={() => changeSetting(setting, -1)}
            disabled={busy()}
            fg={active() ? colors.blue : colors.muted}
          >
            ‹
          </Action>
          <text minWidth={0} flexShrink={1} wrapMode="none" fg={active() ? colors.blue : colors.muted}>
            {" "}
            {definition.value(props.config)}{" "}
          </text>
          <Action
            id={`setting-${setting}-next`}
            onActivate={() => changeSetting(setting, 1)}
            disabled={busy()}
            fg={active() ? colors.blue : colors.muted}
          >
            ›
          </Action>
        </box>
      </box>
    )
  }

  const detail = () => {
    if (selected() === "theme")
      return {
        title: "Theme",
        description: "Choose the color theme. Browse to preview.",
      }
    if (selected() === "color-mode")
      return {
        title: "Color mode",
        description: "Follow the terminal appearance or choose light or dark.",
      }
    if (selected() === "reduced-motion")
      return {
        title: "Reduced motion",
        description: "Replace animated loading dots with static dots.",
      }
    if (selected() === "copy-on-select")
      return {
        title: "Copy on selection",
        description: "Copy selected text to the clipboard on mouse release. When off, the text stays selected.",
      }
    if (selected() === "show-toasts")
      return {
        title: "Show toasts",
        description: "Show brief notifications. Errors still appear when toasts are off.",
      }
    if (selected() === "render-images")
      return {
        title: "Render images",
        description: "Show images in Markdown. When off, keep clickable captions without downloading images.",
      }
    if (selected() === "markdown-style")
      return {
        title: "Markdown style",
        description: "Rich uses syntax colors and borders. Minimal keeps formatting simple.",
      }
    if (selected() === "tab-shortcuts")
      return {
        title: "Tab shortcuts",
        description: "Show number shortcuts next to tabs",
      }
    if (selected() === "tab-counts")
      return {
        title: "Tab counts",
        description: "Show open issue and pull request totals in tabs.",
      }
    if (selected() === "hide-documents-tab")
      return {
        title: "Document tabs",
        description:
          "Show document tabs on Overview." +
          (keys.key("overview.nextDocument") ? ` ${keys.key("overview.nextDocument")} cycles documents even when hidden.` : ""),
      }
    if (selected() === "compact-header")
      return {
        title: "Compact header",
        description: "Fit tabs and the repository name on one row.",
      }
    if (selected() === "scrollbars")
      return {
        title: "Scrollbars",
        description: "Show vertical scrollbars for overflowing content.",
      }
    if (selected() === "icon-style")
      return {
        title: "Icon style",
        description: "Choose Unicode, Nerd Font, or no icons. Nerd Font requires a compatible terminal font.",
      }
    if (selected() === "page-width")
      return {
        title: "Page width",
        description: "Centered limits reading width. Wide fills the available space.",
      }
    if (selected() === "details-placement")
      return {
        title: "Details placement",
        description:
          "Auto uses a sidebar when space allows. Inline keeps issue and PR details below the title and About above the document.",
      }
    if (selected() === "diff-layout")
      return {
        title: "Diff layout",
        description:
          "Auto splits diffs side by side on wide terminals and stacks them on narrow ones." +
          (keys.key("diff.toggleLayout") ? ` ${keys.key("diff.toggleLayout")} toggles the layout of the open diff.` : ""),
      }
    if (selected() === "diff-wrap")
      return {
        title: "Diff wrapping",
        description:
          "Wrap long diff lines instead of panning horizontally." +
          (keys.key("diff.toggleWrap") ? ` ${keys.key("diff.toggleWrap")} toggles wrapping for the open diff.` : ""),
      }
    if (selected() === "diff-fullscreen")
      return {
        title: "Fullscreen diffs",
        description: "Replace the tab bar with a compact review header. Turn off to keep app tabs visible while reviewing diffs.",
      }
    return {
      title: "Shortcut hints",
      description: "Show keyboard shortcuts in the status bar.",
    }
  }

  return (
    <Popup width={100} height={popupHeight()} fullscreen={!split()} zIndex={200} placement="center" onClose={requestClose}>
      <Show
        when={screen() === "settings"}
        fallback={
          <ThemePicker
            current={props.config.theme}
            saving={busy()}
            onPreview={theme.preview}
            onCancel={closeThemes}
            onSelect={async (name) => {
              setSaving(true)
              try {
                await props.onChange({ ...props.config, theme: name })
                closeThemes()
              } finally {
                setSaving(false)
              }
            }}
          />
        }
      >
        <box flexGrow={1} minHeight={0} flexDirection={split() ? "row" : "column"}>
          <box
            flexGrow={1}
            minHeight={0}
            width={split() ? "58%" : "100%"}
            minWidth={0}
            flexDirection="column"
            paddingLeft={4}
            paddingRight={4}
            paddingBottom={1}
          >
            <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
              <text fg={colors.text} attributes={TextAttributes.BOLD}>
                Settings
              </text>
            </box>
            <box height={1} flexShrink={0} />
            <scrollbox
              ref={(value) => {
                settingsScroll = value
              }}
              focusable={false}
              flexGrow={1}
              minHeight={1}
              scrollY
              scrollX={false}
              scrollbarOptions={{ visible: false }}
            >
              <For each={sectionOrder}>
                {(section, index) => (
                  <box flexDirection="column" flexShrink={0} marginTop={index() === 0 ? 0 : 1}>
                    <text height={1} flexShrink={0} fg={colors.muted}>
                      {section}
                    </text>
                    <box height={1} flexShrink={0} />
                    <For each={sectionSettings[section]}>{(setting) => settingRow(setting)}</For>
                  </box>
                )}
              </For>
            </scrollbox>
            <Show when={props.loadError || error()}>
              {(message) => (
                <text flexShrink={0} fg={colors.red} wrapMode="word">
                  {message()}
                </text>
              )}
            </Show>
          </box>
          <Show
            when={split()}
            fallback={
              <scrollbox
                id="settings-description"
                ref={(value) => {
                  descriptionScroll = value
                }}
                height={Math.min(8, Math.max(3, Math.floor(dimensions().height / 3)))}
                flexShrink={0}
                paddingX={4}
                paddingY={1}
                backgroundColor={colors.panelHover}
                focusable={false}
                scrollY
                scrollX={false}
                scrollbarOptions={{ visible: false }}
              >
                <text width="100%" height={1} flexShrink={0} fg={colors.blue} attributes={TextAttributes.BOLD}>
                  {detail().title}
                </text>
                <text width="100%" flexShrink={0} fg={colors.text} wrapMode="word">
                  {detail().description}
                </text>
              </scrollbox>
            }
          >
            <box
              position="relative"
              top={-1}
              width="42%"
              height={popupHeight()}
              minWidth={0}
              flexDirection="column"
              paddingTop={1}
              paddingLeft={2}
              paddingRight={2}
              backgroundColor={colors.panelHover}
            >
              <box height={1} flexShrink={0} flexDirection="row" justifyContent="space-between">
                <text fg={colors.blue} attributes={TextAttributes.BOLD}>
                  {detail().title}
                </text>
              </box>
              <box height={1} flexShrink={0} />
              <text fg={colors.text} wrapMode="word">
                {detail().description}
              </text>
            </box>
          </Show>
        </box>
      </Show>
    </Popup>
  )
}
