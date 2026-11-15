for (const menu of document.querySelectorAll(".docs-menu")) {
  const compact = matchMedia("(max-width: 760px)")
  const syncMenu = () => {
    menu.open = !compact.matches
  }
  syncMenu()
  compact.addEventListener("change", syncMenu)
}

function bindCopy(button, getText) {
  const label = button.getAttribute("aria-label")
  const feedback = button.querySelector('[role="status"]')
  const setState = (state, message = "") => {
    for (const icon of button.querySelectorAll("[data-copy-icon]")) icon.toggleAttribute("hidden", icon.dataset.copyIcon !== state)
    button.title = message || label
    feedback.textContent = message
  }
  let timer
  button.addEventListener("click", async () => {
    clearTimeout(timer)
    try {
      await navigator.clipboard.writeText(getText())
      setState("copied", "Copied")
    } catch {
      setState("error", "Could not copy")
    }
    timer = setTimeout(() => setState("copy"), 2000)
  })
}

function copyButton(label) {
  const button = document.createElement("button")
  button.type = "button"
  button.className = "copy-button"
  button.setAttribute("aria-label", label)
  button.title = label
  const icons = {
    copy: "M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2",
    copied: "m5 12 4 4L19 6",
    error: "m6 6 12 12M6 18 18 6",
  }
  for (const [state, d] of Object.entries(icons)) {
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg")
    icon.setAttribute("viewBox", "0 0 24 24")
    icon.setAttribute("aria-hidden", "true")
    icon.dataset.copyIcon = state
    icon.toggleAttribute("hidden", state !== "copy")
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path")
    path.setAttribute("d", d)
    icon.append(path)
    button.append(icon)
  }
  const feedback = document.createElement("span")
  feedback.className = "sr-only"
  feedback.setAttribute("role", "status")
  button.append(feedback)
  return button
}

// A block of "# Name" headings, each over its own command, lists alternatives,
// like the install methods. Copying the whole block would run them all.
function commandChoices(text) {
  const choices = []
  let current
  for (const [index, line] of text.replace(/\n$/, "").split("\n").entries()) {
    if (!line.trim()) current = undefined
    else if (line.startsWith("#")) {
      if (current) return
      current = { name: line.replace(/^#+\s*/, ""), line: -1, lines: [] }
      choices.push(current)
    } else if (!current) return
    else {
      if (current.line < 0) current.line = index
      current.lines.push(line)
    }
  }
  if (choices.length > 1 && choices.every((choice) => choice.name && choice.lines.length)) return choices
}

for (const pre of document.querySelectorAll(".prose pre")) {
  if (!navigator.clipboard) continue
  const code = pre.querySelector("code")
  if (!code) continue
  const block = document.createElement("div")
  block.className = "code-block"
  pre.replaceWith(block)
  block.append(pre)
  const choices = commandChoices(code.textContent)
  if (!choices) {
    const button = copyButton("Copy code to clipboard")
    bindCopy(button, () => code.textContent)
    block.append(button)
    continue
  }
  block.classList.add("has-command-copies")
  const buttons = choices.map((choice) => {
    const button = copyButton(`Copy ${choice.name} command`)
    bindCopy(button, () => choice.lines.join("\n"))
    block.append(button)
    return button
  })
  const place = () => {
    const style = getComputedStyle(pre)
    const lineHeight = parseFloat(style.lineHeight)
    const top = pre.offsetTop + parseFloat(style.paddingTop)
    for (const [i, button] of buttons.entries()) button.style.top = `${top + (choices[i].line + 0.5) * lineHeight}px`
  }
  place()
  new ResizeObserver(place).observe(pre)
}

for (const picker of document.querySelectorAll("[data-install-picker]")) {
  const header = picker.querySelector(".install-header")
  const tablist = picker.querySelector('[role="tablist"]')
  const copy = picker.querySelector(".install-copy")
  const tabs = [...picker.querySelectorAll('[role="tab"]')]
  const options = [...picker.querySelectorAll('[role="tabpanel"]')]
  const select = (index, focus = false) => {
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === index))
      tab.tabIndex = i === index ? 0 : -1
      options[i].hidden = i !== index
    })
    if (focus) tabs[index].focus()
  }
  header.hidden = false
  picker.classList.add("is-ready")
  select(0)
  tabs.forEach((tab, i) => tab.addEventListener("click", () => select(i)))
  tablist.addEventListener("keydown", (event) => {
    const current = tabs.indexOf(document.activeElement)
    if (current < 0) return
    const next = {
      ArrowRight: (current + 1) % tabs.length,
      ArrowLeft: (current - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    select(next, true)
  })
  copy.hidden = !navigator.clipboard
  bindCopy(copy, () => options.find((option) => !option.hidden).dataset.copy)
}

// "On this page" marks the section being read: the last heading scrolled past
// the sticky header. A clicked link stays marked until the reader scrolls, so
// short final sections that cannot reach the top still show as current.
for (const toc of document.querySelectorAll(".toc")) {
  const links = [...toc.querySelectorAll('nav a[href^="#"]')]
  const sections = links.map((link) => document.getElementById(decodeURIComponent(link.hash.slice(1))))
  if (!links.length || sections.includes(null)) continue
  let pinned
  let frame
  const mark = (current) => {
    for (const link of links) link.toggleAttribute("aria-current", link === current)
    if (!current) return
    const box = toc.getBoundingClientRect()
    const item = current.getBoundingClientRect()
    if (item.top < box.top || item.bottom > box.bottom) toc.scrollTop += item.top - box.top - (box.height - item.height) / 2
  }
  const update = () => {
    frame = undefined
    if (pinned) return mark(pinned)
    const line = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) + 4
    const atEnd = scrollY > 0 && innerHeight + scrollY >= document.documentElement.scrollHeight - 2
    const index = atEnd ? sections.length - 1 : sections.findLastIndex((section) => section.getBoundingClientRect().top <= line)
    mark(links[index])
  }
  const schedule = () => (frame ??= requestAnimationFrame(update))
  const unpin = () => {
    if (!pinned) return
    pinned = undefined
    schedule()
  }
  for (const link of links)
    link.addEventListener("click", () => {
      pinned = link
      schedule()
    })
  addEventListener("scroll", schedule, { passive: true })
  addEventListener("resize", schedule)
  for (const type of ["wheel", "touchstart", "keydown"]) addEventListener(type, unpin, { passive: true })
  update()
}
