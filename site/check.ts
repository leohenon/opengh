import { readdir, stat } from "node:fs/promises"
import { resolve } from "node:path"
import { parse, type DefaultTreeAdapterMap } from "parse5"
import { hiddenDocs } from "./content"

const root = resolve(import.meta.dir, "dist")
async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  return (await Promise.all(entries.map((e) => (e.isDirectory() ? walk(resolve(dir, e.name)) : [resolve(dir, e.name)])))).flat()
}
const files = (await walk(root)).filter((f) => f.endsWith(".html"))
const pages = new Map<string, { ids: Set<string>; links: string[]; meta: Map<string, string> }>()
for (const file of files) {
  const ids = new Set<string>()
  const links: string[] = []
  const meta = new Map<string, string>()
  function visit(node: DefaultTreeAdapterMap["node"]) {
    // 404.html may be served from any path, so it sets the site root as base.
    if (node.nodeName === "base") return
    if ("attrs" in node) {
      for (const { name, value } of node.attrs) {
        if (name === "id") {
          if (ids.has(value)) throw new Error(`Duplicate id ${value} in ${file}`)
          ids.add(value)
        }
        if (["href", "src", "poster"].includes(name)) links.push(value)
      }
      if (node.nodeName === "meta") {
        const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]))
        const key = attrs.get("property") ?? attrs.get("name")
        if (key) meta.set(key, attrs.get("content") ?? "")
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(visit)
  }
  visit(parse(await Bun.file(file).text()))
  pages.set(file, { ids, links, meta })
}
const failures: string[] = []
let checked = 0
for (const [file, { links }] of pages) {
  for (const link of links) {
    if (/^(?:[a-z]+:|\/\/)/i.test(link)) continue
    if (link.startsWith("/")) {
      failures.push(`${file}: root-absolute URL breaks project subpaths: ${link}`)
      continue
    }
    const target = new URL(link, `https://example.test/project/${file.slice(root.length + 1)}`)
    const local = resolve(root, decodeURIComponent(target.pathname.slice("/project/".length)))
    let actual = local
    try {
      if ((await stat(local)).isDirectory()) actual = resolve(local, "index.html")
      if (!(await Bun.file(actual).exists())) throw new Error("Missing file")
      if (target.hash && pages.has(actual) && !pages.get(actual)!.ids.has(decodeURIComponent(target.hash.slice(1)))) {
        throw new Error(`Missing anchor ${target.hash}`)
      }
      checked++
    } catch (error) {
      failures.push(`${file.slice(root.length + 1)} → ${link}: ${error}`)
    }
  }
}
const siteUrl = pages.get(resolve(root, "index.html"))?.meta.get("og:url") ?? ""
const cardUrl = URL.canParse(siteUrl) ? new URL("social-card.png", siteUrl).href : "social-card.png"
const cards = new Set([...pages.values()].map(({ meta }) => meta.get("og:image")))
if (cards.size !== 1 || !cards.has(cardUrl)) failures.push(`Every page's og:image must be ${cardUrl}: ${[...cards].join(", ")}`)
const card = Bun.file(resolve(root, "social-card.png"))
const cardBytes = new DataView(await card.arrayBuffer())
const [cardWidth, cardHeight] = [cardBytes.getUint32(16), cardBytes.getUint32(20)]
if (cardBytes.getUint32(0) !== 0x89504e47) failures.push("social-card.png is not a PNG")
if (card.size > 300_000) failures.push(`social-card.png is ${card.size} bytes; keep it under 300 KB`)
if (Math.abs(cardWidth / cardHeight - 1.91) > 0.02)
  failures.push(`social-card.png is ${cardWidth}×${cardHeight}; use 1.91:1, like 1200×630`)
for (const [file, { meta }] of pages) {
  const name = file.slice(root.length + 1)
  if (meta.get("og:image:width") !== String(cardWidth) || meta.get("og:image:height") !== String(cardHeight))
    failures.push(`${name}: og:image size tags do not match social-card.png (${cardWidth}×${cardHeight})`)
  if (!meta.get("og:image:alt") || !meta.get("twitter:image:alt")) failures.push(`${name}: link-preview image needs alt text`)
  if (meta.get("twitter:card") !== "summary_large_image") failures.push(`${name}: twitter:card should be summary_large_image`)
}
const docs = (await readdir(resolve(import.meta.dir, "../docs"))).filter((f) => f.endsWith(".md") && !hiddenDocs.includes(f.slice(0, -3)))
for (const doc of docs) {
  if (!pages.has(resolve(root, "docs", doc.slice(0, -3), "index.html"))) failures.push(`Missing documentation: ${doc}`)
}
if (failures.length) {
  console.error(failures.join("\n"))
  process.exit(1)
}
console.log(
  `Verified ${pages.size} pages, ${checked} local links/assets/anchors, and all ${docs.length} source documentation files. Project-subpath URLs are relative; link previews use the ${cardWidth}×${cardHeight} card.`,
)
