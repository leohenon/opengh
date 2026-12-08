import { GitHubApiError, GitHubRequestNotSentError } from "./errors"

const MAX_CONCURRENT_REQUESTS = 4
const MIN_BACKOFF_MS = 60_000

type Cooldown = { blockedUntil: number; backoff: number }

const isSearch = (path: string) => /^\/?search\//.test(path)

// Shared by REST, GraphQL, and identity probes. Cooldowns
// reject locally rather than queueing stale polling reads or delayed writes.
export class GitHubRequestScheduler {
  private active = 0
  private queue: { start(): void; background?: () => boolean }[] = []
  private core: Cooldown = { blockedUntil: 0, backoff: MIN_BACKOFF_MS }
  private search: Cooldown = { blockedUntil: 0, backoff: MIN_BACKOFF_MS }

  assertAvailable(path: string, write: boolean) {
    const now = Date.now()
    const blockedUntil = Math.max(this.core.blockedUntil, isSearch(path) ? this.search.blockedUntil : 0)
    if (now >= blockedUntil) return
    const subject = isSearch(path) && this.search.blockedUntil > this.core.blockedUntil ? "GitHub search is" : "GitHub requests are"
    const message = `${subject} paused until ${new Date(blockedUntil).toLocaleTimeString()} due to rate limiting`
    if (write) throw new GitHubRequestNotSentError(`${message}; wait before retrying. No changes were sent.`)
    throw new GitHubApiError(path, message, 429)
  }

  async run<T>(path: string, task: () => Promise<T>, signal?: AbortSignal, write = false, background?: () => boolean): Promise<T> {
    let acquired = false
    try {
      // Only failures before task dispatch are known unsent. In particular,
      // a task's response-budget or cancellation error must pass through.
      try {
        signal?.throwIfAborted()
        this.assertAvailable(path, write)
        await new Promise<void>((resolve, reject) => {
          const start = () => {
            signal?.removeEventListener("abort", abort)
            try {
              signal?.throwIfAborted()
              this.assertAvailable(path, write)
              this.active++
              acquired = true
              resolve()
            } catch (error) {
              reject(error)
            }
          }
          const entry = { start, background }
          const abort = () => {
            const index = this.queue.indexOf(entry)
            if (index !== -1) this.queue.splice(index, 1)
            reject(signal?.reason)
          }
          if (this.active < MAX_CONCURRENT_REQUESTS) start()
          else {
            this.queue.push(entry)
            signal?.addEventListener("abort", abort, { once: true })
          }
        })
        signal?.throwIfAborted()
        this.assertAvailable(path, write)
      } catch (error) {
        if (write)
          throw new GitHubRequestNotSentError(error instanceof Error ? error.message : "GitHub request cancelled; no changes were sent.")
        throw error
      }
      return await task()
    } finally {
      if (acquired) {
        this.active--
        while (this.active < MAX_CONCURRENT_REQUESTS && this.queue.length) {
          // Re-evaluate at dispatch: switching tabs promotes its already queued reads, without restarting them.
          const next = this.queue.findIndex((entry) => !entry.background?.())
          this.queue.splice(Math.max(0, next), 1)[0]!.start()
        }
      }
    }
  }

  observe(headers: Headers, rateLimited: boolean, path = "") {
    const now = Date.now()
    const exhausted = headers.get("x-ratelimit-remaining") === "0"
    // Secondary limits are account-wide.
    const cooldown = isSearch(path) && (exhausted || !rateLimited) ? this.search : this.core
    if (!rateLimited && !exhausted) {
      // An older, already in-flight success must not undo a new cooldown.
      if (now >= cooldown.blockedUntil) cooldown.backoff = MIN_BACKOFF_MS
      return
    }
    const retry = headers.get("retry-after")
    const retryAt = retry === null ? 0 : /^\d+(?:\.\d+)?$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry)
    const reset = headers.get("x-ratelimit-reset")
    const resetAt = exhausted && reset !== null ? Number(reset) * 1000 + 1000 : 0
    const specified = Math.max(Number.isFinite(retryAt) ? retryAt : 0, Number.isFinite(resetAt) ? resetAt : 0)
    cooldown.blockedUntil = Math.max(cooldown.blockedUntil, specified > now ? specified : now + cooldown.backoff)
    cooldown.backoff = Math.min(cooldown.backoff * 2, 15 * MIN_BACKOFF_MS)
  }
}

export const githubRequests = new GitHubRequestScheduler()
