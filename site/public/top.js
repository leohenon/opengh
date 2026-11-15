// Landing page only, loaded synchronously in <head>: a refresh starts at the
// top instead of restoring the previous scroll position or re-scrolling to a
// section. A #section link still scrolls there once, then the fragment is
// dropped from the address so the next refresh is a plain page load.
history.scrollRestoration = "manual"
{
  const linked = Boolean(location.hash)
  let touched = false
  const top = () => {
    if (!touched && !linked) scrollTo({ top: 0, behavior: "instant" })
  }
  const dropFragment = () => {
    if (location.hash) history.replaceState(history.state, "", location.pathname + location.search)
  }
  for (const type of ["wheel", "touchstart", "keydown", "pointerdown"])
    addEventListener(type, () => (touched = true), {
      once: true,
      passive: true,
      capture: true,
    })
  addEventListener("DOMContentLoaded", top)
  addEventListener("load", () => {
    top()
    requestAnimationFrame(top)
    dropFragment()
  })
  addEventListener("hashchange", dropFragment)
  addEventListener("pagehide", () => scrollTo({ top: 0, behavior: "instant" }))
}
