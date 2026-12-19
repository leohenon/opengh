import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { isDefiniteRejection } from "./github/errors"
import {
  notificationPageSize,
  type InboxSource,
  type loadGitHubNotifications,
  type NotificationFilter,
  type NotificationThread,
} from "./github/notifications"
import type { Paginated } from "./models"
import type { ResourceState } from "./repository-state"

type Scope = NotificationFilter & { source: InboxSource }

export function createInboxSession(load: typeof loadGitHubNotifications, markRead: (id: string) => Promise<void>, scope: () => Scope) {
  const [loaded, setResource] = createSignal<ResourceState<Paginated<NotificationThread>>>({ status: "loading", phase: "load" })
  const [read, setRead] = createSignal(new Map<string, string>())
  const [readError, setReadError] = createSignal<{ id: string; message: string }>()
  const pending = new Set<string>()
  const uncertain = new Set<string>()
  const resource = createMemo(() => {
    const current = loaded()
    if (!current.value || !read().size) return current
    const items = current.value.items.map((item) =>
      item.unread && read().get(item.id) === item.updatedAt ? { ...item, unread: false } : item,
    )
    return { ...current, value: { ...current.value, items } }
  })
  const [participating, setParticipating] = createSignal<"loading" | "error" | { count: number; hasMore: boolean }>("loading")
  let request: AbortController | undefined
  let countRequest: AbortController | undefined

  async function opened(item: NotificationThread) {
    if (!item.unread || pending.has(item.id) || uncertain.has(item.id)) return
    const current = resource()
    if (current.status === "error" && current.phase === "load") return
    const latest = current.value?.items.find((thread) => thread.id === item.id)
    if (latest && (!latest.unread || latest.updatedAt !== item.updatedAt)) return
    pending.add(item.id)
    try {
      await markRead(item.id)
      if (request?.signal.aborted) return
      setRead((previous) => new Map(previous).set(item.id, item.updatedAt))
      if (readError()?.id === item.id) setReadError()
    } catch (error) {
      const rejected = isDefiniteRejection(error)
      if (!rejected) uncertain.add(item.id)
      const title = rejected ? "Could not mark notification as read" : "Read status unconfirmed"
      setReadError({ id: item.id, message: `${title}: ${error instanceof Error ? error.message : String(error)}` })
    } finally {
      pending.delete(item.id)
    }
    const loading = resource()
    if (!request?.signal.aborted && loading.status === "loading" && loading.phase === "pagination" && loading.value && scope().unread)
      void fetchPage(loading.value.page + 1)
  }

  async function loadParticipatingCount() {
    const controller = (countRequest = new AbortController())
    setParticipating("loading")
    try {
      const page = await load("participating", 1, controller.signal, { includeStatuses: false })
      if (!controller.signal.aborted) setParticipating({ count: page.items.length, hasMore: page.hasMore })
    } catch {
      if (!controller.signal.aborted) setParticipating("error")
    } finally {
      if (countRequest === controller) countRequest = undefined
    }
  }

  async function fetchPage(page: number, reset = false) {
    const { source, ...filter } = scope()
    const scoped = filter.repository || filter.unread || filter.since || filter.before
    const phase = page === 1 ? "load" : "pagination"
    const previous = reset ? undefined : resource().value
    request?.abort()
    if (page === 1 && !scoped) {
      countRequest?.abort()
      countRequest = undefined
    }
    const controller = (request = new AbortController())
    setResource({ status: "loading", phase, value: previous })
    const reconciled = page === 1 ? [...uncertain] : []
    if (page === 1) {
      setReadError()
      if (!reset) setRead(new Map())
    }
    try {
      const items = new Map<string, NotificationThread>()
      let listed = 0
      if (page > 1) {
        for (const item of previous?.items ?? []) {
          if (filter.unread && !item.unread) continue
          items.set(item.id, item)
          if (!uncertain.has(item.id)) listed++
        }
      }
      // Reading threads shifts later unread pages forward. Refill the partial page before advancing.
      const shifted = page > 1 && filter.unread && listed !== previous?.items.length
      const next = shifted ? Math.floor(listed / notificationPageSize) + 1 : page
      let result = await load(source, next, controller.signal, filter)
      if (controller.signal.aborted) return
      if (shifted && listed % notificationPageSize && result.hasMore) {
        for (const item of result.items) items.set(item.id, item)
        result = await load(source, next + 1, controller.signal, filter)
        if (controller.signal.aborted) return
      }
      // A read still in flight may have shifted this page. opened() reloads it once the read settles.
      if (page > 1 && filter.unread && pending.size) return
      for (const item of result.items) items.set(item.id, item)
      for (const id of reconciled) uncertain.delete(id)
      const hasMore = result.hasMore
      if (!scoped && (source === "participating" || (source === "inbox" && !items.size))) setParticipating({ count: items.size, hasMore })
      else if (page === 1 && ((!scoped && source === "inbox") || (typeof participating() === "string" && !countRequest)))
        void loadParticipatingCount()
      setResource({ status: "ready", value: { page: result.page, items: [...items.values()], hasMore } })
    } catch (error) {
      if (controller.signal.aborted) return
      if (page === 1 && participating() === "loading" && !countRequest) setParticipating("error")
      setResource({
        status: "error",
        phase,
        value: previous,
        message: error instanceof Error ? error.message : "Could not load notifications.",
      })
    }
  }

  createEffect(
    on(scope, (next, previous) => {
      if (
        previous &&
        next.source === previous.source &&
        next.repository === previous.repository &&
        next.unread === previous.unread &&
        next.since === previous.since &&
        next.before === previous.before
      )
        return
      void fetchPage(1, true)
    }),
  )
  onCleanup(() => {
    request?.abort()
    countRequest?.abort()
  })
  return {
    participating,
    resource,
    opened,
    readError: () => readError()?.message,
    refresh() {
      const current = resource()
      if (current.status === "loading") return
      void fetchPage(current.status === "error" && current.phase === "pagination" && current.value ? current.value.page + 1 : 1)
    },
    more() {
      const current = resource()
      if (current.status === "ready" && current.value.hasMore) void fetchPage(current.value.page + 1)
    },
  }
}
