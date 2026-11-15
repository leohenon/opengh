import { mountDemo } from "./demo-app.js"
const demo = document.querySelector("[data-demo]")
if (demo) {
  const screen = demo.querySelector(".demo-terminal")
  const viewport = demo.querySelector(".demo-viewport")
  const status = demo.querySelector("[data-demo-status]")
  const expand = demo.querySelector("[data-demo-expand]")
  const isExpanded = () => demo.classList.contains("is-expanded")
  const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches
  let resizing = []
  function setExpanded(value) {
    if (value === isExpanded()) return
    // Read the currently visible size before cancelling: reversing mid-flight
    // then starts here rather than snapping to the previous destination.
    const from = { width: demo.offsetWidth, height: viewport.offsetHeight }
    for (const animation of resizing) animation.cancel()
    viewport.classList.remove("is-resizing")
    demo.classList.toggle("is-expanded", value)
    const label = value ? "Restore demo size" : "Enlarge demo"
    expand.setAttribute("aria-label", label)
    expand.setAttribute("title", label)
    expand.setAttribute("aria-pressed", String(value))
    const to = { width: demo.offsetWidth, height: viewport.offsetHeight }
    if (reducedMotion()) return
    const timing = { duration: 460, easing: "cubic-bezier(0.22, 0.8, 0.2, 1)" }
    viewport.classList.add("is-resizing")
    resizing = [
      demo.animate([{ width: `${from.width}px` }, { width: `${to.width}px` }], timing),
      viewport.animate([{ height: `${from.height}px` }, { height: `${to.height}px` }], timing),
    ]
    const current = resizing
    Promise.all(current.map((animation) => animation.finished))
      .then(() => {
        if (resizing !== current) return
        viewport.classList.remove("is-resizing")
      })
      .catch(() => {})
  }
  // Scrolling that accompanies a resize runs in step with it, and never far
  // enough for the install band to rise into view. The browser's own smooth
  // scroll keeps its own timing, so a shrinking demo briefly revealed the band.
  const band = document.querySelector("#install")
  let gliding
  function glideTo(top) {
    gliding?.abort()
    if (reducedMotion()) return scrollTo({ top, behavior: "instant" })
    const controller = new AbortController()
    gliding = controller
    for (const type of ["wheel", "touchstart", "keydown"])
      addEventListener(type, () => controller.abort(), { passive: true, signal: controller.signal })
    const start = scrollY
    const began = performance.now()
    const step = (now) => {
      if (controller.signal.aborted) return
      const elapsed = now - began
      const progress = Math.min(1, elapsed / 460)
      const wanted = start + (top - start) * (1 - (1 - progress) ** 3)
      // Rounded down: a fractional position could show a 1px sliver of the band.
      const limit = band ? Math.floor(scrollY + band.getBoundingClientRect().top - innerHeight) : wanted
      scrollTo({ top: Math.max(0, Math.min(wanted, limit)), behavior: "instant" })
      if (progress < 1 || (limit < wanted && elapsed < 1000)) requestAnimationFrame(step)
      else controller.abort()
    }
    requestAnimationFrame(step)
  }
  expand.addEventListener("click", () => {
    setExpanded(!isExpanded())
    if (isExpanded()) {
      const padding = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0
      glideTo(demo.getBoundingClientRect().top + scrollY - padding)
    } else glideTo(0)
    screen.focus({ preventScroll: true })
  })
  demo.querySelector(".demo-window-bar").addEventListener("click", (event) => {
    if (event.target.closest("a, button")) return
    expand.click()
  })
  document.addEventListener("click", (event) => {
    if (!isExpanded() || !(event.target instanceof Element)) return
    if (demo.contains(event.target) || event.target.closest("a, button")) return
    setExpanded(false)
    glideTo(0)
  })
  for (const control of demo.querySelectorAll("[data-demo-install]")) {
    control.addEventListener("click", (event) => {
      event.preventDefault()
      gliding?.abort()
      setExpanded(false)
      band.scrollIntoView({
        behavior: reducedMotion() ? "instant" : "smooth",
      })
      document.querySelector("#install a")?.focus({ preventScroll: true })
    })
  }
  screen.textContent = "Loading demo…"
  fetch(new URL("demo-data/app.json", import.meta.url))
    .then((response) => {
      if (!response.ok) throw new Error("Demo data unavailable")
      return response.json()
    })
    .then((data) => {
      const app = mountDemo(screen, data, document.documentElement.dataset.theme === "light" ? "light" : "dark")
      document.addEventListener("opengh:themechange", (event) => app.setTheme(event.detail.theme))
      status.textContent = "Demo ready. Click to explore. Right-click for actions."
      fetch(new URL("demo-data/details.json", import.meta.url))
        .then((response) => {
          if (!response.ok) throw new Error("Demo pages unavailable")
          return response.json()
        })
        .then((details) => app.setDetails(details))
        .catch(() => app.setDetails(null))
      window.addEventListener("pageshow", (event) => {
        if (event.persisted) app.reset()
      })
    })
    .catch(() => {
      screen.textContent = "The demo could not load. Refresh to try again."
      status.textContent = "Demo data could not load."
    })
}
