import { expect, test } from "bun:test"
import { imageHeader } from "../src/ui/image-header"
import { ImageCache } from "../src/ui/image-cache"

// Only header segments are needed to exercise preflight; native decode still
// rejects truncated payloads. Embedded APP data is not a JPEG frame header.
const bytes = (hex: string) => Buffer.from(hex.replaceAll(" ", ""), "hex")
test("header-only allocation bounds cover PNG, JPEG, GIF and all still WebP headers", () => {
  const png = bytes("89504e470d0a1a0a 0000000d 49484452 00000003 00000002")
  const jpg = bytes("ffd8 ffe1 0008 ffc000080800 ffc2 000b 08 0002 0003 01 011100")
  const gif = bytes("474946383961 03000200 000000 21f9 0400000000 00 2c 00000000 03000200 00")
  const lossless = bytes("52494646 12000000 57454250 5650384c 05000000 2f02400000 00")
  const lossy = bytes("52494646 16000000 57454250 56503820 0a000000 0000009d012a 03000200")
  const extended = Buffer.concat([bytes("52494646 24000000 57454250 56503858 0a000000 10000000 020000 010000"), lossless.subarray(12)])
  for (const data of [png, jpg, gif, lossless, lossy, extended]) expect(imageHeader(data)).toEqual({ width: 3, height: 2 })
  png.writeUInt32BE(9000, 16)
  png.writeUInt32BE(9000, 20)
  gif[gif.length - 5] = 0xff
  lossless.writeUInt32LE(0xfffffff, 21)
  lossy.writeUInt16LE(16000, 26)
  lossy.writeUInt16LE(16000, 28)
  extended[24] = 8 // VP8X must match the inner frame
  for (const data of [png, gif, lossy, lossless, extended, bytes("ffd8 ffe0 0001"), bytes("00")]) expect(() => imageHeader(data)).toThrow()
  expect(() => imageHeader(bytes("ffd8 ffc0 000b 08 2000 2000 01 011100"))).toThrow()
})

test("renderer budget protects visible previews and replacement leases; sources have an independent LRU", () => {
  const cache = new ImageCache(16, 8)
  const evicted: number[] = []
  const keys = [{}, {}, {}, {}]
  const reserve = (id: number, visible = false) =>
    cache.reserve(keys[id]!, { bytes: 6, visible: () => visible, evict: () => evicted.push(id) })
  expect(reserve(0)).toBe(true)
  expect(reserve(1)).toBe(true)
  cache.touch(keys[0]!)
  expect(reserve(2, true)).toBe(true)
  expect(evicted).toEqual([1])
  expect(reserve(3, true)).toBe(true)
  expect(evicted).toEqual([1, 0])
  expect(cache.canFit(6)).toBe(false)
  cache.release(keys[2]!)
  expect(cache.canFit(6)).toBe(true)
  const source = new Uint8Array(4)
  cache.remember("a", source)
  cache.remember("b", source)
  cache.source("a")
  cache.remember("c", source)
  expect(cache.source("b")).toBeUndefined()
  expect(cache.source("a")).toBe(source)
})
