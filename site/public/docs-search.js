const terms = (query) => query.toLowerCase().split(/\s+/).filter(Boolean)
export function searchDocs(index, query, limit = 8) {
  const words = terms(query)
  if (!words.length) return []
  const results = []
  for (const entry of index) {
    const page = entry.page.toLowerCase()
    const section = (entry.section ?? "").toLowerCase()
    const text = entry.text.toLowerCase()
    let score = 0
    let all = true
    for (const word of words) {
      const inPage = page.includes(word)
      const inSection = section.includes(word)
      const inText = text.includes(word)
      if (!inPage && !inSection && !inText) {
        all = false
        break
      }
      if (inSection) score += new RegExp(`\\b${escapeRegExp(word)}`).test(section) ? 6 : 4
      if (inPage) score += 3
      if (inText) score += Math.min(3, text.split(word).length - 1)
    }
    if (all) results.push({ entry, score })
  }
  return results
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((result) => result.entry)
}
export function excerpt(text, query, before = 40, after = 110) {
  const words = terms(query)
  const lower = text.toLowerCase()
  const first = Math.min(...words.map((word) => lower.indexOf(word)).filter((at) => at >= 0))
  const start = Number.isFinite(first) ? Math.max(0, first - before) : 0
  const end = Math.min(text.length, (Number.isFinite(first) ? first : 0) + after)
  const window = text.slice(start, end)
  return [...(start > 0 ? [{ text: "…" }] : []), ...mark(window, words), ...(end < text.length ? [{ text: "…" }] : [])]
}
export function mark(text, words) {
  const pattern = words.filter(Boolean).map(escapeRegExp).join("|")
  if (!pattern) return [{ text }]
  return text
    .split(new RegExp(`(${pattern})`, "gi"))
    .filter(Boolean)
    .map((part) => (words.some((word) => part.toLowerCase() === word) ? { text: part, mark: true } : { text: part }))
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

if (typeof document !== "undefined") {
  const root = document.querySelector("[data-docs-search]")
  if (root) mount(root)
}

function mount(root) {
  const input = root.querySelector("input")
  const clearButton = root.querySelector(".docs-search-clear")
  const panel = root.querySelector(".docs-search-results")
  const list = panel.querySelector("ul")
  const status = panel.querySelector('[role="status"]')
  const browse = root.closest(".docs-sidebar")?.querySelector(".docs-menu") ?? root.closest(".docs-index")?.querySelector(".doc-cards")
  const indexUrl = new URL(root.dataset.index, location.href)
  let index
  let loading
  const load = () =>
    (loading ??= fetch(indexUrl)
      .then((response) => {
        if (!response.ok) throw new Error("Search index unavailable")
        return response.json()
      })
      .then((value) => (index = value)))
  root.hidden = false
  const parts = (target, segments) => {
    for (const part of segments) {
      if (part.mark) {
        const node = document.createElement("mark")
        node.textContent = part.text
        target.append(node)
      } else target.append(document.createTextNode(part.text))
    }
  }
  const close = () => {
    panel.hidden = true
    if (browse) browse.hidden = false
    list.replaceChildren()
    input.setAttribute("aria-expanded", "false")
    clearButton.hidden = input.value.length === 0
  }
  const reset = () => {
    input.value = ""
    close()
    input.focus()
  }
  clearButton.addEventListener("click", reset)
  const render = async () => {
    const query = input.value.trim()
    clearButton.hidden = input.value.length === 0
    if (!query) return close()
    try {
      await load()
    } catch {
      if (input.value.trim() !== query) return
      status.textContent = "Search is unavailable right now."
      panel.hidden = false
      input.setAttribute("aria-expanded", "true")
      return
    }
    if (input.value.trim() !== query) return
    const results = searchDocs(index, query)
    const words = terms(query)
    list.replaceChildren(
      ...results.map((entry) => {
        const item = document.createElement("li")
        const link = document.createElement("a")
        link.href = new URL(entry.url, indexUrl).href
        const heading = document.createElement("span")
        heading.className = "docs-search-title"
        parts(heading, mark(entry.section ?? entry.page, words))
        link.append(heading)
        if (entry.section) {
          const page = document.createElement("span")
          page.className = "docs-search-page"
          page.textContent = entry.page
          link.append(page)
        }
        if (entry.text) {
          const text = document.createElement("span")
          text.className = "docs-search-text"
          parts(text, excerpt(entry.text, query))
          link.append(text)
        }
        item.append(link)
        return item
      }),
    )
    status.textContent = results.length ? `${results.length} result${results.length === 1 ? "" : "s"}` : `No results for “${query}”`
    panel.hidden = false
    if (browse) browse.hidden = true
    input.setAttribute("aria-expanded", "true")
  }
  input.addEventListener("input", render)
  input.addEventListener("focus", () => void load().catch(() => {}))
  const links = () => [...list.querySelectorAll("a")]
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault()
      reset()
    } else if (event.key === "ArrowDown") {
      event.preventDefault()
      links()[0]?.focus()
    } else if (event.key === "Enter") {
      event.preventDefault()
      links()[0]?.click()
    }
  })
  list.addEventListener("keydown", (event) => {
    const all = links()
    const at = all.indexOf(document.activeElement)
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const next = at + (event.key === "ArrowDown" ? 1 : -1)
      ;(next < 0 ? input : all[Math.min(next, all.length - 1)]).focus()
    } else if (event.key === "Escape") {
      event.preventDefault()
      reset()
    }
  })
  document.addEventListener("keydown", (event) => {
    if (
      event.key !== "/" ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.target.closest?.("input, textarea, select, [contenteditable]")
    )
      return
    event.preventDefault()
    input.focus()
  })
}
