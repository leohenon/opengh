// Loaded synchronously in <head> on every page, so the saved (or system)
// theme applies before first paint. An explicit choice is remembered; until
// then the site follows the operating system setting.
{
  const key = "opengh-theme"
  const root = document.documentElement
  const system = matchMedia("(prefers-color-scheme: light)")
  const saved = () => {
    try {
      const value = localStorage.getItem(key)
      return value === "light" || value === "dark" ? value : null
    } catch {
      return null
    }
  }
  const label = () => {
    const next = root.dataset.theme === "light" ? "dark" : "light"
    for (const button of document.querySelectorAll("[data-theme-toggle]")) {
      button.hidden = false
      button.setAttribute("aria-label", `Switch to ${next} mode`)
      button.title = `Switch to ${next} mode`
    }
  }
  const apply = (theme) => {
    if (root.dataset.theme === theme) return
    root.dataset.theme = theme
    root.style.colorScheme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#eef1f4" : "#101318")
    label()
    document.dispatchEvent(new CustomEvent("opengh:themechange", { detail: { theme } }))
  }
  apply(saved() ?? (system.matches ? "light" : "dark"))
  system.addEventListener("change", (event) => {
    if (!saved()) apply(event.matches ? "light" : "dark")
  })
  addEventListener("storage", (event) => {
    if (event.key === key) apply(saved() ?? (system.matches ? "light" : "dark"))
  })
  document.addEventListener("click", (event) => {
    if (!event.target.closest?.("[data-theme-toggle]")) return
    const next = root.dataset.theme === "light" ? "dark" : "light"
    try {
      localStorage.setItem(key, next)
    } catch {
      // Private browsing: the switch still applies to this page.
    }
    apply(next)
  })
  document.addEventListener("DOMContentLoaded", label)
}
