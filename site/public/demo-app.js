import { parsePatch, initialView, relativeTime, truncatePath, duration } from "./demo-model.js"

export function mountDemo(root, data, theme = "dark") {
  function applyTheme(mode) {
    const palette = data.palettes[mode] ?? data.palettes.dark
    for (const [name, value] of Object.entries(palette)) if (typeof value === "string") root.style.setProperty(`--bd-${name}`, value)
    root.classList.toggle("is-light", mode === "light")
    paintCells()
  }
  let details
  applyTheme(theme)
  const state = {
    ...initialView(data),
    selected: 0,
    split: !matchMedia("(max-width: 560px)").matches,
    sidebar: true,
    comments: true,
  }
  let menu
  let dialog
  const tabs = [
    ["code", "Code"],
    ["commits", "Commits"],
    ["issues", "Issues"],
    ["pulls", "Pull requests"],
    ["actions", "Actions"],
  ]
  const el = (tag, cls, text) => {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }
  const button = (label, action, cls = "", name = label) => {
    const node = el("button", cls, label)
    node.type = "button"
    node.setAttribute("aria-label", name)
    node.addEventListener("click", () => {
      action()
      if (!node.isConnected && document.activeElement === document.body) focus()
    })
    return node
  }
  const focus = () => root.focus({ preventScroll: true })
  const items = () => data[state.page] ?? []
  const current = () => items().find((item) => (item.number ?? item.sha ?? item.id) === state.detail)
  const list = () => items()
  const closeMenu = () => {
    menu?.remove()
    menu = undefined
  }
  const closeDialog = () => {
    dialog?.remove()
    dialog = undefined
    focus()
  }
  const meta = (text) => el("span", "bd-muted", text)
  const choose = (page) => {
    Object.assign(state, {
      page,
      detail: null,
      diff: false,
      file: 0,
      selected: 0,
    })
    render()
    focus()
  }
  const open = (item) => {
    state.detail = item.number ?? item.sha ?? item.id
    state.diff = false
    state.file = 0
    render()
    focus()
  }
  const back = () => {
    if (dialog) return closeDialog()
    if (menu) {
      closeMenu()
      return
    }
    if (state.diff) state.diff = false
    else {
      state.detail = null
      state.diff = false
    }
    render()
    focus()
  }
  const openDiff = () => {
    state.diff = true
    state.file = 0
    render()
    focus()
  }
  const notify = (message) => {
    root.querySelector(".bd-notice")?.remove()
    const notice = el("div", "bd-notice", message)
    notice.setAttribute("role", "status")
    root.append(notice)
    setTimeout(() => notice.remove(), 2800)
  }
  function prose(html, cls = "bd-prose") {
    const node = el("div", cls)
    // Only the build-time Markdown renderer emits this HTML.
    node.innerHTML = html || "<p>No description in this snapshot.</p>"
    node.addEventListener("click", (event) => {
      if (event.target.closest("a")) {
        event.preventDefault()
        notify("External links are disabled in this offline demo.")
      }
    })
    return node
  }
  function openRepositories() {
    closeMenu()
    closeDialog()
    dialog = el("div", "bd-dialog")
    dialog.setAttribute("role", "dialog")
    dialog.setAttribute("aria-modal", "true")
    dialog.setAttribute("aria-label", "Switch repository")
    const panel = el("div", "bd-repo-picker")
    panel.append(el("strong", "bd-picker-title", "Switch repository"), el("strong", "bd-picker-section", "Recent repositories"))
    const row = button("", closeDialog, "bd-picker-row is-selected", "anomalyco/opentui — current repository")
    row.append(
      el("span", "bd-picker-marker", "›"),
      meta("anomalyco / "),
      el("strong", "bd-blue", "opentui"),
      el("span", "bd-picker-current", "✓ current"),
    )
    panel.append(row)
    dialog.append(panel)
    root.append(dialog)
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) closeDialog()
    })
    row.focus({ preventScroll: true })
  }
  function renderCode(body) {
    const files = el("aside", "bd-code-tree")
    files.setAttribute("aria-label", "Repository files")
    files.append(el("strong", "bd-blue", `⑂ ${data.repository.branch}`))
    const entries = el("ul")
    entries.setAttribute("role", "list")
    for (const name of data.rootEntries) entries.append(el("li", name.endsWith("/") ? "bd-blue" : "", name))
    files.append(entries)

    const article = el("article", "bd-readme")
    article.setAttribute("aria-label", "Repository README")
    const summary = el("header", "bd-code-summary")
    const { description, stars, forks, watchers, language } = data.repository
    const starCount = stars >= 1000 ? `${(stars / 1000).toFixed(1)}k` : stars
    summary.append(el("p", "", description), meta(`${starCount} stars · ${forks} forks · ${watchers} watching · ${language} · MIT`))
    article.append(summary, prose(data.readme))
    body.append(files, article)
  }
  function renderList(body) {
    const section = el("section", "bd-list")
    const heading = el("div", "bd-list-heading")
    if (["issues", "pulls"].includes(state.page)) {
      heading.append(meta("Open (0)"), el("strong", "bd-closed", `Closed (${items().length})`))
    } else if (state.page === "commits") {
      heading.append(el("strong", "", `${items().length} commits`), el("strong", "bd-blue", data.repository.branch), meta("▾"))
    } else heading.append(el("strong", "", `${items().length} workflow runs`))
    section.append(heading)
    const rows = el("div", "bd-items")
    items().forEach((item, index) => {
      const row = button(
        "",
        () => {
          state.selected = index
          open(item)
        },
        `bd-item${index === state.selected ? " is-selected" : ""}`,
        `${item.number && state.page !== "actions" ? `#${item.number} ` : ""}${item.title}`,
      )
      row.dataset.index = index
      row.setAttribute("aria-current", String(index === state.selected))
      row.append(el("span", "bd-item-marker", index === state.selected ? "▌" : " "))
      const content = el("div", "bd-item-content")
      content.append(el("div", "bd-item-title", item.title))
      const details = el("div", "bd-item-meta")
      if (state.page === "commits") details.append(meta(`${item.author} committed ${relativeTime(item.date)}`))
      else if (state.page === "actions")
        details.append(
          meta(`${item.name} · `),
          el("span", `bd-${item.conclusion === "success" ? "success" : "muted"}`, item.conclusion),
          meta(` · ${relativeTime(item.date)}`),
        )
      else details.append(meta(`#${item.number} opened ${relativeTime(item.date)} by ${item.author}`))
      content.append(details)
      row.append(content)
      if (state.page === "commits") row.append(el("span", "bd-item-sha", item.sha.slice(0, 7)))
      rows.append(row)
    })
    section.append(rows)
    body.append(section)
  }
  function commentCard(comment, inline = false) {
    const card = el("article", inline ? "bd-inline-comment" : "bd-comment")
    const head = el("div", "bd-comment-head")
    head.append(
      el("strong", "", `${inline ? "@" : ""}${comment.author || "ghost"}`),
      meta(inline ? `(${relativeTime(comment.date)})` : `· ${relativeTime(comment.date)}`),
    )
    card.append(head, prose(comment.html))
    return card
  }
  function renderCommit(body, item) {
    const article = el("article", "bd-detail bd-commit")
    article.append(el("h2", "", item.title))
    article.append(meta(`${item.author} authored ${relativeTime(item.date)} · ${item.sha.slice(0, 7)}`))
    const heading = el("h3", "bd-commit-files")
    heading.append(
      document.createTextNode(`Files changed · ${item.files.length} ${item.files.length === 1 ? "file" : "files"} · `),
      el("span", "bd-success", `+${item.additions ?? 0}`),
      document.createTextNode(" "),
      el("span", "bd-red", `−${item.deletions ?? 0}`),
    )
    article.append(heading)
    item.files.forEach((file, index) => {
      const row = button(
        "",
        () => {
          state.file = index
          state.diff = true
          render()
        },
        "bd-commit-file",
        `View diff for ${file.path}`,
      )
      row.append(
        meta(file.status),
        el("span", "bd-file-path", file.path),
        el("span", "bd-success", `+${file.additions}`),
        el("span", "bd-red", `−${file.deletions}`),
      )
      article.append(row)
    })
    body.append(article)
  }
  function renderDetail(body, item) {
    if (state.page === "commits") return renderCommit(body, item)
    const article = el("article", "bd-frame")
    article.dataset.page = `${state.page}/${item.number}`
    article.setAttribute("aria-label", `${state.page === "pulls" ? "Pull request" : "Issue"} #${item.number}: ${item.title}`)
    if (details === undefined) article.append(meta("Loading…"))
    else if (!details?.pages[article.dataset.page]) article.append(meta("This page could not load."))
    body.append(article)
  }
  function drawFrame(article, cell) {
    const frames = details?.pages[article.dataset.page]
    if (!frames) return
    const cols = Math.floor(article.parentElement.clientWidth / cell)
    const frame = frames.find((value) => value.width <= cols) ?? frames.at(-1)
    const offset = frame.width >= 88 ? Math.max(0, Math.floor((cols - frame.width) / 2)) : 0
    if (article.dataset.width === String(frame.width) && article.dataset.offset === String(offset)) return
    article.dataset.width = String(frame.width)
    article.dataset.offset = String(offset)
    article.style.setProperty("--bd-frame-offset", `${offset}ch`)
    const rows = Array.from({ length: frame.rows }, () => el("div", "bd-frame-row"))
    for (const [row, col, width, text, fg, bg, flags] of frame.spans) {
      // A capture can merge the SHA and commit subject into one span.
      const commit = fg >= 0 ? /^[0-9a-f]{7}(?= {2}|$)/.exec(text)?.[0] : undefined
      const node = commit ? button(text, () => openCommit(commit), "", `Open commit ${commit}`) : el("span", "", text)
      node.className = cellFlags
        .filter(([bit]) => flags & bit)
        .map(([, name]) => name)
        .concat(/^[\u2500-\u257f]+$/.test(text) ? ["is-box"] : [])
        .join(" ")
      node.style.left = `${col}ch`
      node.style.width = `${width}ch`
      if (fg >= 0) node.style.color = `var(--bd-cell-${fg})`
      if (bg !== details.canvas) node.style.backgroundColor = `var(--bd-cell-${bg})`
      rows[row].append(node)
    }
    article.replaceChildren(...rows)
  }
  const cellFlags = [
    [1, "is-bold"],
    [2, "is-italic"],
    [4, "is-underline"],
    [8, "is-dim"],
    [16, "is-strike"],
  ]
  function openCommit(sha) {
    const captured = data.commits.find((value) => value.sha.startsWith(sha))
    if (!captured) return notify("This commit is not included in the captured demo.")
    state.page = "commits"
    open(captured)
  }
  function paintCells() {
    const light = root.classList.contains("is-light") ? 1 : 0
    details?.palette.forEach((pair, index) => root.style.setProperty(`--bd-cell-${index}`, pair[light]))
  }
  function renderRun(body, run) {
    const article = el("article", "bd-detail bd-run")
    article.append(el("h2", "", run.title))
    const row = (...parts) => {
      const node = el("div", "bd-run-line")
      node.append(...parts)
      article.append(node)
    }
    row(el("span", "bd-success", run.conclusion), meta(` · ${duration(run.started, run.updated)}`))
    row(document.createTextNode(`${run.name} #${run.number} · attempt ${run.attempt}`))
    row(meta(`${run.event} · ${run.author}`))
    row(meta(`${run.branch} · ${run.sha.slice(0, 7)}`))
    const date = (value) => new Date(value).toISOString().replace("T", " ").replace(".000Z", " UTC")
    for (const [label, value] of [
      ["Created", run.date],
      ["Started", run.started],
      ["Updated", run.updated],
    ])
      row(meta(`${label} ${date(value)}${label === "Created" ? ` · ${relativeTime(value)}` : ""}`))
    row(meta(run.path))
    article.append(el("h3", "bd-jobs-heading", `Jobs · ${run.jobs.length}`))
    for (const job of run.jobs) {
      const section = el("section", "bd-job")
      const head = el("div")
      head.append(
        el("strong", "", job.name),
        el(
          "span",
          job.conclusion === "success" ? "bd-success" : "bd-muted",
          ` · ${job.conclusion || job.status}${job.completed ? ` · ${duration(job.started, job.completed)}` : ""}`,
        ),
      )
      section.append(head)
      if (job.runner) section.append(meta(`  Runner: ${job.runner}`))
      for (const step of job.steps) {
        const line = el("div", "bd-step")
        line.append(
          document.createTextNode(`${step.name} `),
          el(
            "span",
            step.conclusion === "success" ? "bd-success" : "bd-muted",
            `· ${step.conclusion || step.status}${step.completed ? ` · ${duration(step.started, step.completed)}` : ""}`,
          ),
        )
        section.append(line)
      }
      article.append(section)
    }
    body.append(article)
  }
  function code(text, runs) {
    const node = el("code")
    if (!runs?.length) node.textContent = text || " "
    else
      for (const run of runs) {
        const token = el(
          "span",
          [run.dark || run.light ? "bd-tok" : "", run.changed ? "bd-word-change" : ""].filter(Boolean).join(" "),
          run.text,
        )
        if (run.dark) token.style.setProperty("--tk-dark", run.dark)
        if (run.light) token.style.setProperty("--tk-light", run.light)
        node.append(token)
      }
    return node
  }
  function renderDiff(body, item, opening = false) {
    const file = item.files[state.file] ?? item.files[0]
    const toolbar = el("div", "bd-diff-heading")
    toolbar.append(
      button(
        item.number ? `PR #${item.number}` : item.sha.slice(0, 7),
        back,
        "bd-diff-target",
        state.page === "pulls" ? "Back to discussion" : "Back to commit",
      ),
    )
    toolbar.append(
      button(
        file.path,
        () => {
          // Use the unscaled container width, matching the CSS query.
          if (parseFloat(getComputedStyle(root).width) <= 575) {
            state.sidebarOpen = !(state.sidebar && state.sidebarOpen)
            state.sidebar = true
          } else {
            state.sidebar = !state.sidebar
            state.sidebarOpen = false
          }
          render()
        },
        "bd-path",
        "Toggle changed files",
      ),
    )
    const totals = el("span", "bd-diff-totals")
    totals.append(el("span", "bd-success", `+${file.additions}`), document.createTextNode(" "), el("span", "bd-red", `−${file.deletions}`))
    toolbar.append(totals)
    const workspace = el("div", `bd-workspace${state.sidebar ? "" : " no-sidebar"}${state.sidebarOpen ? " has-sidebar" : ""}`)
    const files = el("nav", "bd-files")
    files.setAttribute("aria-label", "Changed files")
    files.append(el("div", "bd-files-heading", `Files (${item.files.length})`))
    item.files.forEach((value, index) => {
      const b = button(
        truncatePath(value.path, 25),
        () => {
          state.file = index
          state.sidebarOpen = false
          render()
          focus()
        },
        index === state.file ? "is-selected" : "",
        value.path,
      )
      b.setAttribute("aria-current", String(index === state.file))
      b.title = value.path
      b.dataset.path = value.path
      files.append(b)
    })
    const pane = el("div", "bd-diff-scroll")
    const table = el("div", `bd-diff-table${state.split ? " is-split" : " is-unified"}`)
    const rows = file.syntax?.rows ?? parsePatch(file.patch)
    const comments = state.comments ? (item.inline ?? []).filter((comment) => comment.path === file.path) : []
    const drawn = new Set()
    function lineNode(line, side, blankKind = "context") {
      const node = el("div", `bd-code-line ${line?.kind ?? blankKind}`)
      node.dataset.side = side
      node.append(el("span", "bd-code-rail", "▌"))
      if (line) {
        node.dataset.line = line.number
        node.append(
          el("span", "bd-line-number", String(line.number)),
          el("span", "bd-sign", line.kind === "added" ? " + " : line.kind === "removed" ? " - " : "   "),
          code(line.text, file.syntax?.[side === "LEFT" ? "left" : "right"]?.[line.number]),
        )
      }
      return node
    }
    for (const row of rows) {
      if (row.hunk) {
        table.append(el("div", "bd-hunk", row.hunk))
        continue
      }
      const pair = el("div", "bd-code-row")
      if (state.split)
        pair.append(
          lineNode(row.left, "LEFT", row.right?.kind === "added" ? "empty" : "context"),
          lineNode(row.right, "RIGHT", row.left?.kind === "removed" ? "empty" : "context"),
        )
      else {
        if (row.left?.kind === "removed") pair.append(lineNode(row.left, "LEFT"))
        if (row.right) pair.append(lineNode(row.right, "RIGHT"))
      }
      if (row.right?.text.includes("export async function render")) pair.dataset.opening = "true"
      table.append(pair)
      for (const comment of comments) {
        const side = comment.side === "LEFT" ? row.left : row.right
        if (drawn.has(comment.id) || side?.number !== comment.line) continue
        drawn.add(comment.id)
        const thread = el("div", `bd-thread${comment.side === "LEFT" ? " is-left" : ""}`)
        thread.dataset.side = comment.side
        thread.append(commentCard(comment, true))
        table.append(thread)
      }
    }
    if (!rows.length) table.append(el("p", "bd-empty", "No text patch captured for this file."))
    pane.append(table)
    workspace.append(files, pane)
    body.append(toolbar, workspace)
    if (opening) {
      const row = table.querySelector('[data-opening="true"]')
      if (row) pane.scrollTop = Math.max(0, row.offsetTop - 18)
    }
  }
  function updateGeometry() {
    const cell = parseFloat(getComputedStyle(root).fontSize) * 0.6
    for (const article of root.querySelectorAll(".bd-frame")) drawFrame(article, cell)
    for (const file of root.querySelectorAll(".bd-files [data-path]")) {
      const width = Math.max(4, Math.floor(file.clientWidth / cell) - 2)
      file.textContent = truncatePath(file.dataset.path, width)
    }
    const pane = root.querySelector(".bd-diff-scroll")
    if (!pane) return
    const cols = Math.floor((pane.clientWidth - cell) / cell)
    pane.querySelector(".bd-diff-table")?.style.setProperty("--bd-split-left", `${Math.floor(cols / 2)}ch`)
    // Match native noteBox(): narrow split panes span both sides; large panes
    // dock the note below its own source side. Max note width is 100 cells.
    for (const thread of pane.querySelectorAll(".bd-thread")) {
      const docked = state.split && Math.floor(cols / 2) >= 70
      const width = docked ? Math.floor(cols / 2) : cols
      const start = docked && thread.dataset.side === "RIGHT" ? Math.floor(cols / 2) : 0
      const card = thread.firstElementChild
      card.style.marginLeft = `${start + 4}ch`
      card.style.width = `${Math.max(1, Math.min(100, width - 4))}ch`
    }
  }
  new ResizeObserver(updateGeometry).observe(root)
  function render(opening = false) {
    closeMenu()
    root.replaceChildren()
    root.classList.add("browser-demo")
    const repo = el("div", "bd-repo")
    const repository = button("", openRepositories, "bd-repository", "Switch repository")
    repository.setAttribute("aria-haspopup", "dialog")
    repository.append(meta("anomalyco/"), el("strong", "", "opentui"))
    repo.append(repository)
    const nav = el("nav", "bd-tabs")
    nav.setAttribute("aria-label", "Repository pages")
    tabs.forEach(([key, label]) => {
      const b = button(
        `${label}${key === "pulls" || key === "issues" ? " (0)" : ""}`,
        () => choose(key),
        key === state.page ? "is-active" : "",
      )
      b.setAttribute("aria-current", key === state.page ? "page" : "false")
      nav.append(b)
    })
    const body = el("div", `bd-body bd-${state.diff ? "diff" : state.page}`)
    root.append(repo, nav, body)
    const item = current()
    if (state.page === "code") renderCode(body)
    else if (!item) renderList(body)
    else if (state.diff && item.files?.length) renderDiff(body, item, opening)
    else if (state.page === "actions") renderRun(body, item)
    else renderDetail(body, item)
    updateGeometry()
    root.dispatchEvent(new CustomEvent("demo:view", { detail: { ...state } }))
  }
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && (dialog || menu)) {
      event.preventDefault()
      if (dialog) closeDialog()
      else {
        closeMenu()
        focus()
      }
    }
    if (event.key === "Tab" && dialog) {
      const buttons = [...dialog.querySelectorAll("button")]
      const first = buttons[0]
      const last = buttons.at(-1)
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
  })
  root.addEventListener("contextmenu", (event) => {
    event.preventDefault()
    closeMenu()
    menu = el("div", "bd-menu")
    menu.setAttribute("role", "menu")
    menu.setAttribute("aria-label", "Demo actions")
    const actions = []
    const row = event.target.closest("[data-index]")
    const selected = row ? list()[Number(row.dataset.index)] : null
    if (selected) {
      actions.push(["Open", () => open(selected)])
      if (selected.files?.length)
        actions.push([
          "View diff",
          () => {
            open(selected)
            openDiff()
          },
        ])
    }
    if (state.diff) {
      actions.push(
        [
          "Change layout",
          () => {
            state.split = !state.split
            render()
          },
        ],
        [
          "Toggle review comments",
          () => {
            state.comments = !state.comments
            render()
          },
        ],
        [
          "Toggle files",
          () => {
            state.sidebar = !state.sidebar
            render()
          },
        ],
      )
      actions.push(["Back", back])
    } else if (current()?.files?.length) actions.push(["View diff", openDiff])
    if (!state.diff && state.detail) actions.push(["Back", back])
    if (!actions.length) actions.push(["Repository", openRepositories])
    for (const [label, action] of actions) {
      const b = button(
        label,
        () => {
          closeMenu()
          action()
        },
        `bd-menu-item${label === "Back" ? " is-back" : ""}`,
      )
      b.setAttribute("role", "menuitem")
      menu.append(b)
    }
    root.append(menu)
    const box = root.getBoundingClientRect()
    // Coordinate conversion also accounts for the window's hover scale.
    const scale = box.width / root.offsetWidth
    menu.style.left = `${Math.max(4, Math.min(root.clientWidth - menu.offsetWidth - 4, (event.clientX - box.left) / scale))}px`
    menu.style.top = `${Math.max(4, Math.min(root.clientHeight - menu.offsetHeight - 4, (event.clientY - box.top) / scale))}px`
    menu.querySelector("button")?.focus({ preventScroll: true })
    menu.addEventListener("keydown", (key) => {
      if (!["ArrowDown", "ArrowUp"].includes(key.key)) return
      key.preventDefault()
      key.stopPropagation()
      const buttons = [...menu.querySelectorAll("button")]
      const i = buttons.indexOf(document.activeElement)
      buttons[(i + (key.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus()
    })
  })
  root.addEventListener("click", (event) => {
    if (!event.target.closest(".bd-menu")) closeMenu()
    if (!event.target.closest("button, input, a")) focus()
  })
  root.addEventListener(
    "wheel",
    (event) => {
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && event.target.closest(".bd-diff-scroll")) {
        event.preventDefault()
        root.querySelectorAll(".bd-code-line code").forEach((line) => {
          line.scrollLeft += event.deltaX
        })
      }
    },
    { passive: false },
  )
  matchMedia("(max-width: 560px)").addEventListener("change", (event) => {
    state.split = !event.matches
    render()
  })
  document.addEventListener("click", (event) => {
    if (!root.contains(event.target)) closeMenu()
  })
  render(true)
  return {
    setTheme: applyTheme,
    setDetails(value) {
      details = value
      paintCells()
      if (root.querySelector(".bd-frame")) render()
    },
    reset() {
      Object.assign(state, initialView(data), {
        selected: 0,
        comments: true,
        sidebar: true,
        split: !matchMedia("(max-width: 560px)").matches,
      })
      render(true)
    },
  }
}
