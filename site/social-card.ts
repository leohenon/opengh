// Renders the link-preview card (og:image) to site/public/social-card.png from
// the logo and README screenshot in docs/assets. Rerun when those change:
//   OPENGH_PLAYWRIGHT_PATH=<playwright package> bun site/social-card.ts
import { resolve } from "node:path"

const packagePath = process.env.OPENGH_PLAYWRIGHT_PATH || "playwright"
const { chromium } = await import(packagePath).catch(() => {
  throw new Error("The social card needs Playwright. Set OPENGH_PLAYWRIGHT_PATH to its package path.")
})
const out = resolve(import.meta.dir, "public/social-card.png")
const asset = async (name: string) =>
  `data:image/png;base64,${Buffer.from(await Bun.file(resolve(import.meta.dir, "../docs/assets", name)).arrayBuffer()).toString("base64")}`

// 1200×630 is the 1.91:1 size link previews show uncropped. X trims to 2:1, so
// nothing important sits within 15px of the top or bottom edge.
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@import url("https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@700&display=block");
body { margin: 0; width: 1200px; height: 630px; overflow: hidden; position: relative; background: #101318; color: #edf0f5;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
header { position: absolute; top: 60px; left: 72px; right: 72px; }
img.logo { display: block; height: 40px; }
h1 { margin: 26px 0 0; font: 700 60px/1.05 "JetBrains Mono", monospace; letter-spacing: -0.01em; }
p { margin: 16px 0 0; font-size: 25px; line-height: 1.4; color: #a1adbd; }
img.app { position: absolute; top: 296px; left: 72px; width: 1056px; }
</style></head><body>
<header><img class="logo" src="${await asset("logo-dark-jetbrains.png")}" alt=""><h1>GitHub in your terminal</h1>
<p>Issues, pull requests, and reviews in the GitHub layout you already know.</p></header>
<img class="app" src="${await asset("screenshot-dark.png")}" alt="">
</body></html>`

const browser = await chromium.launch({ channel: "chrome", headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } })
  await page.setContent(html, { waitUntil: "networkidle" })
  await page.evaluate(() => document.fonts.ready)
  if (!(await page.evaluate(() => document.fonts.check('700 60px "JetBrains Mono"')))) throw new Error("JetBrains Mono did not load")
  await page.screenshot({ path: out })
} finally {
  await browser.close()
}
console.log(`Wrote ${out} (${Bun.file(out).size} bytes)`)
