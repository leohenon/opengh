import { lstatSync } from "node:fs"
import { cp, mkdir, readdir, rm } from "node:fs/promises"
import { basename, dirname, relative, resolve, sep } from "node:path"
import { unified } from "unified"
import remarkParse from "remark-parse"
import remarkGfm from "remark-gfm"
import remarkRehype from "remark-rehype"
import rehypeRaw from "rehype-raw"
import { toHtml } from "hast-util-to-html"
import { visit } from "unist-util-visit"
import type { Element, Root } from "hast"
import { docOrder, hiddenDocs } from "./content"
import { createBrowserDemoData } from "./demo/browser-data"

const root = resolve(import.meta.dir, "..")
// Public address of the site: the GitHub Pages project site by default. Set
// OPENGH_SITE_URL to build for another address, such as a custom domain.
const publicSiteUrl = "https://leohenon.github.io/opengh/"
const siteUrl = (() => {
  const value = process.env.OPENGH_SITE_URL ?? publicSiteUrl
  try {
    return new URL(value)
  } catch {
    throw new Error(`OPENGH_SITE_URL must be an absolute URL, got: ${value}`)
  }
})()
if (!siteUrl.pathname.endsWith("/")) siteUrl.pathname += "/"
const absolute = (file: string) => new URL(file.replace(/(^|\/)index\.html$/, "$1"), siteUrl).href
const out = resolve(import.meta.dir, "dist")
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;")
const docFiles = (await readdir(resolve(root, "docs"))).filter((f) => f.endsWith(".md") && !hiddenDocs.includes(f.slice(0, -3))).sort()
const rank = (slug: string) => {
  const index = docOrder.indexOf(slug)
  return index < 0 ? docOrder.length : index
}
const pages = docFiles
  .map((f) => ({ slug: f.slice(0, -3), source: `docs/${f}` }))
  .sort((a, b) => rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug))
const routes = new Map(pages.map((p) => [resolve(root, p.source), `docs/${p.slug}/index.html`]))
routes.set(resolve(root, "README.md"), "index.html")
const url = (from: string, to: string) => {
  const r = relative(dirname(from), to).replaceAll("\\", "/")
  return r.endsWith("index.html") ? r.slice(0, -10) || "./" : r
}
const docUrl = (from: string, slug: string) => url(from, `docs/${slug}/index.html`)
const assetRoot = resolve(root, "docs/assets")
const sourceFiles = new Set<string>()
function rewriteLinks(node: Element, file: string, markdownFile: string) {
  for (const key of ["href", "src", "srcSet"]) {
    const value = node.properties[key]
    if (typeof value !== "string") continue
    const publicDocsUrl = publicSiteUrl + "docs/"
    if (key === "href" && value.startsWith(publicDocsUrl)) {
      node.properties.href = url(file, "docs/index.html") + value.slice(publicDocsUrl.length)
      continue
    }
    if (/^(?:[a-z]+:|\/|#)/i.test(value)) continue
    const hash = value.indexOf("#")
    const path = hash < 0 ? value : value.slice(0, hash)
    const fragment = hash < 0 ? "" : value.slice(hash)
    const source = resolve(dirname(resolve(root, markdownFile)), decodeURI(path))
    const route = routes.get(source)
    if (route) node.properties[key] = url(file, route) + fragment
    else if (source.startsWith(assetRoot + sep)) node.properties[key] = url(file, `assets/docs/${relative(assetRoot, source)}`) + fragment
    else if (source.startsWith(root + sep)) {
      const entry = lstatSync(source, { throwIfNoEntry: false })
      if (entry?.isDirectory() && key === "href")
        node.properties[key] =
          `https://github.com/leohenon/opengh/tree/main/${relative(root, source).split(sep).map(encodeURIComponent).join("/")}` + fragment
      else if (entry?.isFile()) {
        sourceFiles.add(source)
        node.properties[key] = url(file, `sources/${relative(root, source)}`) + fragment
      }
    }
  }
}
const card = new DataView(await Bun.file(resolve(import.meta.dir, "public/social-card.png")).arrayBuffer())
const cardTags = `<meta property="og:image" content="${absolute("social-card.png")}"><meta property="og:image:width" content="${card.getUint32(16)}"><meta property="og:image:height" content="${card.getUint32(20)}"><meta property="og:image:alt" content="opengh: GitHub in your terminal, showing a pull request diff"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:image:alt" content="opengh: GitHub in your terminal, showing a pull request diff">`
const logo = (file: string) =>
  `<img class="logo-on-dark" src="${url(file, "assets/docs/logo-dark-jetbrains.png")}" alt="opengh" width="1393" height="400"><img class="logo-on-light" src="${url(file, "assets/docs/logo-light-jetbrains.png")}" alt="opengh" width="1393" height="400">`
function layout(file: string, title: string, description: string, body: string, docs = false) {
  const home = url(file, "index.html")
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="${escape(description)}"><meta name="color-scheme" content="dark light"><meta name="theme-color" content="#101318"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:type" content="website"><meta property="og:url" content="${absolute(file)}">${cardTags}${file === "404.html" ? `<meta name="robots" content="noindex"><base href="${siteUrl.pathname}">` : `<link rel="canonical" href="${absolute(file)}">`}<title>${escape(title)}</title><link rel="icon" href="${url(file, "favicon.png")}" type="image/png" sizes="64x64"><link rel="stylesheet" href="${url(file, "style.css")}"><script src="${url(file, "theme.js")}"></script>${docs ? "" : `<script src="${url(file, "top.js")}"></script>`}<script src="${url(file, "app.js")}" defer></script></head><body${docs ? ' class="docs-page"' : ""}><a class="skip-link" href="#main">Skip to content</a><header class="header"><div class="header-inner"><a class="brand" href="${home}" aria-label="opengh home">${logo(file)}</a><nav aria-label="Main navigation"><a ${docs ? 'aria-current="true"' : ""} href="${url(file, "docs/index.html")}">Documentation</a><a href="https://github.com/leohenon/opengh">GitHub <span aria-hidden="true">↗</span></a><a href="https://www.npmjs.com/package/@leohenon/opengh">npm <span aria-hidden="true">↗</span></a></nav><div class="header-actions"><button class="theme-toggle" type="button" data-theme-toggle hidden aria-label="Switch theme"><svg class="icon-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg><svg class="icon-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg></button></div></div></header>${body}</body></html>`
}
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
await cp(resolve(import.meta.dir, "public"), out, { recursive: true })
await Bun.write(resolve(out, ".nojekyll"), "")
async function write(file: string, html: string) {
  await mkdir(dirname(resolve(out, file)), { recursive: true })
  await Bun.write(resolve(out, file), html)
}
await Bun.write(resolve(out, "demo-data/app.json"), JSON.stringify(await createBrowserDemoData()))
async function renderDetailFrames(target: string) {
  const inputs = [
    "site/demo/detail-frames.tsx",
    "site/demo/fixtures/github.json",
    "site/demo/fixtures/manifest.json",
    "bun.lock",
    ...[...new Bun.Glob("src/**/*").scanSync({ cwd: root })].sort(),
  ]
  const hash = new Bun.CryptoHasher("sha256")
  for (const file of inputs) hash.update(file).update(await Bun.file(resolve(root, file)).arrayBuffer())
  hash.update(process.env.OPENGH_DEMO_NOW ?? String(Math.floor(Date.now() / 3_600_000)))
  const cache = resolve(root, "node_modules/.cache/opengh-site", `detail-frames-${hash.digest("hex").slice(0, 16)}.json`)
  if (!(await Bun.file(cache).exists())) {
    await mkdir(dirname(cache), { recursive: true })
    const render = Bun.spawnSync([process.execPath, "site/demo/detail-frames.tsx", cache], {
      cwd: root,
      stdout: "inherit",
      stderr: "inherit",
    })
    if (!render.success) throw new Error("Rendering the demo's issue and pull request pages failed")
    for (const file of await readdir(dirname(cache)))
      if (file.startsWith("detail-frames-") && file !== basename(cache)) await rm(resolve(dirname(cache), file))
  }
  await cp(cache, target)
}
await renderDetailFrames(resolve(out, "demo-data/details.json"))
if (!/\.github\.io$/.test(siteUrl.hostname) && siteUrl.hostname !== "localhost")
  await Bun.write(resolve(out, "CNAME"), `${siteUrl.hostname}\n`)
await Bun.write(resolve(out, "robots.txt"), `User-agent: *\nAllow: /\nSitemap: ${absolute("sitemap.xml")}\n`)
await mkdir(resolve(out, "demo-data"), { recursive: true })
for (const [source, target] of [
  ["manifest.json", "manifest.json"],
  ["README.md", "sources.md"],
  ["LICENSE", "LICENSE.txt"],
]) {
  await cp(resolve(import.meta.dir, "demo/fixtures", source!), resolve(out, "demo-data", target!))
}
const home = "index.html"
// The landing page's install section mirrors README.md's "## Install": the
// text above its sh block, and the block itself. Notes after the block are
// README-only. Edit the README, not this file.
const install = await (async () => {
  const markdown = await Bun.file(resolve(root, "README.md")).text()
  const section = /^## Install(?:[ \t].*)?$([\s\S]*?)(?=^## )/m.exec(markdown)?.[1]
  const block = section && /^```sh\n([\s\S]*?)^```/m.exec(section)
  if (!section || !block) throw new Error('README.md needs a "## Install" section with a ```sh block')
  const processor = unified().use(remarkParse).use(remarkRehype)
  const intro = await processor.run(processor.parse(section.slice(0, block.index)))
  visit(intro, "element", (node) => rewriteLinks(node, home, "README.md"))
  const methods: { name: string; lines: string[] }[] = []
  for (const line of block[1]!.trimEnd().split("\n")) {
    if (line.startsWith("#")) methods.push({ name: line.replace(/^#+\s*/, ""), lines: [] })
    else if (line.trim()) {
      if (!methods.length) methods.push({ name: "Install", lines: [] })
      methods.at(-1)!.lines.push(line)
    }
  }
  if (!methods.length || methods.some((m) => !m.lines.length))
    throw new Error("README.md install block needs a command under each # heading")
  // One block per line, so copied text keeps its line breaks. Without
  // JavaScript every method is listed under its heading; the picker script
  // turns the headings into tabs and shows one method at a time.
  const tabs = methods
    .map(
      (m, i) =>
        `<button type="button" role="tab" id="install-tab-${i}" aria-controls="install-option-${i}" aria-selected="${i === 0}" tabindex="${i === 0 ? 0 : -1}">${escape(m.name)}</button>`,
    )
    .join("")
  const options = methods
    .map(
      (m, i) =>
        `<div class="install-option" role="tabpanel" id="install-option-${i}" aria-labelledby="install-tab-${i}" data-name="${escape(m.name)}" data-copy="${escape(m.lines.join("\n"))}"><pre><code><span class="command-line install-heading"><span class="code-comment"># ${escape(m.name)}</span></span>${m.lines
          .map((line, index) => {
            const prompt = index > 0 && m.lines[index - 1]!.trimEnd().endsWith("\\") ? " " : "$"
            return `<span class="command-line"><span class="prompt">${prompt}</span> ${escape(line)}</span>`
          })
          .join("")}</code></pre></div>`,
    )
    .join("")
  return { intro, tabs, options }
})()
await write(
  home,
  layout(
    home,
    "opengh | A terminal interface for GitHub",
    "A terminal interface for GitHub. Review pull requests, leave inline comments, and manage issues and Actions runs.",
    `
<main id="main"><section class="hero wrap"><div class="hero-grid"><div><h1>GitHub in your terminal</h1><p class="hero-description">Issues, pull requests, and reviews in the GitHub layout you already know.</p><div class="hero-actions"><a class="button primary" href="#install">Install <span aria-hidden="true">↓</span></a></div></div></div>
<section class="demo-embed" id="interactive-demo" data-demo aria-label="Interactive opengh demo"><div class="demo-window"><div class="demo-window-bar"><div class="demo-window-dots" role="group" aria-label="Demo window controls"><a href="#install" data-demo-install aria-label="Go to installation" title="Go to installation"></a><a href="#install" data-demo-install aria-label="Go to installation" title="Go to installation"></a><button type="button" data-demo-expand aria-label="Enlarge demo" title="Enlarge demo" aria-pressed="false"></button></div><span class="demo-window-title">opengh anomalyco/opentui</span></div><div class="demo-viewport"><div class="demo-terminal" tabindex="0" role="region" aria-label="Interactive opengh browser demo" aria-describedby="demo-help"></div></div></div><p class="sr-only" data-demo-status role="status" aria-live="polite">Demo loading.</p><p id="demo-help" class="sr-only">Click to explore this browser recreation using captured public OpenTUI data. Right-click for actions, or click the repository name to switch repositories. No live GitHub connection or writes.</p><noscript><p>Enable JavaScript to use the interactive demo.</p></noscript></section>
</section>
<section class="install-band" id="install"><div class="start-section wrap section"><div><h2>Install opengh</h2>${toHtml(install.intro)}</div><div class="command-panel install-picker" data-install-picker><div class="command-title install-header" hidden><div class="install-tabs" role="tablist" aria-label="Install method">${install.tabs}</div></div><div class="install-command">${install.options}<button type="button" class="install-copy" hidden aria-label="Copy install command" title="Copy install command"><svg data-copy-icon="copy" viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg><svg data-copy-icon="copied" viewBox="0 0 24 24" aria-hidden="true" hidden><path d="m5 12 4 4L19 6"/></svg><svg data-copy-icon="error" viewBox="0 0 24 24" aria-hidden="true" hidden><path d="m6 6 12 12M6 18 18 6"/></svg><span class="sr-only" role="status"></span></button></div></div></div></section></main>
<link rel="stylesheet" href="demo-app.css"><script type="module" src="demo.js"></script>`,
  ),
)

const rendered: {
  page: (typeof pages)[number]
  file: string
  tree: Root
  headings: { text: string; id: string }[]
  ids: Set<string>
  title: string
  description?: string
  sections: string[]
}[] = []
const separated = new Set(["p", "li", "td", "th", "tr", "pre", "blockquote", "dt", "dd", "br", "h1", "h2", "h3", "h4", "h5", "h6"])
function rawText(node: Root["children"][number]): string {
  if (node.type === "text") return node.value
  if (node.type !== "element") return ""
  const inner = node.children.map(rawText).join("")
  return separated.has(node.tagName) ? ` ${inner} ` : inner
}
function textOf(node: Root["children"][number]) {
  return rawText(node).replace(/\s+/g, " ").trim()
}
function docsSearch(file: string) {
  return `<div class="docs-search" data-docs-search data-index="${url(file, "docs/search-index.json")}" hidden><div class="docs-search-field"><svg class="docs-search-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m16 16 4 4"/></svg><input type="search" placeholder="Search docs" aria-label="Search documentation" aria-controls="docs-search-results" aria-expanded="false" autocomplete="off" spellcheck="false"><button class="docs-search-clear" type="button" aria-label="Clear search" title="Clear search" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M6 18 18 6"/></svg></button><kbd aria-hidden="true">/</kbd></div><div class="docs-search-results" id="docs-search-results" hidden><p class="docs-search-status" role="status" aria-live="polite"></p><ul></ul></div></div><script type="module" src="${url(file, "docs-search.js")}"></script>`
}
function sidebar(file: string, active?: string) {
  return `<aside class="docs-sidebar">${docsSearch(file)}<details class="docs-menu" open><summary>Browse docs <span aria-hidden="true">⌄</span></summary><nav aria-label="Documentation"><div class="nav-group">${rendered
    .map((r) => `<a href="${docUrl(file, r.page.slug)}"${active === r.page.slug ? ' aria-current="page"' : ""}>${escape(r.title)}</a>`)
    .join("")}</div></nav></details></aside>`
}
for (const p of pages) {
  const file = `docs/${p.slug}/index.html`
  const markdown = await Bun.file(resolve(root, p.source)).text()
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkRehype, { allowDangerousHtml: true }).use(rehypeRaw)
  const content = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
  const tree = await processor.run(processor.parse(content))
  const blocks = tree.children.filter((node) => node.type === "element")
  const h1 = blocks.find((node) => node.tagName === "h1")
  if (!h1) throw new Error(`${p.source} needs a "# Title" heading`)
  const lead = blocks[blocks.indexOf(h1) + 1]
  const sections = blocks.filter((node) => node.tagName === "h2").map((node) => textOf(node))
  const headings: { text: string; id: string }[] = []
  const ids = new Map<string, number>()
  const anchorIds = new Set<string>()
  visit(tree, "element", (node) => {
    rewriteLinks(node, file, p.source)
    if (/^h[1-6]$/.test(node.tagName)) {
      let text = ""
      visit(node, "text", (child) => {
        text += child.value
      })
      const base = text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .replace(/\s/g, "-")
      const count = ids.get(base) ?? 0
      ids.set(base, count + 1)
      const id = count ? `${base}-${count}` : base
      node.properties.id = id
      anchorIds.add(id)
      if (node.tagName === "h2" || node.tagName === "h3") headings.push({ text, id })
    }
  })
  rendered.push({
    page: p,
    file,
    tree,
    headings,
    ids: anchorIds,
    title: textOf(h1),
    description: lead?.tagName === "p" ? textOf(lead) : undefined,
    sections,
  })
}
const searchIndex = rendered.flatMap((r) => {
  const entries: {
    page: string
    section?: string
    url: string
    text: string
  }[] = []
  let current = {
    page: r.title,
    url: `${r.page.slug}/`,
    parts: [] as string[],
  }
  let section: string | undefined
  const flush = () =>
    entries.push({
      page: r.title,
      ...(section ? { section } : {}),
      url: current.url,
      text: current.parts.filter(Boolean).join(" "),
    })
  for (const node of r.tree.children) {
    if (node.type !== "element" || node.tagName === "h1") continue
    if (node.tagName === "h2" || node.tagName === "h3") {
      flush()
      section = textOf(node)
      current = {
        page: r.title,
        url: `${r.page.slug}/#${node.properties.id}`,
        parts: [],
      }
    } else current.parts.push(textOf(node))
  }
  flush()
  return entries
})
await mkdir(resolve(out, "docs"), { recursive: true })
await Bun.write(resolve(out, "docs/search-index.json"), JSON.stringify(searchIndex))
for (const source of sourceFiles) {
  const target = resolve(out, "sources", relative(root, source))
  await mkdir(dirname(target), { recursive: true })
  await cp(source, target)
}
for (const [position, r] of rendered.entries()) {
  const { page: p, file, tree, headings, title } = r
  const pager = [rendered[position - 1], rendered[position + 1]]
    .map((next, i) =>
      next
        ? `<a href="${docUrl(file, next.page.slug)}"><span>${i ? "Next →" : "← Previous"}</span><strong>${escape(next.title)}</strong></a>`
        : "<span></span>",
    )
    .join("")
  await write(
    file,
    layout(
      file,
      `${title} | opengh docs`,
      r.description ?? `opengh documentation: ${title}.`,
      `<div class="docs-layout">${sidebar(file, p.slug)}<main id="main" class="doc-main"><article class="prose">${toHtml(tree)}</article><nav class="doc-pager" aria-label="Documentation pages">${pager}</nav></main><aside class="toc"><span class="eyebrow">On this page</span><nav aria-label="On this page">${headings.map((h) => `<a href="#${h.id}">${escape(h.text)}</a>`).join("") || '<span class="small-note">No subsections.</span>'}</nav></aside></div>`,
      true,
    ),
  )
}
const file = "docs/index.html"
await write(
  file,
  layout(
    file,
    "Documentation | opengh",
    "Guides and reference for opengh.",
    `<div class="docs-layout docs-index"><main id="main" class="doc-main"><h1>Documentation</h1>${docsSearch(file)}<div class="doc-cards" id="doc-cards">${rendered.map((r) => `<a class="doc-card" href="${docUrl(file, r.page.slug)}"><h2>${escape(r.title)} <span aria-hidden="true">→</span></h2><p>${escape(r.sections.slice(0, 4).join(" · "))}</p></a>`).join("")}</div></main></div>`,
    true,
  ),
)
await write(
  "404.html",
  layout(
    "404.html",
    "Page not found | opengh",
    "This page does not exist.",
    `<main id="main" class="wrap not-found"><span class="eyebrow">404</span><h1>Page not found</h1><p>That address does not match anything on this site.</p><p><a class="button primary" href="./">Home <span aria-hidden="true">→</span></a> <a class="button secondary" href="docs/">Documentation <span aria-hidden="true">→</span></a></p></main>`,
    true,
  ),
)
await Bun.write(
  resolve(out, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[
    "index.html",
    "docs/index.html",
    ...pages.map((p) => `docs/${p.slug}/index.html`),
  ]
    .map((f) => `  <url><loc>${absolute(f)}</loc></url>`)
    .join("\n")}\n</urlset>\n`,
)
const usedAssets = new Set<string>()
for (const file of new Bun.Glob("**/*.{html,css,js,json,xml}").scanSync(out))
  for (const [, name] of (await Bun.file(resolve(out, file)).text()).matchAll(/assets\/docs\/([^"'()\s?#]+)/g))
    usedAssets.add(decodeURI(name!))
for (const name of usedAssets) {
  const source = resolve(assetRoot, name)
  if (!source.startsWith(assetRoot + sep)) throw new Error(`Asset outside docs/assets: ${name}`)
  await mkdir(dirname(resolve(out, "assets/docs", name)), { recursive: true })
  await cp(source, resolve(out, "assets/docs", name))
}
console.log(`Built landing page and ${pages.length + 1} documentation pages → site/dist`)
