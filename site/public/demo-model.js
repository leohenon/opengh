export function parsePatch(patch = "") {
  const rows = []
  let active = false
  let old = 0
  let next = 0
  let removed = []
  let added = []
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push({ left: removed[i] ?? null, right: added[i] ?? null })
    removed = []
    added = []
  }
  for (const text of patch.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (hunk) {
      flush()
      active = true
      old = Number(hunk[1])
      next = Number(hunk[2])
      rows.push({ hunk: text })
    } else if (active && text.startsWith("-")) {
      removed.push({ number: old++, text: text.slice(1), kind: "removed" })
    } else if (active && text.startsWith("+")) {
      added.push({ number: next++, text: text.slice(1), kind: "added" })
    } else if (active && text.startsWith(" ")) {
      flush()
      rows.push({
        left: { number: old++, text: text.slice(1), kind: "context" },
        right: { number: next++, text: text.slice(1), kind: "context" },
      })
    }
  }
  flush()
  return rows
}

export function initialView(data) {
  const pull = data.pulls.find((item) => item.number === 209) ?? data.pulls[0]
  const path = "packages/react/src/reconciler/renderer.ts"
  const file = Math.max(0, pull?.files.findIndex((item) => item.path === path) ?? 0)
  return { page: "pulls", detail: pull?.number ?? null, diff: true, file }
}

export function relativeTime(iso, now = Date.now()) {
  const time = Date.parse(iso ?? "")
  if (!Number.isFinite(time)) return "Unknown time"
  const elapsed = Math.max(0, now - time)
  const days = Math.floor(elapsed / 86400000)
  if (days > 30) return `${Math.floor(days / 30)}mo ago`
  if (days > 0) return `${days}d ago`
  const hours = Math.floor(elapsed / 3600000)
  if (hours > 0) return `${hours}h ago`
  const minutes = Math.floor(elapsed / 60000)
  return minutes > 0 ? `${minutes}m ago` : "just now"
}
export function truncatePath(path, width) {
  if (path.length <= width) return path
  if (width <= 3) return ".".repeat(Math.max(0, width))
  const left = Math.ceil((width - 3) / 2)
  return `${path.slice(0, left)}...${path.slice(-(width - 3 - left))}`
}
export function duration(start, end) {
  if (!start || !end) return ""
  const seconds = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000))
  if (!Number.isFinite(seconds)) return ""
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`
}
