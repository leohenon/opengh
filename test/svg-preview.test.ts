import { expect, test } from "bun:test"
import { NativeImage } from "@opentui/core"
import { rasterizeSvg } from "../src/ui/svg-preview"

const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10">${body}</svg>`
const logo = (source: string) => `<image x="0" y="0" width="10" height="10" href="${source}"/>`
const inlineSvg = (source: string) => `data:image/svg+xml;base64,${Buffer.from(source).toString("base64")}`
const render = (source: string) => rasterizeSvg(Buffer.from(source), "dark", new AbortController().signal)

test("renders a badge with a self-contained inline SVG logo", async () => {
  const result = await render(
    svg(`<rect width="20" height="10" fill="blue"/>${logo(inlineSvg(svg('<rect width="20" height="10" fill="red"/>')))}`),
  )
  const image = NativeImage.decode(result.png)
  try {
    const pixel = (x: number, y: number) => [...image.raw().data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4)]
    expect(pixel(10, 10)).toEqual([255, 0, 0, 255])
    expect(pixel(30, 10)).toEqual([0, 0, 255, 255])
  } finally {
    image.dispose()
  }
})

test.each([
  ["remote images", logo("https://example.com/logo.svg")],
  ["local images", logo("file:///tmp/logo.svg")],
  ["more than one level of embedding", logo(inlineSvg(svg(logo(inlineSvg(svg(""))))))],
  ["embedded script", logo(inlineSvg(svg("<script/>")))],
])("rejects %s in badges", async (_name, body) => {
  await expect(render(svg(body))).rejects.toThrow("SVG could not be rendered")
})
