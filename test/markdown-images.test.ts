import { expect, test } from "bun:test"
import { fitImageFilename, imageFilename, imageWidthHint, imageWidthMarker, previewRasterSize } from "../src/ui/markdown-images"

test("image filenames exclude queries and fragments and decode URL paths safely", () => {
  expect(imageFilename("https://example.com/images/screen%20shot.png?token=secret#preview")).toBe("screen shot.png")
  expect(imageFilename("../images/%E7%95%8C.png")).toBe("界.png")
  expect(imageFilename("https://example.com/")).toBe("")
  expect(imageFilename("https://example.com/?filename=not-a-path.png")).toBe("")
  expect(imageFilename("https://example.com/line%0Abreak.png")).toBe("line break.png")
  expect(imageFilename("https://example.com/invalid%zz.png")).toBe("invalid%zz.png")
})

test("filename middle truncation fits terminal columns without splitting graphemes or extensions", () => {
  expect(fitImageFilename("short.png", 9)).toBe("short.png")
  expect(fitImageFilename("long-name.png", 0)).toBe("")
  expect(fitImageFilename("long-name.png", 1)).toBe("…")
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
  for (const name of [
    "screenshot-of-the-full-review.png",
    "界".repeat(20) + ".png",
    "e\u0301".repeat(20) + ".png",
    "👩‍💻".repeat(20) + ".png",
  ]) {
    const allowed = new Set([...segmenter.segment(name + "…")].map(({ segment }) => segment))
    for (let width = 0; width <= 40; width++) {
      const result = fitImageFilename(name, width)
      expect(Bun.stringWidth(result)).toBeLessThanOrEqual(width)
      for (const { segment } of segmenter.segment(result)) expect(allowed.has(segment)).toBe(true)
      if (width >= 5) expect(result.endsWith(".png")).toBe(true)
      if (width >= Bun.stringWidth(name)) expect(result).toBe(name)
      else if (width) expect(result).toContain("…")
    }
  }
})

test("pixel previews retain pane detail without upsampling or exceeding the upload budget", () => {
  const source = { width: 2564, height: 1447 }
  const fit = (width: number, height: number) => previewRasterSize(source.width, source.height, { width, height })
  const compact = fit(320, 180)
  expect(compact).toEqual(previewRasterSize(source.width, source.height)) // ordinary cell fallback
  const large = fit(1120, 632)
  expect(large.width).toBeGreaterThanOrEqual(1120)
  expect(large.height).toBeGreaterThanOrEqual(632)
  expect(large.width / large.height).toBeCloseTo(source.width / source.height, 2)
  const capped = fit(8000, 4000)
  expect(capped.width * capped.height).toBeLessThanOrEqual(1_440_000)
  expect(previewRasterSize(159, 87, { width: 1200, height: 750 })).toEqual({ width: 159, height: 87 })
})

test("HTML width hints preserve pixel and percentage units and ignore invalid values", () => {
  expect(imageWidthHint(imageWidthMarker("360") + "opengh")).toEqual({ value: 360, unit: "px" })
  expect(imageWidthHint(imageWidthMarker("128px"))).toEqual({ value: 128, unit: "px" })
  expect(imageWidthHint(imageWidthMarker("50%"))).toEqual({ value: 50, unit: "%" })
  for (const width of ["", "auto", "0", "-2", "1e300", "12garbage"]) expect(imageWidthMarker(width)).toBe("")
})
