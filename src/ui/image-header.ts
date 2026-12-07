// Read allocation dimensions from the encoded bytes, not the URL or MIME type.
// The native codec still validates the complete stream. Unlike imageInfo(),
// this preflight never materializes pixels (including alpha or EXIF rotation).
const MAX_PIXELS = 8 * 1024 * 1024
function dimensions(width: number, height: number) {
  if (!width || !height || width > 16384 || height > 16384 || width * height > MAX_PIXELS)
    throw Error("Image dimensions exceed viewing limit")
  return { width, height }
}
export function imageHeader(bytes: Uint8Array) {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number, n: number) => b.toString("latin1", at, at + n)
  if (tag(0, 8) === "\x89PNG\r\n\x1a\n" && b.readUInt32BE(8) === 13 && tag(12, 4) === "IHDR")
    return dimensions(b.readUInt32BE(16), b.readUInt32BE(20))
  if (["GIF87a", "GIF89a"].includes(tag(0, 6))) {
    const canvas = dimensions(b.readUInt16LE(6), b.readUInt16LE(8))
    // Some readers expand an underspecified logical screen to its first frame.
    let i = 13 + (b[10]! & 128 ? 3 * (2 << (b[10]! & 7)) : 0)
    while (i < b.length && b[i] === 0x21) {
      i += 2
      while (i < b.length && b[i]) i += b[i]! + 1
      i++
    }
    if (
      b[i] === 0x2c &&
      b.readUInt16LE(i + 1) + b.readUInt16LE(i + 5) <= canvas.width &&
      b.readUInt16LE(i + 3) + b.readUInt16LE(i + 7) <= canvas.height
    )
      return canvas
  }
  if (tag(0, 2) === "\xff\xd8") {
    // Segment lengths include their own two bytes. Never search APP/EXIF
    // payloads (which can contain an unrelated thumbnail) for a frame marker.
    for (let i = 2; i < b.length && b[i] === 0xff;) {
      while (b[i] === 0xff) i++
      const marker = b[i++]
      if (marker === 0xda || marker === 0xd9) break
      const n = b.readUInt16BE(i)
      if (n < 2 || i + n > b.length) break
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        if (n < 8) break
        return dimensions(b.readUInt16BE(i + 5), b.readUInt16BE(i + 3))
      }
      i += n
    }
  }
  if (tag(0, 4) === "RIFF" && tag(8, 4) === "WEBP" && b.readUInt32LE(4) === b.length - 8) {
    let canvas: ReturnType<typeof dimensions> | undefined
    for (let i = 12; i + 8 <= b.length;) {
      const kind = tag(i, 4),
        n = b.readUInt32LE(i + 4),
        start = i + 8
      if (start + n > b.length) break
      let size: ReturnType<typeof dimensions> | undefined
      if (kind === "VP8X" && n === 10) canvas = dimensions(1 + b.readUIntLE(start + 4, 3), 1 + b.readUIntLE(start + 7, 3))
      if (kind === "VP8 " && n >= 10 && tag(start + 3, 3) === "\x9d\x01\x2a")
        size = dimensions(b.readUInt16LE(start + 6) & 0x3fff, b.readUInt16LE(start + 8) & 0x3fff)
      if (kind === "VP8L" && n >= 5 && b[start] === 0x2f) {
        const bits = b.readUInt32LE(start + 1)
        size = dimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff))
      }
      if (size) {
        if (canvas && (canvas.width !== size.width || canvas.height !== size.height)) break
        return size
      }
      i = start + n + (n % 2)
    }
  }
  throw Error("Unsupported or malformed image header")
}
