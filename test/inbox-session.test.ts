import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import type { NotificationThread } from "../src/github/notifications"
import { createInboxSession } from "../src/inbox-session"

const thread = (id: number): NotificationThread => ({
  id: String(id),
  title: `Thread ${id}`,
  repository: "cli/cli",
  type: "Issue",
  reason: "mention",
  unread: true,
  updatedAt: "2026-10-12T00:00:00Z",
  url: `https://github.com/cli/cli/issues/${id}`,
})
const threads = (count: number, first = 1) => Array.from({ length: count }, (_, index) => thread(first + index))
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function start(rows: NotificationThread[], markRead: (id: string) => Promise<void>, unread = false, gate?: Promise<void>) {
  return createRoot((dispose) => ({
    dispose,
    ...createInboxSession(
      async (_source, page) => {
        if (page > 1) await gate
        return { page, items: rows.slice((page - 1) * 50, page * 50), hasMore: rows.length > page * 50 }
      },
      markRead,
      () => ({ source: "inbox", unread }),
    ),
  }))
}
const ids = (session: ReturnType<typeof start>) => session.resource().value?.items.map((item) => item.id)

for (const outcome of ["confirmed", "timed out"]) {
  test(`an unread page served while a read is in flight is loaded again once the read is ${outcome}`, async () => {
    const rows = threads(52)
    const page = Promise.withResolvers<void>()
    const write = Promise.withResolvers<void>()
    const session = start(
      rows,
      async () => {
        rows.shift()
        await write.promise
      },
      true,
      page.promise,
    )
    try {
      await settle()
      session.more()
      const opened = session.opened(session.resource().value!.items[0]!)
      page.resolve()
      await settle()
      expect(session.resource().status).toBe("loading")
      if (outcome === "confirmed") write.resolve()
      else write.reject(new Error("Request timed out"))
      await opened
      await settle()
      expect(session.resource()).toMatchObject({ status: "ready", value: { hasMore: false } })
      expect(ids(session)).toEqual(threads(52).map((item) => item.id).slice(outcome === "confirmed" ? 1 : 0))
    } finally {
      session.dispose()
    }
  })
}

test("an unconfirmed read is not sent again until a later load shows its outcome", async () => {
  const write = Promise.withResolvers<void>()
  let writes = 0
  const session = start(threads(1), () => (++writes === 1 ? write.promise : Promise.resolve()))
  const first = () => session.resource().value!.items[0]!
  try {
    await settle()
    const opened = session.opened(first())
    session.refresh()
    await settle()
    write.reject(new Error("Request timed out"))
    await opened
    await session.opened(first())
    expect(writes).toBe(1)
    session.refresh()
    await settle()
    await session.opened(first())
    expect(writes).toBe(2)
  } finally {
    session.dispose()
  }
})

test("a page of threads that are already loaded is not the end of the list", async () => {
  const rows = threads(100)
  const session = start(rows, async () => {})
  try {
    await settle()
    rows.unshift(...threads(50, 101))
    session.more()
    await settle()
    expect(session.resource().value).toMatchObject({ page: 2, hasMore: true })
    expect(ids(session)).toHaveLength(50)
    session.more()
    await settle()
    expect(session.resource().value?.hasMore).toBe(false)
    expect(ids(session)).toHaveLength(100)
  } finally {
    session.dispose()
  }
})
