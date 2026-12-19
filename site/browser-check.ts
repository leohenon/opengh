import assert from "node:assert/strict"
import { resolve, sep } from "node:path"
import { hiddenDocs } from "./content"

const packagePath = process.env.OPENGH_PLAYWRIGHT_PATH || "playwright"
const { chromium } = await import(packagePath).catch(() => {
  throw new Error("Browser checks require Playwright. Set OPENGH_PLAYWRIGHT_PATH to its package path.")
})
const root = resolve(import.meta.dir, "dist")
const prefix = /<base href="([^"]+)">/.exec(await Bun.file(resolve(root, "404.html")).text())?.[1] ?? ""
assert(prefix.startsWith("/") && prefix.endsWith("/"), "Build the site before running browser checks")
const readme = await Bun.file(resolve(import.meta.dir, "../README.md")).text()
const docCount = [...new Bun.Glob("*.md").scanSync(resolve(import.meta.dir, "../docs"))].filter(
  (file) => !hiddenDocs.includes(file.slice(0, -3)),
).length
const expectedCurl = /^# Curl\r?\n([\s\S]*?)(?=\r?\n\r?\n)/m.exec(readme)?.[1]
assert(expectedCurl, "README.md needs a Curl install command")
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return new Response("Bad request", { status: 400 })
    }
    if (!url.pathname.startsWith(prefix)) return new Response("Not found", { status: 404 })
    const name = url.pathname.slice(prefix.length)
    const path = resolve(root, name + (name.endsWith("/") || !name ? "index.html" : ""))
    if (!path.startsWith(root + sep)) return new Response("Forbidden", { status: 403 })
    const file = Bun.file(path)
    return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 })
  },
})
const origin = `http://127.0.0.1:${server.port}`
// "networkidle" alone can fire before a busy browser has parsed the page: it only
// needs 500 ms without requests after the response. Wait for load, so the
// page's scripts have run, then for the requests they start.
const open = async (page: any, url: string) => {
  await page.goto(url, { waitUntil: "load" })
  await page.waitForLoadState("networkidle")
}
const browser = await chromium.launch({ channel: "chrome", headless: true })
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
    colorScheme: "dark",
  })
  const page = await context.newPage()
  const errors: string[] = [],
    sockets: string[] = [],
    failures: string[] = []
  context.on("page", (p: any) => p.on("pageerror", (error: Error) => errors.push(error.message)))
  page.on("pageerror", (error: Error) => errors.push(error.message))
  page.on("websocket", (socket: any) => sockets.push(socket.url()))
  page.on("response", (response: any) => {
    if (response.status() >= 400) failures.push(response.url())
  })
  await open(page, origin + prefix)
  const app = page.locator(".browser-demo")
  await app.waitFor()
  const tab = (name: string) => page.getByRole("button", { name, exact: true })
  assert.deepEqual(await app.getByRole("navigation", { name: "Repository pages" }).getByRole("button").allTextContents(), [
    "Code",
    "Commits",
    "Issues (0)",
    "Pull requests (0)",
    "Actions",
  ])
  const expanded = () => page.locator("[data-demo]").evaluate((node: HTMLElement) => node.classList.contains("is-expanded"))
  const menu = async (target: any, name: string) => {
    await target.click({ button: "right" })
    await page.getByRole("menuitem", { name, exact: true }).click()
  }
  assert.equal(await page.locator("[data-demo-try]").count(), 0, "Try removed from HTML")
  assert.equal(await app.locator("input, textarea, [contenteditable=true]").count(), 0, "no typing/search fields")
  assert.equal(await app.getByRole("button", { name: /keyboard|shortcuts|^\?$/i }).count(), 0, "? menu removed")
  assert.match(await app.innerText(), /PR #209/)
  assert.match(await app.innerText(), /The type checking using/)
  assert.equal(await page.locator("[data-demo-diff-stats]").count(), 0)
  assert.equal(await page.locator(".bd-diff-totals").innerText(), "+27 −11")
  const geometry = await app.evaluate((node: HTMLElement) => {
    const style = getComputedStyle(node)
    return {
      font: style.fontSize,
      row: style.lineHeight,
      header: getComputedStyle(node.querySelector(".bd-repo")!).backgroundColor,
      tabs: getComputedStyle(node.querySelector(".bd-tabs")!).backgroundColor,
      repoHeight: node.querySelector(".bd-repo")!.clientHeight,
      tabsHeight: node.querySelector(".bd-tabs")!.clientHeight,
      titleHeight: node.querySelector(".bd-diff-heading")!.clientHeight,
      sidebar: node.querySelector(".bd-files")!.getBoundingClientRect().width,
    }
  })
  assert.deepEqual(
    {
      font: geometry.font,
      row: geometry.row,
      header: geometry.header,
      tabs: geometry.tabs,
      repoHeight: geometry.repoHeight,
      tabsHeight: geometry.tabsHeight,
      titleHeight: geometry.titleHeight,
    },
    {
      font: "12px",
      row: "18px",
      header: "rgb(16, 22, 30)",
      tabs: "rgb(16, 22, 30)",
      repoHeight: 54,
      tabsHeight: 36,
      titleHeight: 18,
    },
  )
  assert(Math.abs(geometry.sidebar - 216) < 2, "sidebar matches native 30-column width")
  const delta = await page
    .locator('[data-opening="true"]')
    .evaluate((row: HTMLElement) => row.getBoundingClientRect().top - row.closest(".bd-diff-scroll")!.getBoundingClientRect().top)
  assert(Math.abs(delta - 18) < 3, "opening row matches terminal reference")
  const note = await page.locator(".bd-inline-comment").boundingBox()
  const source = await page.locator(".bd-diff-scroll").boundingBox()
  assert(note.x < source.x + source.width / 2, "narrow split sides use native full-width review card")
  assert.equal(await app.locator("img, iframe, script").count(), 0)
  const diffPane = app.locator(".bd-diff-scroll")
  const openingScroll = await diffPane.evaluate((node: HTMLElement) => node.scrollTop)
  await diffPane.evaluate((node: HTMLElement) => (node.scrollTop = 0))
  await diffPane.hover()
  const pageScroll = await page.evaluate(() => scrollY)
  assert(!(await app.evaluate((node: HTMLElement) => node.contains(document.activeElement))))
  await page.mouse.wheel(0, 180)
  await page.waitForFunction(() => document.querySelector(".bd-diff-scroll")!.scrollTop > 0, undefined, { timeout: 2000 })
  assert.equal(await page.evaluate(() => scrollY), pageScroll, "wheel stays in the demo")
  await page.mouse.wheel(180, 0)
  await page.waitForFunction(() => [...document.querySelectorAll(".bd-code-line code")].some((line) => line.scrollLeft > 0), undefined, {
    timeout: 2000,
  })
  assert(!(await app.evaluate((node: HTMLElement) => node.contains(document.activeElement))))
  await diffPane.evaluate((node: HTMLElement, top: number) => {
    node.scrollTop = top
    node.querySelectorAll("code").forEach((line) => (line.scrollLeft = 0))
  }, openingScroll)
  await app.focus()
  for (const key of ["5", "/", "?", "t", "j", "Escape"]) await app.press(key)
  assert.equal(await page.getByRole("dialog").count(), 0)
  assert.equal(await page.locator(".bd-diff-table.is-split").count(), 1)
  assert.match(await page.locator(".bd-path").innerText(), /renderer.ts/)
  await tab("Switch repository").click()
  const picker = page.getByRole("dialog", { name: "Switch repository" })
  await picker.waitFor()
  assert.equal(await picker.getByRole("button").count(), 1)
  assert.equal(await picker.locator("input, textarea, [contenteditable=true]").count(), 0)
  assert.match(await picker.textContent(), /anomalyco \/ opentui/)
  await page
    .getByRole("button", {
      name: "anomalyco/opentui — current repository",
      exact: true,
    })
    .click()
  assert.equal(await picker.count(), 0)
  assert.match(await page.locator(".bd-path").innerText(), /renderer.ts/)
  await context.setOffline(true)
  await page.getByRole("button", { name: "Back to discussion", exact: true }).click()
  assert.match(await app.innerText(), /Add support for testing React components/)
  const pullTitle = await app.locator(".bd-frame").getAttribute("aria-label")
  assert.equal(pullTitle, "Pull request #209: Add support for testing React components")
  const details = await Bun.file(resolve(root, "demo-data/details.json")).json()
  const shownFrame = () =>
    app.evaluate((node: HTMLElement, pages: any) => {
      const article = node.querySelector(".bd-frame") as HTMLElement
      const body = article.parentElement!
      const frames = pages[article.dataset.page!]
      const frame = frames.find((value: any) => String(value.width) === article.dataset.width)
      const cols = Math.floor(body.clientWidth / (parseFloat(getComputedStyle(node).fontSize) * 0.6))
      const rows = [...article.querySelectorAll(".bd-frame-row")]
      const mismatches = frame.spans.filter(([row, col, width, text]: [number, number, number, string]) => {
        const cell = [...rows[row]!.children].find((child) => (child as HTMLElement).style.left === `${col}ch`) as HTMLElement | undefined
        return !cell || cell.textContent !== text || cell.style.width !== `${width}ch`
      }).length
      return {
        width: frame.width,
        widest: Math.max(...frames.map((value: any) => value.width).filter((width: number) => width <= cols)),
        cols,
        offset: Number(article.dataset.offset),
        rows: rows.length,
        expectedRows: frame.rows,
        mismatches,
        overflow: body.scrollWidth - body.clientWidth,
      }
    }, details.pages)
  for (const [width, capture] of [
    [1440, 122],
    [1000, 122],
    [820, 88],
    [390, 48],
  ]) {
    await page.setViewportSize({ width: width!, height: 1000 })
    const frame = await shownFrame()
    assert.equal(frame.width, capture, `${width}px shows the ${capture}-column capture`)
    assert.equal(frame.width, frame.widest, "the widest capture that fits")
    const centered = frame.width >= 88 ? Math.floor((frame.cols - frame.width) / 2) : 0
    assert.equal(frame.offset, centered, "centered like the app's reading layout")
    assert.equal(frame.rows, frame.expectedRows)
    assert.equal(frame.mismatches, 0, `every captured cell is drawn at ${width}px`)
    assert(frame.overflow <= 0, `no horizontal overflow at ${width}px`)
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  const rail = await app.evaluate((node: HTMLElement) => {
    const cell = [...node.querySelectorAll(".bd-frame .is-box")].find((value) => value.textContent === "│")!
    const rows = cell.closest(".bd-frame-row")!.getBoundingClientRect()
    return { cell: cell.getBoundingClientRect().height, row: rows.height }
  })
  assert(rail.cell >= rail.row - 0.5, "box-drawing glyphs span the whole row")
  const cellColors = () =>
    app.evaluate((node: HTMLElement) =>
      [...node.querySelectorAll<HTMLElement>(".bd-frame-row > *")].slice(0, 40).map((cell) => ({
        index: Number(/--bd-cell-(\d+)/.exec(cell.style.color)?.[1] ?? -1),
        color: getComputedStyle(cell).color,
      })),
    )
  const hexColor = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`
  for (const mode of ["light", "dark"] as const) {
    await page.locator("[data-theme-toggle]").click()
    for (const cell of ((await cellColors()) as Array<{ index: number; color: string }>).filter((value) => value.index >= 0))
      assert.equal(cell.color, hexColor(details.palette[cell.index][mode === "light" ? 1 : 0]), `${mode} detail colors`)
  }
  await app.getByRole("button", { name: "Open commit 8e96ae7", exact: true }).click()
  assert.match(await app.locator(".bd-commit h2").innerText(), /add support for testing react components/)
  await tab("Pull requests (0)").click()
  await app.getByRole("button", { name: /#209 / }).click()
  assert.equal(await app.locator(".bd-frame").getAttribute("aria-label"), pullTitle)
  await menu(page.locator(".bd-frame"), "View diff")
  await menu(page.locator(".bd-diff-scroll"), "Back")
  assert.equal(await app.locator(".bd-frame").getAttribute("aria-label"), pullTitle)
  await menu(page.locator(".bd-frame"), "Back")
  assert.equal(await app.locator(".bd-list").count(), 1)
  await app.getByRole("button", { name: /#209 / }).click()
  assert.equal(await app.locator(".bd-frame").getAttribute("aria-label"), pullTitle)
  await menu(page.locator(".bd-frame"), "View diff")
  await page
    .getByRole("button", {
      name: "packages/react/src/reconciler/host-config.ts",
      exact: true,
    })
    .click()
  assert.match(await page.locator(".bd-path").innerText(), /host-config.ts/)
  assert.equal(await page.locator(".bd-diff-totals").innerText(), "+10 −1")
  await menu(page.locator(".bd-diff-scroll"), "Change layout")
  assert.equal(await page.locator(".is-unified").count(), 1)
  await menu(page.locator(".bd-diff-scroll"), "Toggle review comments")
  assert.equal(await page.locator(".bd-inline-comment").count(), 0)
  await menu(page.locator(".bd-diff-scroll"), "Toggle review comments")
  assert.equal(await page.locator(".bd-inline-comment").count(), 1)
  await tab("Code").click()
  assert.equal(await tab("Code").getAttribute("aria-current"), "page")
  const repositoryFiles = app.getByRole("complementary", { name: "Repository files" })
  assert.match(await repositoryFiles.innerText(), /main[\s\S]*packages\/[\s\S]*README\.md/)
  const readmePreview = app.getByRole("article", { name: "Repository README" })
  assert.match(await readmePreview.innerText(), /OpenTUI is a library/)
  assert.deepEqual(
    await readmePreview.getByRole("img").evaluateAll(async (images: HTMLImageElement[]) => {
      await Promise.all(images.map((image) => image.decode()))
      return images.map((image) => [image.alt, image.width])
    }),
    [
      ["OpenTUI logo", 150],
      ["npm version", 88],
      ["Core build status", 88],
    ],
  )
  await tab("Commits").click()
  await page.locator(".bd-item").first().click()
  assert.equal(await page.locator(".bd-commit").count(), 1)
  const commitTitle = await app.locator(".bd-commit h2").innerText()
  await page.locator(".bd-commit-file").first().click()
  assert.match(await app.innerText(), /Files \(1\)/)
  await tab("Back to commit").click()
  assert.equal(await app.locator(".bd-commit").count(), 1)
  assert.equal(await app.locator(".bd-commit h2").innerText(), commitTitle)
  await page.locator(".bd-commit-file").first().click()
  await menu(page.locator(".bd-diff-scroll"), "Back")
  assert.equal(await app.locator(".bd-commit h2").innerText(), commitTitle)
  await menu(page.locator(".bd-commit"), "Back")
  assert.equal(await app.locator(".bd-list").count(), 1)
  await tab("Issues (0)").click()
  await page.locator(".bd-item").first().click()
  assert.match(await app.innerText(), /minor feedback/)
  await tab("Actions").click()
  await page.locator(".bd-item").first().click()
  assert.equal(await page.locator(".bd-job").count(), 8)
  assert.match(await app.innerText(), /success · 22s/)
  assert.equal(await app.locator("input, textarea, [contenteditable=true]").count(), 0)
  await tab("Enlarge demo").click()
  assert(await expanded())
  await page.mouse.click(5, 500)
  assert(!(await expanded()))
  const bar = page.locator(".demo-window-bar")
  await bar.click({ position: { x: 500, y: 12 } })
  assert(await expanded(), "one title-bar click expands")
  await bar.click({ position: { x: 500, y: 12 } })
  assert(!(await expanded()), "one title-bar click restores")
  await context.setOffline(false)
  await page.reload({ waitUntil: "load" })
  await page.waitForLoadState("networkidle")
  await page.locator(".bd-diff-table").waitFor()
  assert.match(await page.locator(".bd-path").innerText(), /renderer.ts/)
  assert.equal(await page.evaluate(() => scrollY), 0)
  const files = app.locator(".bd-files")
  const containerWidth = async (width: number) => {
    await app.evaluate((node: HTMLElement, value: number) => {
      node.style.width = `${value}px`
    }, width)
    assert.equal(await app.evaluate((node: HTMLElement) => parseFloat(getComputedStyle(node).width)), width)
  }
  const toggleFiles = async (visible: boolean) => {
    await tab("Toggle changed files").click()
    assert.equal(await files.isVisible(), visible)
  }
  await containerWidth(576)
  assert.equal(await files.isVisible(), true)
  await toggleFiles(false)
  await containerWidth(575)
  assert.equal(await files.isVisible(), false)
  await toggleFiles(true)
  await toggleFiles(false)
  await toggleFiles(true)
  await containerWidth(576)
  assert.equal(await files.isVisible(), true)
  await toggleFiles(false)
  await containerWidth(575)
  assert.equal(await files.isVisible(), false)
  await toggleFiles(true)
  await app.locator(".bd-files button").first().click()
  assert.equal(await files.isVisible(), false, "selecting a file closes narrow sidebar")
  await toggleFiles(true)
  await toggleFiles(false)
  await containerWidth(575.5) // Container queries use fractional CSS pixels.
  assert.equal(await files.isVisible(), true)
  await toggleFiles(false)
  await toggleFiles(true)
  await app.evaluate((node: HTMLElement) => node.style.removeProperty("width"))
  const mobile = await context.newPage()
  await mobile.setViewportSize({ width: 390, height: 844 })
  await open(mobile, origin + prefix)
  await mobile.locator(".browser-demo").waitFor()
  assert(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(await mobile.locator(".is-unified").count(), 1)
  assert((await mobile.locator(".bd-code-line.removed").count()) > 0)
  await mobile.getByRole("button", { name: "Toggle changed files", exact: true }).click()
  await mobile
    .getByRole("button", {
      name: "packages/core/src/testing/test-renderer.ts",
      exact: true,
    })
    .click()
  assert.match(await mobile.locator(".bd-path").innerText(), /test-renderer.ts/)
  await mobile.getByRole("button", { name: "Switch repository", exact: true }).click()
  assert.equal(await mobile.getByRole("dialog").getByRole("button").count(), 1)
  await mobile.keyboard.press("Escape")
  assert.equal(await mobile.getByRole("dialog").count(), 0)
  await mobile.getByRole("button", { name: "Code", exact: true }).click()
  assert(await mobile.getByRole("complementary", { name: "Repository files" }).isVisible())
  assert(await mobile.locator(".bd-code").evaluate((body: HTMLElement) => body.scrollWidth <= body.clientWidth))
  const other = await context.newPage()
  await other.goto(origin + prefix)
  await other.locator(".browser-demo").waitFor()
  assert.match(await other.locator(".bd-path").innerText(), /renderer.ts/)
  const animated = await context.newPage()
  await animated.emulateMedia({ reducedMotion: "no-preference" })
  await open(animated, origin + prefix)
  await animated.locator(".browser-demo").waitFor()
  await animated.waitForTimeout(1000)
  const width = () => animated.locator("[data-demo]").evaluate((node: HTMLElement) => node.offsetWidth)
  const small = await width()
  await animated.getByRole("button", { name: "Enlarge demo", exact: true }).click()
  const widths: number[] = await animated.evaluate(
    () =>
      new Promise<number[]>((done) => {
        const demo = document.querySelector<HTMLElement>("[data-demo]")!
        const seen: number[] = []
        const began = performance.now()
        const tick = () => {
          seen.push(demo.offsetWidth)
          if (performance.now() - began < 1500) requestAnimationFrame(tick)
          else done(seen)
        }
        requestAnimationFrame(tick)
      }),
  )
  const large = widths.at(-1)!
  assert(large > small, "enlarging widens the demo")
  assert(
    widths.some((value) => value > small && value < large),
    "the demo animates between sizes",
  )
  for (let i = 0; i < 5; i++) {
    await animated.locator("[data-demo-expand]").click()
    await animated.waitForTimeout(60)
  }
  await animated.waitForFunction(
    (target: number) =>
      document.querySelector<HTMLElement>("[data-demo]")!.offsetWidth === target && !document.querySelector(".is-resizing"),
    small,
    { timeout: 10_000 },
  )
  assert.equal(await width(), small)
  assert.equal(await animated.locator(".is-resizing").count(), 0)
  assert.equal(await animated.evaluate(() => document.fullscreenElement), null)
  await animated.setViewportSize({ width: 2552, height: 1340 })
  await animated.evaluate(() => scrollTo({ top: 0, behavior: "instant" }))
  let expandedAt = 0
  for (const action of ["expand", "restore"]) {
    await animated.locator("[data-demo-expand]").click()
    const peak = await animated.evaluate(
      () =>
        new Promise<number>((done) => {
          const band = document.querySelector("#install")!
          const began = performance.now()
          let peak = 0
          const tick = () => {
            peak = Math.max(peak, innerHeight - band.getBoundingClientRect().top)
            if (performance.now() - began < 1500) requestAnimationFrame(tick)
            else done(peak)
          }
          requestAnimationFrame(tick)
        }),
    )
    assert(peak < 1, `install band stays hidden during ${action} (peak ${peak}px)`)
    const scrolled = await animated.evaluate(() => scrollY)
    if (action === "expand") {
      assert(scrolled > 0, "expanding scrolls the demo up under the header")
      expandedAt = scrolled
    } else assert.equal(scrolled, 0, "restoring returns to the top")
  }
  await animated.locator("[data-demo-expand]").click()
  await animated.waitForFunction(() => scrollY > 0)
  await animated.mouse.move(40, 700)
  await animated.mouse.wheel(0, -200)
  const stoppedAt = await animated.evaluate(
    () =>
      new Promise<number>((done) => {
        let last = scrollY
        let still = 0
        const tick = () => {
          still = scrollY === last ? still + 1 : 0
          last = scrollY
          if (still > 20) done(scrollY)
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
  )
  assert(stoppedAt < expandedAt - 100, `a wheel gesture during the expand scroll is not overridden (${stoppedAt} vs ${expandedAt})`)
  assert.deepEqual(errors, [])
  assert.deepEqual(sockets, [])
  assert.deepEqual(failures, [])
  const lightContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    reducedMotion: "reduce",
    colorScheme: "light",
  })
  const themed = await lightContext.newPage()
  // A separate list: the earlier deepEqual narrows `errors` to an empty array.
  const themeErrors: string[] = []
  themed.on("pageerror", (error: Error) => themeErrors.push(error.message))
  const theme = () => themed.evaluate(() => document.documentElement.dataset.theme)
  const demoCanvas = () => themed.locator(".browser-demo").evaluate((node: HTMLElement) => getComputedStyle(node).backgroundColor)
  const headerBackgrounds = () =>
    themed
      .locator(".bd-tabs, .bd-diff-heading")
      .evaluateAll((nodes: Element[]) => nodes.map((node) => getComputedStyle(node).backgroundColor))
  const token = () =>
    themed
      .locator(".bd-tok")
      .first()
      .evaluate((node: HTMLElement) => ({
        color: getComputedStyle(node).color,
        dark: node.style.getPropertyValue("--tk-dark"),
        light: node.style.getPropertyValue("--tk-light"),
      }))
  const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`
  await open(themed, origin + prefix)
  await themed.locator(".bd-diff-table").waitFor()
  assert.equal(await theme(), "light", "follows the system setting by default")
  assert.equal(await demoCanvas(), "rgb(255, 255, 255)")
  assert.deepEqual(await headerBackgrounds(), ["rgb(246, 248, 250)", "rgb(246, 248, 250)"])
  let tok = await token()
  assert.equal(tok.color, rgb(tok.light), "light syntax colors")
  assert(await themed.locator(".header .logo-on-light").isVisible())
  assert(!(await themed.locator(".header .logo-on-dark").isVisible()))
  const toggle = themed.locator("[data-theme-toggle]")
  assert.equal(await toggle.getAttribute("aria-label"), "Switch to dark mode")
  const pane = themed.locator(".bd-diff-scroll")
  await pane.evaluate((node: HTMLElement) => (node.scrollTop = 120))
  await toggle.click()
  assert.equal(await theme(), "dark")
  assert.equal(await demoCanvas(), "rgb(13, 17, 23)")
  assert.deepEqual(await headerBackgrounds(), ["rgb(16, 22, 30)", "rgb(16, 22, 30)"])
  tok = await token()
  assert.equal(tok.color, rgb(tok.dark), "dark syntax colors")
  assert.equal(await pane.evaluate((node: HTMLElement) => node.scrollTop), 120)
  assert.equal(await toggle.getAttribute("aria-label"), "Switch to light mode")
  assert(await themed.locator(".header .logo-on-dark").isVisible())
  await themed.reload({ waitUntil: "domcontentloaded" })
  assert.equal(await theme(), "dark")
  await themed.goto(origin + prefix + "docs/cli/", {
    waitUntil: "domcontentloaded",
  })
  assert.equal(await theme(), "dark")
  assert.equal(await themed.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), "rgb(16, 19, 24)")
  await themed.locator("[data-theme-toggle]").click()
  assert.equal(await theme(), "light")
  assert.equal(await themed.evaluate(() => getComputedStyle(document.documentElement).backgroundColor), "rgb(238, 241, 244)")
  const follow = await browser.newContext({ colorScheme: "light" })
  const live = await follow.newPage()
  await open(live, origin + prefix)
  await live.locator(".bd-diff-table").waitFor()
  await live.emulateMedia({ colorScheme: "dark" })
  await live.waitForFunction(() => document.documentElement.dataset.theme === "dark")
  assert.equal(
    await live.locator(".browser-demo").evaluate((node: HTMLElement) => getComputedStyle(node).backgroundColor),
    "rgb(13, 17, 23)",
  )
  const noScript = await browser.newContext({ javaScriptEnabled: false })
  const plain = await noScript.newPage()
  await plain.goto(origin + prefix)
  assert(!(await plain.locator("[data-theme-toggle]").isVisible()))
  const installContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    permissions: ["clipboard-read", "clipboard-write"],
  })
  const installPage = await installContext.newPage()
  installPage.on("pageerror", (error: Error) => themeErrors.push(error.message))
  await open(installPage, origin + prefix + "#install")
  assert.deepEqual(await installPage.getByRole("tab").allTextContents(), ["Curl", "Homebrew", "npm", "Nix"])
  const shown = () => installPage.locator(".install-option:visible")
  assert.equal(await shown().count(), 1)
  assert.match(await shown().innerText(), /curl -fsSL/)
  assert.equal(await shown().getAttribute("data-copy"), expectedCurl)
  assert.equal(
    (await shown().locator(".prompt").allTextContents()).filter((text: string) => text === "$").length,
    1,
    "continuation lines do not repeat the shell prompt",
  )
  assert.equal(await installPage.locator(".start-section").getByText("Requires").count(), 0, "README-only notes stay off the site")
  assert.match(await installPage.locator(".start-section").innerText(), /Available for macOS and Linux\./)
  const installCopy = installPage.getByRole("button", { name: "Copy install command", exact: true })
  assert(await installCopy.locator('[data-copy-icon="copy"]').isVisible())
  assert.equal((await installCopy.textContent())?.trim(), "", "copy control is icon-only")
  const copySize = await installCopy.boundingBox()
  assert(copySize)
  assert.equal(await installPage.locator(".install-header .install-copy").count(), 0)
  const assertCopyOnCommand = async () => {
    const layout = await installPage.locator(".install-command").evaluate((node: HTMLElement) => {
      const line = node.querySelector(".install-option:not([hidden]) .command-line:not(.install-heading)")!
      const command = line.getBoundingClientRect()
      const icon = node.querySelector(".install-copy")!.getBoundingClientRect()
      return {
        gap: icon.left - command.right,
        alignment: icon.top + icon.height / 2 - command.top - parseFloat(getComputedStyle(line).lineHeight) / 2,
      }
    })
    assert(layout.gap >= 8, "copy icon does not overlap the command")
    assert(Math.abs(layout.alignment) <= 2, "copy icon aligns with the first command line")
  }
  await assertCopyOnCommand()
  const intro = await installPage.locator(".start-section > div").first().boundingBox()
  const panel = await installPage.locator(".install-picker").boundingBox()
  assert(intro && panel)
  assert.equal(intro.x, panel.x)
  assert(panel.y >= intro.y + intro.height + 24)
  for (const name of ["Curl", "Homebrew", "npm", "Nix"]) {
    await installPage.getByRole("tab", { name, exact: true }).click()
    assert(
      await shown()
        .locator("pre")
        .evaluate((pre: HTMLElement) => pre.scrollWidth <= pre.clientWidth + 1),
      `${name} command fits without horizontal overflow`,
    )
  }
  await installPage.getByRole("tab", { name: "npm", exact: true }).click()
  assert.match(await shown().innerText(), /npm install --global @leohenon\/opengh/)
  await installPage.getByRole("tab", { name: "npm", exact: true }).press("ArrowRight")
  assert.match(await shown().innerText(), /nix profile install/)
  await installPage.locator(".install-copy").click()
  assert.equal(
    await installPage.evaluate(() => navigator.clipboard.readText()),
    "nix profile install github:leohenon/opengh#opengh nixpkgs#gh",
  )
  await installCopy.locator('[data-copy-icon="copied"]').waitFor()
  assert.equal(await installCopy.getByRole("status").textContent(), "Copied")
  const copiedSize = await installCopy.boundingBox()
  assert(copiedSize)
  assert.equal(copiedSize.width, copySize.width)
  assert.equal(copiedSize.height, copySize.height)
  await installPage.reload({ waitUntil: "load" })
  await installPage.waitForLoadState("networkidle")
  assert.equal(await installPage.getByRole("tab", { selected: true }).textContent(), "Curl")
  for (const width of [320, 390, 760, 1024, 1440]) {
    await installPage.setViewportSize({ width, height: 1000 })
    for (const name of ["Curl", "Homebrew", "npm", "Nix"]) {
      const method = installPage.getByRole("tab", { name, exact: true })
      await method.click()
      assert(
        await shown()
          .locator("pre")
          .evaluate((pre: HTMLElement) => pre.scrollWidth <= pre.clientWidth + 1),
        `${name} fits at ${width}px`,
      )
      await assertCopyOnCommand()
    }
    assert(
      await installPage.locator(".install-tabs").evaluate((tabs: HTMLElement) => tabs.scrollWidth <= tabs.clientWidth + 1),
      `all install tabs fit at ${width}px`,
    )
    assert(await installPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no page overflow at ${width}px`)
  }
  await installPage.setViewportSize({ width: 320, height: 1000 })
  await installPage.getByRole("tab", { name: "Curl", exact: true }).click()
  await installPage.locator(".install-copy").click()
  assert.equal(await installPage.evaluate(() => navigator.clipboard.readText()), expectedCurl)
  assert(
    await installPage.locator(".install-tabs").evaluate((tabs: HTMLElement) => tabs.scrollWidth <= tabs.clientWidth + 1),
    "copy feedback does not hide tabs",
  )
  await installPage.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", {
      configurable: true,
      value: async () => {
        throw new Error("Clipboard unavailable")
      },
    })
  })
  await installCopy.click()
  await installCopy.locator('[data-copy-icon="error"]').waitFor()
  assert.equal(await installCopy.getByRole("status").textContent(), "Could not copy")
  await installCopy.locator('[data-copy-icon="copy"]').waitFor()
  assert.equal(await installCopy.getAttribute("title"), "Copy install command")
  const plainInstall = await noScript.newPage()
  await plainInstall.goto(origin + prefix)
  assert(!(await plainInstall.getByRole("tablist").isVisible()))
  assert(!(await plainInstall.locator(".install-copy").isVisible()))
  assert.equal(await plainInstall.locator(".install-option:visible").count(), 4)
  const plainInstallLink = plainInstall.getByRole("link", { name: "Install", exact: true })
  assert.equal(await plainInstallLink.getAttribute("href"), "#install")
  await plainInstallLink.click()
  assert.match(plainInstall.url(), /#install$/)
  const landing = await installContext.newPage()
  await open(landing, origin + prefix)
  for (const width of [390, 480, 700, 1000, 1440, 2552]) {
    await landing.setViewportSize({ width, height: 900 })
    await landing.evaluate(() => document.fonts.ready)
    const edges = await landing.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect()
      const tagline = document.querySelector(".hero-description")!
      return {
        left: [".brand", ".hero h1", ".demo-window", ".start-section h2", ".install-picker"].map((s) => Math.round(box(s).left)),
        right: [".theme-toggle", ".demo-window", ".install-picker"].map((s) => Math.round(box(s).right)),
        taglineLines: Math.round(box(".hero-description").height / parseFloat(getComputedStyle(tagline).lineHeight)),
      }
    })
    assert.equal(new Set(edges.left).size, 1, `shared left edge at ${width}px: ${edges.left}`)
    assert.equal(new Set(edges.right).size, 1, `shared right edge at ${width}px: ${edges.right}`)
    if (width >= 1000) assert.equal(edges.taglineLines, 1, `tagline fits one line at ${width}px`)
  }
  for (const [width, height] of [
    [390, 844],
    [390, 1400],
    [700, 1400],
    [1440, 900],
    [1440, 1300],
    [2552, 1390],
    [2552, 1600],
  ]) {
    await landing.setViewportSize({ width, height })
    const fold = await landing.evaluate(() => ({
      band: document.querySelector("#install")!.getBoundingClientRect().top,
      heading: document.querySelector("#install h2")!.getBoundingClientRect().top,
    }))
    assert(fold.heading >= height, `install heading starts below the fold at ${width}x${height}`)
    assert(fold.band >= height, `no install band background shows at ${width}x${height}`)
  }
  await landing.setViewportSize({ width: 1440, height: 1000 })
  assert.equal(await landing.locator(".header-cta").count(), 0)
  landing.on("pageerror", (error: Error) => themeErrors.push(error.message))
  assert.equal(
    await landing.locator("#install").getByRole("link", { name: "GitHub CLI", exact: true }).getAttribute("href"),
    "docs/installation/#authenticate",
  )
  const heroInstall = landing.getByRole("link", { name: "Install", exact: true })
  assert.equal(await heroInstall.getAttribute("href"), "#install")
  assert.equal(await landing.locator(".hero").getByRole("button", { name: "Install" }).count(), 0)
  await landing.evaluate(() => navigator.clipboard.writeText("unchanged"))
  await heroInstall.click()
  await landing.waitForFunction(() => scrollY > 0 && document.querySelector("#install")!.getBoundingClientRect().top < innerHeight)
  assert.equal(await landing.evaluate(() => navigator.clipboard.readText()), "unchanged")
  const beforeWheel = await landing.evaluate(() => scrollY)
  await landing.mouse.wheel(0, 900)
  await landing.waitForFunction((from: number) => scrollY > from, beforeWheel)
  assert.equal(await landing.evaluate(() => Math.round(document.querySelector(".header")!.getBoundingClientRect().top)), 0)
  assert.equal(await landing.getByRole("link", { name: "Read the docs" }).count(), 0)
  assert.equal(await landing.locator("footer").count(), 0)
  assert.deepEqual(
    await landing
      .locator(".header nav a")
      .evaluateAll((links: Element[]) => links.map((a) => [a.textContent?.trim(), a.getAttribute("href")])),
    [
      ["Documentation", "docs/"],
      ["GitHub ↗", "https://github.com/leohenon/opengh"],
      ["npm ↗", "https://www.npmjs.com/package/@leohenon/opengh"],
    ],
  )
  await landing.close()
  console.log("Passed hero Install: scrolls to the install section, with and without JavaScript.")
  const docsPage = await installContext.newPage()
  docsPage.on("pageerror", (error: Error) => themeErrors.push(error.message))
  await open(docsPage, origin + prefix + "docs/cli/")
  const docsNav = docsPage.getByRole("navigation", { name: "Documentation", exact: true })
  assert.equal(await docsPage.locator(".doc-breadcrumb").count(), 0)
  assert.equal(await docsPage.getByRole("heading", { name: "CLI reference", exact: true }).count(), 1)
  assert(await docsPage.locator(".docs-menu summary").isHidden(), "desktop navigation has no duplicate caption")
  assert(await docsNav.isVisible())
  assert(await docsPage.getByRole("navigation", { name: "On this page", exact: true }).isVisible())
  const codeBlock = docsPage.locator(".code-block").first()
  const codeText = await codeBlock.locator("code").textContent()
  const codeCopy = codeBlock.getByRole("button", { name: "Copy code to clipboard", exact: true })
  assert.equal((await codeCopy.textContent())?.trim(), "", "docs copy control is icon-only")
  assert.equal(await codeBlock.locator("pre .copy-button").count(), 0)
  const codeFont = await codeBlock.locator("code").evaluate((node: HTMLElement) => ({
    family: getComputedStyle(node).fontFamily,
    size: parseFloat(getComputedStyle(node).fontSize),
  }))
  assert.match(codeFont.family, /JetBrains Mono/)
  assert(codeFont.size >= 13)
  await codeCopy.press("Enter")
  await codeCopy.locator('[data-copy-icon="copied"]').waitFor()
  assert.equal(await docsPage.evaluate(() => navigator.clipboard.readText()), codeText)
  assert.equal(await codeCopy.getByRole("status").textContent(), "Copied")
  assert.equal(await docsNav.getByRole("link", { name: "Overview", exact: true }).count(), 0)
  assert.equal(await docsNav.getByRole("link", { name: "Usage", exact: true }).getAttribute("href"), "../usage/")
  assert.equal(await docsNav.getByRole("link", { name: "Agent CLI", exact: true }).getAttribute("href"), "../agent-cli/")
  assert.equal(await docsPage.locator(".prose").getByRole("link", { name: "Agent CLI", exact: true }).getAttribute("href"), "../agent-cli/")
  await docsNav.getByRole("link", { name: "Usage", exact: true }).click()
  assert(await docsPage.getByRole("heading", { name: "Navigation", exact: true }).isVisible())
  assert.equal(await docsPage.getByRole("heading", { name: "Reviews", exact: true }).count(), 1)
  const fonts = await docsPage.evaluate(() => {
    const family = (selector: string) => getComputedStyle(document.querySelector(selector)!).fontFamily
    return { prose: family(".prose p"), heading: family(".prose h2"), code: family(".prose :not(pre) > code") }
  })
  assert.doesNotMatch(fonts.prose, /JetBrains Mono/)
  assert.match(fonts.heading, /JetBrains Mono/)
  assert.match(fonts.code, /JetBrains Mono/)
  const installDoc = await Bun.file(resolve(import.meta.dir, "../docs/installation.md")).text()
  const installBlock = /```sh\n([\s\S]*?)```/.exec(installDoc)![1]!
  const installChoices = installBlock
    .trim()
    .split(/\n\s*\n/)
    .map((group) => group.split("\n"))
    .map(([heading, ...lines]) => ({ name: heading!.replace(/^#+\s*/, ""), command: lines.join("\n") }))
  assert(installChoices.length > 1 && installChoices.every((choice) => choice.name && choice.command))
  await open(docsPage, origin + prefix + "docs/installation/")
  const choiceBlock = docsPage.locator(".code-block").first()
  assert.equal(await choiceBlock.locator("code").textContent(), installBlock, "the block shows the docs text as written")
  assert.equal(await choiceBlock.getByRole("button", { name: "Copy code to clipboard" }).count(), 0)
  assert.deepEqual(
    await choiceBlock.getByRole("button").evaluateAll((nodes: HTMLElement[]) => nodes.map((node) => node.getAttribute("aria-label"))),
    installChoices.map((choice) => `Copy ${choice.name} command`),
  )
  for (const width of [1440, 390]) {
    await docsPage.setViewportSize({ width, height: 900 })
    const placement = await choiceBlock.evaluate(
      (block: HTMLElement, commands: string[]) => {
        const code = block.querySelector("code")!
        const text = code.firstChild!
        const pre = block.querySelector("pre")!.getBoundingClientRect()
        return [...block.querySelectorAll(".copy-button")].map((button, i) => {
          const first = commands[i]!.split("\n")[0]!
          const start = text.textContent!.indexOf(first)
          const range = document.createRange()
          range.setStart(text, start)
          range.setEnd(text, start + first.length)
          const line = range.getClientRects()[0]!
          const box = button.getBoundingClientRect()
          return { offset: Math.abs(box.top + box.height / 2 - (line.top + line.height / 2)), clear: box.left >= pre.right - 0.5 }
        })
      },
      installChoices.map((choice) => choice.command),
    )
    for (const [i, button] of placement.entries()) {
      assert(button.offset <= 1, `${installChoices[i]!.name} copy sits on its command line at ${width}px`)
      assert(button.clear, `${installChoices[i]!.name} copy does not cover the code at ${width}px`)
    }
  }
  await docsPage.setViewportSize({ width: 1440, height: 900 })
  for (const choice of installChoices) {
    const button = choiceBlock.getByRole("button", { name: `Copy ${choice.name} command`, exact: true })
    await button.click()
    await button.locator('[data-copy-icon="copied"]').waitFor()
    assert.equal(await docsPage.evaluate(() => navigator.clipboard.readText()), choice.command, `${choice.name} copies only its command`)
  }
  const plainBlock = docsPage.locator(".code-block").nth(1)
  assert.equal(await plainBlock.getByRole("button").count(), 1)
  assert.equal(await plainBlock.getByRole("button").getAttribute("aria-label"), "Copy code to clipboard")
  await open(docsPage, origin + prefix + "docs/keybindings/")
  const toc = docsPage.getByRole("navigation", { name: "On this page", exact: true })
  const sectionIds = await toc.getByRole("link").evaluateAll((nodes: HTMLAnchorElement[]) => nodes.map((node) => node.hash.slice(1)))
  assert(sectionIds.length > 6)
  const settled = () => docsPage.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  const marked = async () => {
    await settled()
    return toc.locator("a[aria-current]").evaluateAll((nodes: HTMLAnchorElement[]) => nodes.map((node) => node.hash.slice(1)))
  }
  const scrollPage = (script: string) => docsPage.evaluate(script)
  assert.deepEqual(await marked(), [], "nothing is marked above the first section")
  await scrollPage(`document.getElementById(${JSON.stringify(sectionIds[4])}).scrollIntoView({ behavior: "instant" })`)
  assert.deepEqual(await marked(), [sectionIds[4]], "a heading under the header marks its section")
  await scrollPage("scrollBy({ top: -40, behavior: 'instant' })")
  assert.deepEqual(await marked(), [sectionIds[3]], "above that heading, the previous section is current")
  const tocColors = await toc.evaluate((nav: HTMLElement) => [...nav.querySelectorAll("a")].map((link) => getComputedStyle(link).color))
  assert.equal(new Set(tocColors).size, 2, "the current link stands out from the rest")
  await scrollPage("scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })")
  assert.deepEqual(await marked(), [sectionIds.at(-1)], "the end of the page marks the last section")
  await toc.getByRole("link").nth(1).click()
  assert.deepEqual(await marked(), [sectionIds[1]])
  await docsPage.waitForFunction(
    (id: string) => Math.abs(document.getElementById(id)!.getBoundingClientRect().top - 100) < 2,
    sectionIds[1],
  )
  assert.deepEqual(await marked(), [sectionIds[1]])
  await docsPage.mouse.move(700, 500)
  await docsPage.mouse.wheel(0, 100_000)
  await docsPage.waitForFunction(() => innerHeight + scrollY >= document.documentElement.scrollHeight - 2)
  assert.deepEqual(await marked(), [sectionIds.at(-1)], "scrolling releases the clicked link")
  await open(docsPage, origin + prefix + "docs/configuration/")
  assert.equal(
    await docsPage.locator(".prose").getByRole("link", { name: "bundled themes", exact: true }).getAttribute("href"),
    "https://github.com/leohenon/opengh/tree/main/src/theme/assets",
  )
  assert(
    await docsPage
      .locator(".prose td:first-child code")
      .evaluateAll((codes: Element[]) => codes.length > 0 && codes.every((code) => code.getClientRects().length === 1)),
    "configuration option names stay on one line",
  )
  await open(docsPage, origin + prefix + "docs/cli/")
  for (const width of [320, 390, 760, 820, 1440]) {
    await docsPage.setViewportSize({ width, height: 1000 })
    await docsPage.waitForFunction(
      (compact: boolean) => document.querySelector<HTMLDetailsElement>(".docs-menu")!.open !== compact,
      width <= 760,
    )
    if (width <= 760) {
      const heading = await docsPage.locator(".prose h1").boundingBox()
      assert(heading && heading.y < 340, `article title is visible near the top at ${width}px`)
      assert(await docsNav.isHidden())
      await docsPage.locator(".docs-menu summary").click()
      assert(await docsNav.isVisible())
      const sizing = await docsNav.evaluate((nav: HTMLElement) => ({
        nav: nav.clientWidth,
        link: nav.querySelector("a")!.getBoundingClientRect().width,
      }))
      assert(Math.abs(sizing.nav - sizing.link) <= 1, "mobile links use the full navigation width")
      await docsPage.locator(".docs-menu summary").click()
    } else {
      assert(await docsNav.isVisible())
      assert(await docsPage.locator(".docs-menu summary").isHidden())
    }
    assert(await docsPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `docs fit at ${width}px`)
    const row = await docsPage
      .locator(".code-block")
      .first()
      .evaluate((block: HTMLElement) => {
        const pre = block.querySelector("pre")!
        const code = pre.getBoundingClientRect()
        const button = block.querySelector(".copy-button")!.getBoundingClientRect()
        const style = getComputedStyle(pre)
        return {
          gap: button.left - code.right,
          alignment: button.top + button.height / 2 - code.top - parseFloat(style.paddingTop) - parseFloat(style.lineHeight) / 2,
        }
      })
    assert(row.gap >= -1, "copy control has its own non-overlapping column")
    assert(Math.abs(row.alignment) <= 2, "copy icon aligns with the first code line")
  }
  const search = docsPage.getByRole("searchbox", {
    name: "Search documentation",
  })
  await docsPage.locator("body").press("/")
  assert(await search.evaluate((el: HTMLElement) => el === document.activeElement))
  await search.fill("resume")
  const results = docsPage.locator(".docs-search-results a")
  await results.first().waitFor()
  assert(await docsPage.locator(".docs-menu").isHidden(), "results replace the list")
  assert.match(await results.first().innerText(), /Resume/)
  assert(await results.first().locator("mark").count())
  const clearSearch = docsPage.getByRole("button", { name: "Clear search", exact: true })
  assert(await clearSearch.isVisible())
  await clearSearch.click()
  assert.equal(await search.inputValue(), "")
  assert.equal(await search.getAttribute("aria-expanded"), "false")
  assert(await clearSearch.isHidden())
  assert(await search.evaluate((input: HTMLElement) => input === document.activeElement))
  await search.fill("resume")
  await results.first().waitFor()
  await search.press("ArrowDown")
  await docsPage.keyboard.press("Escape")
  assert.equal(await search.inputValue(), "", "Escape from a result clears and closes search in one press")
  assert(await search.evaluate((input: HTMLElement) => input === document.activeElement))
  await search.fill("zzqqxx")
  await docsPage.getByText("No results for “zzqqxx”").waitFor()
  await search.press("Escape")
  assert.equal(await search.inputValue(), "")
  assert(await docsPage.locator(".docs-menu").isVisible(), "list returns")
  await open(docsPage, origin + prefix + "docs/")
  assert.equal(await docsPage.locator(".docs-sidebar, .docs-menu, .doc-source, .doc-breadcrumb").count(), 0)
  assert.equal(await docsPage.locator("main h1").count(), 1)
  assert.equal(await docsPage.locator(".doc-card").count(), docCount)
  for (const width of [320, 390, 820, 1440, 2560]) {
    await docsPage.setViewportSize({ width, height: 1000 })
    assert(await search.isVisible())
    const field = await docsPage.locator(".docs-search-field").boundingBox()
    const cards = await docsPage.locator(".doc-cards").boundingBox()
    assert(field && cards)
    assert(Math.abs(field.x - cards.x) <= 1 && Math.abs(field.width - cards.width) <= 1, "search aligns with the full card grid")
    assert(field.height >= 48, "index search has a comfortable control height")
    assert(await docsPage.locator(".docs-search-icon").isVisible())
    assert(await docsPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `docs index fits at ${width}px`)
  }
  await search.fill("resume")
  await results.first().waitFor()
  assert(await docsPage.locator(".doc-cards").isHidden(), "index results replace duplicate navigation cards")
  await search.press("Escape")
  assert(await docsPage.locator(".doc-cards").isVisible())
  await search.fill("resume last page")
  await results.first().waitFor()
  await search.press("Enter")
  await docsPage.waitForURL(/\/docs\/cli\/#resume-the-last-page$/)
  assert(await docsPage.locator("#resume-the-last-page").isVisible())
  const plainDocs = await (await browser.newContext({ javaScriptEnabled: false })).newPage()
  await plainDocs.goto(origin + prefix + "docs/cli/")
  assert(!(await plainDocs.locator("[data-docs-search]").isVisible()))
  assert(await plainDocs.getByRole("navigation", { name: "Documentation", exact: true }).isVisible())
  assert.equal(await plainDocs.locator(".copy-button").count(), 0)
  await plainDocs.goto(origin + prefix + "docs/")
  assert.equal(await plainDocs.locator(".doc-card").count(), docCount)
  assert.equal(await plainDocs.locator(".docs-sidebar").count(), 0)
  await plainDocs.context().close()
  console.log(
    "Passed docs layout: single index navigation, compact/full-width mobile menu, article hierarchy, icon copy, and no-JS fallback.",
  )
  console.log("Passed docs search: / shortcut, marked results, empty state, Escape, Enter opens section, hidden without JS.")
  await Promise.all([lightContext.close(), follow.close(), noScript.close(), installContext.close()])
  assert.deepEqual(themeErrors, [])
  console.log("Passed install picker: README methods as tabs, copy, always opens on Curl, no-JS list.")
  console.log("Passed diff back-navigation and container-width file-toggle regressions.")
  console.log("Passed light/dark switch: system default, toggle, persistence, live system changes, demo recolor in place.")
  console.log(
    "Passed all five requests: native geometry/palette and diff alignment; no app shortcuts/search; one-repo non-typing switcher; no ? menu; no Try. Static/offline navigation, mouse menus, mobile and window controls also passed.",
  )
} finally {
  await browser.close()
  server.stop(true)
}
