import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { defaultConfig } from "../src/config"
import { type loadGitHubNotifications, type NotificationThread } from "../src/github/notifications"
import { appColors, resolveTheme } from "../src/theme"
import { unicodeIcons } from "../src/ui/icons"
import { KeybindingsProvider } from "../src/ui/keybindings"
import { InboxScreen } from "../src/ui/pages/inbox"
import { clickControl } from "./fixtures/mouse"
import { waitForText } from "./fixtures/wait"

const items: NotificationThread[] = [
  {
    id: "12",
    repository: "tmux/tmux",
    type: "PullRequest",
    title: "Resize copy mode",
    reason: "review_requested",
    unread: true,
    updatedAt: "2026-10-11T00:00:00Z",
    detail: { kind: "pull", number: 5951 },
    status: { kind: "pull", state: "closed", merged: false, draft: false },
    url: "https://github.com/tmux/tmux/pull/5951",
  },
  {
    id: "14",
    repository: "cli/cli",
    type: "Issue",
    title: "Support quiet mode",
    reason: "mention",
    unread: false,
    updatedAt: "2026-10-10T00:00:00Z",
    detail: { kind: "issue", number: 27 },
    url: "https://github.com/cli/cli/issues/27",
  },
]

async function renderInbox(
  load: typeof loadGitHubNotifications,
  options: {
    markRead?(id: string): Promise<void>
    onOpenUrl?(url: string): Promise<void>
  } = {},
) {
  const idle = async () => {}
  return testRender(
    () => (
      <KeybindingsProvider>
        <InboxScreen
          active
          config={defaultConfig}
          load={load}
          onBack={idle}
          onQuit={idle}
          onSwitchRepository={idle}
          onConfigChange={idle}
          onCopy={async () => true}
          onOpen={(_repository, _detail, ready) => ready()}
          markRead={options.markRead ?? idle}
          onOpenUrl={options.onOpenUrl ?? idle}
        />
      </KeybindingsProvider>
    ),
    { width: 138, height: 34 },
  )
}

test("only successfully opened unread notifications are marked, once, without blocking navigation", async () => {
  const marks: string[] = []
  const write = Promise.withResolvers<void>()
  const view = await renderInbox(async () => ({ items, page: 1, hasMore: false }), {
    markRead(id) {
      marks.push(id)
      return write.promise
    },
    async onOpenUrl() {
      throw new Error("No browser")
    },
  })
  try {
    await waitForText(view, "Unread (1)")
    view.mockInput.pressKey("y")
    view.mockInput.pressKey("o")
    await view.flush()
    view.mockInput.pressKey("j")
    view.mockInput.pressEnter()
    await view.flush()
    expect(marks).toEqual([])
    view.mockInput.pressKey("k")
    view.mockInput.pressEnter()
    view.mockInput.pressEnter()
    await view.flush()
    expect(marks).toEqual(["12"])
    expect(view.captureCharFrame()).toContain("Unread (1)")
    write.resolve()
    await waitForText(view, "Unread (0)")
    expect(view.captureCharFrame()).toContain("All (2)")
    expect(view.captureCharFrame()).toContain("Resize copy mode")
    view.mockInput.pressEnter()
    expect(marks).toEqual(["12"])
  } finally {
    view.renderer.destroy()
  }
})

test("a fallback page opens without marking the notification as read", async () => {
  const marks: string[] = []
  const urls: string[] = []
  const release = { ...items[0]!, type: "Release", detail: undefined, status: undefined, url: "https://github.com/tmux/tmux/releases" }
  const view = await renderInbox(async () => ({ items: [{ ...release, fallback: true as const }], page: 1, hasMore: false }), {
    async markRead(id) {
      marks.push(id)
    },
    async onOpenUrl(url) {
      urls.push(url)
    },
  })
  try {
    await waitForText(view, "Unread (1)")
    view.mockInput.pressEnter()
    await view.flush()
    expect(urls).toEqual([release.url])
    expect(marks).toEqual([])
    expect(view.captureCharFrame()).toContain("Unread (1)")
  } finally {
    view.renderer.destroy()
  }
})

test("a late read confirmation does not hide newer activity on the same thread", async () => {
  const write = Promise.withResolvers<void>()
  let current = items[0]!
  const view = await renderInbox(async () => ({ items: [current], page: 1, hasMore: false }), {
    markRead: () => write.promise,
  })
  try {
    await waitForText(view, "Resize copy mode")
    view.mockInput.pressEnter()
    current = { ...current, updatedAt: "2026-10-12T00:00:00Z", title: "New activity" }
    view.mockInput.pressKey("r")
    await waitForText(view, "New activity")
    write.resolve()
    await view.flush()
    expect(view.captureCharFrame()).toContain("Unread (1)")
  } finally {
    view.renderer.destroy()
  }
})

test("an unconfirmed update leaves the thread unread until refresh reconciles it", async () => {
  let attempts = 0
  const view = await renderInbox(
    async () => ({
      items: items.map((item) => ({ ...item, unread: item.unread && !attempts })),
      page: 1,
      hasMore: false,
    }),
    {
      async markRead() {
        attempts++
        throw new Error("Request timed out")
      },
    },
  )
  try {
    await waitForText(view, "Unread (1)")
    view.mockInput.pressEnter()
    await waitForText(view, "Request timed out")
    expect(view.captureCharFrame()).toContain("Unread (1)")
    view.mockInput.pressEnter()
    view.mockInput.pressKey("r")
    await waitForText(view, "Unread (0)")
    expect(view.captureCharFrame()).not.toContain("Request timed out")
    expect(attempts).toBe(1)
  } finally {
    view.renderer.destroy()
  }
})

test("paging Unread picks up the thread that shifted onto the previous page after a read", async () => {
  const pages: number[] = []
  const threads = Array.from({ length: 52 }, (_, i) => ({ ...items[0]!, id: String(i + 1), title: `Thread ${i + 1}` }))
  const view = await renderInbox(
    async (_source, page, _signal, options) => {
      if (options?.unread) pages.push(page)
      return { items: threads.slice((page - 1) * 50, page * 50), page, hasMore: page === 1 }
    },
    {
      async markRead(id) {
        threads.splice(
          threads.findIndex((thread) => thread.id === id),
          1,
        )
      },
    },
  )
  try {
    await waitForText(view, "All (50+)")
    view.mockInput.pressTab()
    await view.flush()
    view.mockInput.pressEnter()
    await waitForText(view, "Unread (49+)")
    view.mockInput.pressKey("]")
    await waitForText(view, "Unread (51)")
    expect(pages).toEqual([1, 1, 2])
    view.mockInput.pressKey("G")
    await waitForText(view, "Thread 52")
    expect(view.captureCharFrame()).toContain("Thread 51")
  } finally {
    view.renderer.destroy()
  }
})

test("inbox distinguishes closed PRs from merged ones and leaves unavailable statuses neutral", async () => {
  const pull = items[0]!
  const view = await renderInbox(async () => ({
    items: [
      pull,
      { ...pull, id: "20", title: "Merged PR", status: { kind: "pull", state: "closed", merged: true, draft: false } },
      { ...pull, id: "21", title: "Unknown PR", status: undefined },
    ],
    page: 1,
    hasMore: false,
  }))
  try {
    await waitForText(view, "Unknown PR")
    const colors = appColors(resolveTheme(defaultConfig.theme))
    const spans = view.captureSpans().lines.flatMap((line) => line.spans)
    const iconColors = (icon: string) => spans.filter((span) => span.text.includes(icon)).map((span) => span.fg)
    expect(iconColors(unicodeIcons.pullRequest.closed)).toEqual([RGBA.fromHex(colors.red)])
    expect(iconColors(unicodeIcons.pullRequest.merged)).toEqual([RGBA.fromHex(colors.purple)])
    expect(view.captureCharFrame()).toContain("tmux/tmux PR #5951")
  } finally {
    view.renderer.destroy()
  }
})

test("inbox filters text on Enter and keeps sidebar controls working across resizes", async () => {
  const view = await renderInbox(async () => ({ items, page: 1, hasMore: false }))
  const frame = view.captureCharFrame
  try {
    await waitForText(view, "Resize copy mode")
    expect(frame().trimStart().split("\n")[0]?.trim()).toBe("‹ Notifications")
    expect(frame()).toContain("tmux/tmux #5951")
    expect(frame()).toContain("review requested")
    expect(frame()).toContain("Repositories")
    expect(frame()).toContain("[F]ilter notifications")
    expect(frame()).toMatch(/Assigned +0/)
    expect(frame()).toMatch(/Participating +2/)
    expect(frame()).toMatch(/Mentioned +1/)
    expect(frame()).toMatch(/Team mentioned +0/)
    expect(frame()).toMatch(/Review requested +1/)
    for (const label of ["Open on GitHub", "Switch repository", "? Help", "Newest", "Group:", "Saved"]) {
      expect(frame()).not.toContain(label)
    }
    await clickControl(view, "inbox-filter-mention")
    expect(frame()).toContain("Support quiet mode")
    expect(frame()).not.toContain("Resize copy mode")
    await clickControl(view, "inbox-filter-inbox")
    view.mockInput.pressKey("F")
    await view.flush()
    expect(frame()).not.toContain("[F]ilter notifications")
    expect(frame()).toContain("owner:github repo:github/docs reason:mention")
    expect(frame()).toContain("↵ Search")
    await view.mockInput.typeText("quiet")
    await view.flush()
    expect(frame()).not.toContain("owner:github")
    expect(frame()).not.toContain("[esc]")
    expect(frame()).toContain("Resize copy mode")
    expect(frame()).toContain("All (2)")
    view.mockInput.pressEnter()
    await view.flush()
    expect(frame()).toMatch(/Filter: quiet +\[esc\] *$/m)
    expect(frame()).toContain("All (1)")
    expect(frame()).not.toContain("Resize copy mode")
    expect(frame()).toContain("Support quiet mode")
    view.mockInput.pressEscape()
    await waitForText(view, "Resize copy mode")
    view.resize(52, 16)
    await view.flush()
    expect(frame()).not.toContain("Repositories")
    expect(frame()).toContain("tmux/tmux #5951")
    view.mockInput.pressKey("h")
    await view.flush()
    view.mockInput.pressKey("G")
    await view.flush()
    expect(frame()).toContain("cli/cli")
    view.mockInput.pressEnter()
    await view.flush()
    expect(frame()).toContain("Support quiet mode")
    expect(frame()).not.toContain("Resize copy mode")
  } finally {
    view.renderer.destroy()
  }
})

test("s toggles the inbox sidebar at both widths without losing filters or the selected notification", async () => {
  const view = await renderInbox(async () => ({
    items: [...items, { ...items[1]!, id: "15", title: "Status update", detail: { kind: "issue", number: 28 } }],
    page: 1,
    hasMore: false,
  }))
  const frame = view.captureCharFrame
  const press = async (key: string) => {
    view.mockInput.pressKey(key)
    await view.flush()
  }
  const expectList = () => {
    expect(frame()).toContain("Filter: s")
    expect(frame()).not.toContain("Resize copy mode")
    expect(frame()).toMatch(/▌ +cli\/cli Issue #28/)
  }
  try {
    await waitForText(view, "Resize copy mode")
    await clickControl(view, "inbox-filter-mention")
    expect(frame()).toContain("Repositories")
    await press("F")
    await press("s")
    expect(frame()).toContain("Repositories")
    view.mockInput.pressEnter()
    await view.flush()
    await press("j")
    expectList()

    await press("s")
    expect(frame()).not.toContain("Repositories")
    expectList()
    await press("s")
    expect(frame()).toContain("Repositories")
    expect(frame()).toContain("Status update")
    await press("l")
    expectList()

    view.resize(52, 24)
    await view.flush()
    expect(frame()).not.toContain("Repositories")
    await press("s")
    expect(frame()).toContain("Repositories")
    expect(frame()).not.toContain("Status update")
    await press("s")
    expect(frame()).not.toContain("Repositories")
    expectList()
  } finally {
    view.renderer.destroy()
  }
})

test("inbox combines owner, repository, reason and text when Search is clicked", async () => {
  const view = await renderInbox(async () => ({
    items: [
      ...items,
      { ...items[1]!, id: "15", repository: "cli/go-gh", title: "Other repository" },
      { ...items[1]!, id: "16", reason: "team_mention", title: "Team only" },
    ],
    page: 1,
    hasMore: false,
  }))
  try {
    await waitForText(view, "Team only")
    let previous = 4
    for (const [text, count] of [
      ["owner:CLI", 3],
      [" repo:cli/cli", 2],
      [" reason:mention", 1],
      [" quiet", 1],
    ] as const) {
      view.mockInput.pressKey("F")
      await view.flush()
      await view.mockInput.typeText(text)
      await view.flush()
      expect(view.captureCharFrame()).toContain(`All (${previous})`)
      const lines = view.captureCharFrame().split("\n")
      const row = lines.findIndex((line) => line.includes("↵ Search"))
      await view.mockMouse.click(lines[row]!.indexOf("Search"), row)
      await view.flush()
      expect(view.captureCharFrame()).toContain(`All (${count})`)
      previous = count
    }
    expect(view.captureCharFrame()).toContain("Support quiet mode")
    expect(view.captureCharFrame()).not.toContain("Team only")
  } finally {
    view.renderer.destroy()
  }
})

test("inbox submits remote filters, pages through local misses, and ignores a stale unread request", async () => {
  const requests: [string | undefined, boolean | undefined, string | undefined, number][] = []
  const stale = Promise.withResolvers<Awaited<ReturnType<typeof loadGitHubNotifications>>>()
  let signal: AbortSignal | undefined
  const view = await renderInbox(async (_source, page, requestSignal, options) => {
    if (options?.includeStatuses === false) return { items: [], page, hasMore: false }
    requests.push([options?.repository, options?.unread, options?.since, page])
    if (options?.unread) {
      signal = requestSignal
      return stale.promise
    }
    if (!options?.repository) return { items, page, hasMore: false }
    const item = { ...items[1]!, repository: "other/repo", id: String(page), title: page === 1 ? "Unrelated" : "Older match" }
    return { items: [item], page, hasMore: page === 1 }
  })
  try {
    await waitForText(view, "Resize copy mode")
    view.mockInput.pressKey("F")
    await view.flush()
    await view.mockInput.typeText("repo:other/repo reason:mention since:2026-01-01 older")
    expect(requests).toHaveLength(1)
    view.mockInput.pressEnter()
    await waitForText(view, "No matches in loaded notifications")
    expect(requests).toHaveLength(2)
    expect(requests.at(-1)).toEqual(["other/repo", false, "2026-01-01", 1])
    view.mockInput.pressArrow("down")
    await waitForText(view, "Older match")
    expect(requests.at(-1)).toEqual(["other/repo", false, "2026-01-01", 2])
    expect(view.captureCharFrame()).not.toContain("Unrelated")
    view.mockInput.pressTab()
    await view.flush()
    expect(requests.at(-1)).toEqual(["other/repo", true, "2026-01-01", 1])
    view.mockInput.pressTab()
    await waitForText(view, "No matches in loaded notifications")
    expect(signal?.aborted).toBe(true)
    stale.resolve({ items: [], page: 1, hasMore: false })
    await view.flush()
    expect(view.captureCharFrame()).toContain("No matches in loaded notifications")
    view.mockInput.pressEscape()
    await waitForText(view, "Resize copy mode")
    expect(requests.at(-1)).toEqual([undefined, false, undefined, 1])
    await clickControl(view, "inbox-filter-cli/cli")
    expect(requests.at(-1)).toEqual(["cli/cli", false, undefined, 1])
  } finally {
    view.renderer.destroy()
  }
})

test("Participating is counted independently without blocking the inbox or overwriting a newer count", async () => {
  const stale = Promise.withResolvers<Awaited<ReturnType<typeof loadGitHubNotifications>>>()
  let counts = 0
  const view = await renderInbox(async (source, page, signal, options) => {
    if (source === "inbox") return { items, page, hasMore: false }
    if (options?.includeStatuses === false) {
      counts++
      if (counts === 1) return stale.promise
      if (counts === 2) throw new Error("Unavailable")
      return { items: [items[0]!], page, hasMore: true }
    }
    return { items: [], page, hasMore: false }
  })
  try {
    await waitForText(view, "Resize copy mode")
    expect(view.captureCharFrame()).toMatch(/Participating +…/)
    view.mockInput.pressKey("r")
    await waitForText(view, "—")
    expect(view.captureCharFrame()).toMatch(/Participating +—/)
    view.mockInput.pressKey("r")
    await waitForText(view, "1+")
    stale.resolve({ items, page: 1, hasMore: false })
    await view.flush()
    expect(view.captureCharFrame()).toMatch(/Participating +1\+/)
    await clickControl(view, "inbox-filter-participating")
    await waitForText(view, "No notifications")
    expect(view.captureCharFrame()).toMatch(/Participating +0/)
  } finally {
    view.renderer.destroy()
  }
})

test("inbox paginates without duplicates, retries a failed page and cancels stale folder loads", async () => {
  const requests: string[] = []
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof loadGitHubNotifications>>>()
  let signal: AbortSignal | undefined
  const view = await renderInbox(async (source, page, requestSignal, options) => {
    if (options?.includeStatuses === false) return { items: [], page, hasMore: false }
    requests.push(`${source}:${page}`)
    if (source === "done") {
      signal = requestSignal
      return pending.promise
    }
    if (source === "participating") return { items: [], page, hasMore: false }
    if (page === 1) return { items: items.slice(0, 1), page, hasMore: true }
    if (requests.length === 2) throw new Error("Page unavailable")
    return { items, page, hasMore: false }
  })
  try {
    await waitForText(view, "Page unavailable")
    expect(view.captureCharFrame()).toContain("Resize copy mode")
    view.mockInput.pressKey("r")
    await waitForText(view, "Support quiet mode")
    expect(view.captureCharFrame()).toContain("All (2)")
    expect(requests).toEqual(["inbox:1", "inbox:2", "inbox:2"])
    await clickControl(view, "inbox-filter-done")
    await clickControl(view, "inbox-filter-participating")
    expect(signal?.aborted).toBe(true)
    pending.resolve({ items, page: 1, hasMore: false })
    await waitForText(view, "No notifications")
    expect(view.captureCharFrame()).not.toContain("Resize copy mode")
  } finally {
    view.renderer.destroy()
  }
})
