import { expect, spyOn, test } from "bun:test"
import { fetchMarkdownImage, markdownImageURL } from "../src/ui/markdown-image-source"

const attachment = "https://github.com/user-attachments/assets/123"

test("preview URLs accept GitHub content and convert repository blob links to raw files", () => {
  expect(markdownImageURL("https://github.com/owner/repo/blob/feature%2Fone/docs/shot.png?raw=true#ignored")?.href).toBe(
    "https://raw.githubusercontent.com/owner/repo/feature%2Fone/docs/shot.png",
  )
  expect(markdownImageURL("https://github.com/owner/repo/assets/123/57e04b25-422c-4420-ad7d-54f80e7e8f52")?.hostname).toBe("github.com")
  expect(markdownImageURL(attachment)?.href).toBe(attachment)
  const workflow = "https://github.com/owner/repo/actions/workflows/ci.yml/badge.svg?branch=main"
  expect(markdownImageURL(workflow)?.href).toBe(workflow)
  for (const source of [
    "https://github.com/owner/repo/settings",
    "https://github.com/owner/repo/tree/main/workflows/ci/badge.svg",
    "https://github.com.evil.example/user-attachments/assets/123",
    "https://raw.githubusercontent.com:444/owner/repo/main/shot.png",
    "https://name:secret@raw.githubusercontent.com/owner/repo/main/shot.png",
    "http://raw.githubusercontent.com/owner/repo/main/shot.png",
    "https://127.0.0.1/shot.png",
    "file:///foo.png",
    "data:image/png;base64,AAAA",
  ])
    expect(markdownImageURL(source)).toBeUndefined()
})

test("downloads omit credentials and validate every redirect before following it", async () => {
  const cdn = "https://private-user-images.githubusercontent.com/123/example.png"
  const fetchImage = spyOn(globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> }, "fetch")
    .mockImplementationOnce(async () => Response.redirect(cdn))
    .mockImplementationOnce(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }))
    .mockImplementationOnce(async () => Response.redirect("https://example.com/image.png"))
  try {
    const signal = new AbortController().signal
    expect(await fetchMarkdownImage(new URL(attachment), signal)).toEqual(new Uint8Array([1, 2, 3]))
    await expect(fetchMarkdownImage(new URL(attachment), signal)).rejects.toThrow("Unsupported image redirect")
    expect(fetchImage.mock.calls.map(([url, options]) => [String(url), options?.credentials, options?.redirect])).toEqual([
      [attachment, "omit", "manual"],
      [cdn, "omit", "manual"],
      [attachment, "omit", "manual"],
    ])
  } finally {
    fetchImage.mockRestore()
  }
})

test("oversized streaming images are cut off even if the server omits Content-Length", async () => {
  let canceled = false
  const limit = 8 * 1024 * 1024
  const bytes = new Uint8Array(limit / 4)
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(bytes)
    },
    cancel() {
      canceled = true
    },
  })
  const fetchImage = spyOn(
    globalThis as { fetch: (...args: Parameters<typeof fetch>) => Promise<Response> },
    "fetch",
  ).mockImplementationOnce(async () => new Response(stream))
  try {
    await expect(fetchMarkdownImage(new URL(attachment), new AbortController().signal)).rejects.toThrow("Image exceeds the viewing limit")
    expect(canceled).toBe(true)
  } finally {
    fetchImage.mockRestore()
  }
})
