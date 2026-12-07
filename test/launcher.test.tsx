import { afterEach, describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { clickControl } from "./fixtures/mouse"
import { LoadingScreen, RepositoryLoadError, RepositoryPicker } from "../src/ui/launcher"

const active: Array<{ renderer: { destroy(): void; isDestroyed: boolean } }> = []
afterEach(() => {
  for (const setup of active.splice(0)) if (!setup.renderer.isDestroyed) setup.renderer.destroy()
})

describe("repository launcher", () => {
  test("shows repository loading without placeholder data", async () => {
    const view = await testRender(() => <LoadingScreen message="Loading cli/cli…" />, {
      width: 80,
      height: 24,
    })
    active.push(view)
    await view.flush()
    // The loading screen is only the delayed message: no brand, and animated dots replace the ellipsis.
    expect(view.captureCharFrame().trim()).toBe("")
    await Bun.sleep(210)
    await view.flush()
    const frame = view.captureCharFrame()
    expect(frame.trim()).toMatch(/^Loading cli\/cli\.{1,3}$/)
    expect(frame).not.toContain("anomalyco/opentui")
  })

  test("shows the borderless load failure and preserves retry and quit", async () => {
    let retries = 0
    let quits = 0
    const view = await testRender(
      () => <RepositoryLoadError repository="cli/cli" message="API unavailable" onRetry={() => retries++} onQuit={() => quits++} />,
      { width: 80, height: 24 },
    )
    active.push(view)
    await view.flush()
    const frame = view.captureCharFrame()
    expect(frame).toContain("Repository unavailable")
    expect(frame).toContain("cli/cli")
    expect(frame).toContain("API unavailable")
    expect(frame).toContain("retry")
    expect(view.renderer.root.findDescendantById("repository-choose-another")).toBeUndefined()
    expect(frame).not.toContain("q quit")
    expect(view.renderer.root.findDescendantById("repository-quit")).toBeUndefined()
    expect(view.renderer.root.findDescendantById("repository-back")).toBeUndefined()
    expect(frame).not.toContain("╭")

    await view.mockMouse.click(1, 1)
    view.mockInput.pressEnter()
    view.mockInput.pressKey("r")
    view.mockInput.pressKey("q")
    await view.flush()
    expect(retries).toBe(1)
    expect(quits).toBe(1)
    await clickControl(view, "repository-retry")
    expect(retries).toBe(2)
    expect(quits).toBe(1)
  })

  test("load failure shows separate picker and retry actions on one line", async () => {
    let switches = 0
    let retries = 0
    const view = await testRender(
      () => (
        <RepositoryLoadError
          repository="cli/cli"
          message="Unavailable"
          onRetry={() => retries++}
          onSwitchRepository={() => switches++}
          showStatusBarHints
        />
      ),
      { width: 80, height: 16 },
    )
    active.push(view)
    await view.flush()
    const lines = view.captureCharFrame().trimEnd().split("\n")
    expect(lines.at(-1)).toContain("S switch repository · q quit")
    const dialog = lines.slice(0, -1).join("\n")
    expect(dialog).toContain("enter    retry")
    expect(dialog).not.toContain("Choose another repository")
    expect(view.renderer.root.findDescendantById("repository-back")).toBeUndefined()
    view.mockInput.pressEnter()
    expect(switches).toBe(1)
    expect(retries).toBe(0)
    view.mockInput.pressKey("S")
    expect(switches).toBe(2)
    await clickControl(view, "repository-choose-another")
    expect(switches).toBe(3)
    await clickControl(view, "repository-retry")
    expect(switches).toBe(3)
    expect(retries).toBe(1)
  })

  test("startup picker has no action buttons or inline hints and Escape still quits", async () => {
    let quits = 0
    const view = await testRender(() => <RepositoryPicker recent={["cli/cli"]} onOpen={() => {}} onQuit={() => quits++} />, {
      width: 80,
      height: 24,
    })
    active.push(view)
    await view.flush()
    expect(view.renderer.root.findDescendantById("picker-submit")).toBeUndefined()
    expect(view.renderer.root.findDescendantById("picker-back")).toBeUndefined()
    expect(view.captureCharFrame()).not.toContain("Cancel")
    expect(view.captureCharFrame()).not.toContain("esc")
    view.mockInput.pressEscape()
    await Bun.sleep(60)
    await view.flush()
    expect(quits).toBe(1)
  })

  test("opens a repository entered by the user", async () => {
    let opened = ""
    const view = await testRender(() => <RepositoryPicker recent={[]} onOpen={(repository) => (opened = repository)} />, {
      width: 80,
      height: 24,
    })
    active.push(view)
    await view.flush()
    expect(view.captureCharFrame()).toContain("Open a GitHub repository")
    expect(view.captureCharFrame()).toContain("owner/repository or GitHub URL")
    expect(view.captureCharFrame()).not.toContain("Recent repositories")
    expect(view.captureCharFrame()).not.toContain("No recently opened repositories")
    await view.mockInput.typeText("cli/cli")
    view.mockInput.pressEnter()
    await view.flush()
    expect(opened).toBe("cli/cli")
  })

  test("shows twenty recent repositories and searches beyond the visible list", async () => {
    let opened = ""
    const recent = Array.from({ length: 30 }, (_, index) => `owner/repository-${index + 1}`)
    const view = await testRender(() => <RepositoryPicker recent={recent} onOpen={(repository) => (opened = repository)} />, {
      width: 100,
      height: 40,
    })
    active.push(view)
    await view.flush()
    const frame = view.captureCharFrame()
    expect(frame).toContain("repository-20")
    expect(frame).not.toContain("repository-21")
    await view.mockInput.typeText("repository-30")
    view.mockInput.pressEnter()
    await view.flush()
    expect(opened).toBe("owner/repository-30")
  })

  test("opens a selected recent repository with arrow keys", async () => {
    let opened = ""
    const view = await testRender(
      () => <RepositoryPicker recent={["anomalyco/opentui", "cli/cli"]} onOpen={(repository) => (opened = repository)} />,
      { width: 80, height: 24 },
    )
    active.push(view)
    await view.flush()
    view.mockInput.pressArrow("down")
    view.mockInput.pressEnter()
    await view.flush()
    expect(opened).toBe("cli/cli")
  })

  test("opens a recent repository by clicking its row", async () => {
    let opened = ""
    const view = await testRender(
      () => <RepositoryPicker recent={["anomalyco/opentui", "cli/cli"]} onOpen={(repository) => (opened = repository)} />,
      { width: 80, height: 24 },
    )
    active.push(view)
    await view.flush()
    const row = view
      .captureCharFrame()
      .split("\n")
      .findIndex((line) => line.includes("cli / cli"))
    expect(row).toBeGreaterThan(-1)
    await view.mockMouse.click(40, row)
    await view.flush()
    expect(opened).toBe("cli/cli")
  })

  test("typing a number searches instead of opening a repository", async () => {
    let opened = ""
    const view = await testRender(
      () => <RepositoryPicker recent={["anomalyco/opentui"]} onOpen={(repository) => (opened = repository)} />,
      { width: 80, height: 24 },
    )
    active.push(view)
    await view.flush()
    view.mockInput.pressKey("1")
    await view.flush()
    expect(opened).toBe("")
    expect(view.captureCharFrame()).toContain("1")
  })

  test("shows validation errors directly beneath the input", async () => {
    const view = await testRender(() => <RepositoryPicker recent={[]} onOpen={() => {}} />, { width: 80, height: 24 })
    active.push(view)
    await view.flush()
    await view.mockInput.typeText("invalid")
    view.mockInput.pressEnter()
    await view.flush()
    expect(view.captureCharFrame()).toContain("× Enter owner/repository or a GitHub URL")
  })
})
