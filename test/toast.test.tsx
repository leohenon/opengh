import { afterEach, describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { TextRenderable } from "@opentui/core"
import { createSignal, Show } from "solid-js"
import { App } from "../src/ui/app"
import { Toast } from "../src/ui/components/toast"
import { StatusBar } from "../src/ui/components/status-bar"
import { githubDataFixture, issueDetailFixture, repositoryOperationsFixture } from "./fixtures/github-data"
import { clickControl } from "./fixtures/mouse"

const active: Array<{ renderer: { destroy(): void; isDestroyed: boolean } }> = []
afterEach(() => {
  for (const setup of active.splice(0)) if (!setup.renderer.isDestroyed) setup.renderer.destroy()
})

describe("Toast", () => {
  test("notifications replace hints on the last row without covering content, including after resize", async () => {
    const view = await testRender(
      () => (
        <box width="100%" height="100%" flexDirection="column">
          <text flexGrow={1}>Underlying content</text>
          <Toast title="Config reloaded" message="" tone="success" onDismiss={() => {}} />
          <StatusBar notifications hint="q quit" />
        </box>
      ),
      { width: 80, height: 24 },
    )
    active.push(view)
    for (const [width, label] of [
      [80, " Config reloaded"],
      [15, " Config relo..."],
    ] as const) {
      view.resize(width, 12)
      await view.flush()
      const rows = view.captureCharFrame().trimEnd().split("\n")
      expect(rows.at(-1)).toBe(label)
      expect(rows[0]).toStartWith("Underlying")
      expect(view.captureCharFrame()).not.toContain("q quit")
    }
  })

  test("copying a large message shows only a compact confirmation, not the clipboard payload", async () => {
    const body = "Large clipboard payload\n".repeat(100)
    let copied = ""
    const view = await testRender(
      () => (
        <App
          data={githubDataFixture}
          operations={repositoryOperationsFixture}
          issueDetail={{
            number: issueDetailFixture.number,
            resource: { status: "ready", value: { ...issueDetailFixture, body } },
            comments: { status: "ready", value: { items: [], page: 1, hasMore: false } },
            references: { status: "ready", value: [] },
          }}
          getReactionAction={() => ({ operation: { status: "idle" } })}
          onAddReaction={async () => {
            throw new Error("Unexpected mutation")
          }}
          onCopyToClipboard={async (value) => {
            copied = value
            return true
          }}
        />
      ),
      { width: 100, height: 32 },
    )
    active.push(view)
    await view.flush()
    view.mockInput.pressKey("3")
    view.mockInput.pressEnter()
    await view.flush()
    const message = view.renderer.root.findDescendantById("issue-detail-description")!
    await view.mockMouse.click(message.x + 3, message.y + 1, 2)
    await clickControl(view, "context-menu-row-1")
    expect(copied).toBe(body)
    const text = view.renderer.root.findDescendantById("notice-status") as TextRenderable
    expect(text.plainText).toBe("Text copied to clipboard")
    expect(text.height).toBe(1)
  })

  test("auto-dismisses even when the footer temporarily shows something else", async () => {
    const [visible, setVisible] = createSignal(true)
    const [showNotices, setShowNotices] = createSignal(true)
    const view = await testRender(
      () => (
        <box width={80} height={24}>
          <Show when={visible()}>
            <Toast title="Text copied to clipboard" message="" tone="success" duration={200} onDismiss={() => setVisible(false)} />
          </Show>
          <StatusBar notifications={showNotices()} hint="q quit" />
        </box>
      ),
      { width: 80, height: 24 },
    )
    active.push(view)
    await view.flush()
    const frame = view.captureCharFrame()
    expect(view.renderer.root.findDescendantById("notice-status")).toBeDefined()
    expect(view.renderer.root.findDescendantById("toast-countdown")).toBeUndefined()
    expect(view.renderer.root.findDescendantById("toast-dismiss")).toBeUndefined()
    expect(frame).not.toContain("×")
    await Bun.sleep(120)
    await view.flush()
    expect(view.captureCharFrame()).toBe(frame)
    setShowNotices(false)
    await view.flush()
    await Bun.sleep(100)
    setShowNotices(true)
    await view.flush()
    expect(view.captureCharFrame()).toContain("q quit")
  })

  test("keeps errors visible after the routine notification timeout", async () => {
    const [visible, setVisible] = createSignal(true)
    const view = await testRender(
      () => (
        <box width={80} height={24}>
          <text>Underlying content</text>
          <Show when={visible()}>
            <Toast title="Refresh failed" message="API unavailable" duration={20} onDismiss={() => setVisible(false)} />
          </Show>
          <StatusBar notifications hint="q quit" />
        </box>
      ),
      { width: 80, height: 24 },
    )
    active.push(view)
    await view.flush()
    const frame = view.captureCharFrame()
    expect(frame).toContain("Underlying content")
    expect(frame).toContain("Refresh failed")
    expect(frame).toContain("API unavailable")

    await Bun.sleep(30)
    await view.flush()
    expect(view.captureCharFrame()).toContain("Refresh failed")
  })
})

test("an error arriving during search waits for the prompt, then clears when leaving the page", async () => {
  const [operations, setOperations] = createSignal(repositoryOperationsFixture)
  const view = await testRender(() => <App data={githubDataFixture} operations={operations} />, { width: 80, height: 24 })
  active.push(view)
  await view.flush()
  view.mockInput.pressKey("/")
  await view.mockInput.typeText("repo")
  setOperations({ ...repositoryOperationsFixture, refresh: { status: "error", message: "offline" } })
  await view.flush()
  const footer = () => view.captureCharFrame().trimEnd().split("\n").at(-1)!
  expect(footer()).toMatch(/^\/ repo/)
  expect(footer()).not.toContain("offline")
  view.mockInput.pressEscape()
  await Bun.sleep(30)
  await view.flush()
  expect(footer()).toContain("Refresh failed: offline · r retry")
  view.mockInput.pressKey("2")
  await view.flush()
  expect(footer()).not.toContain("offline")
})
