import type { CliRenderer } from "@opentui/core"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ComposeDraft } from "../compose-drafts"
import { terminalHandoff } from "../external-actions"

export async function editMarkdownExternally(renderer: CliRenderer, text: string): Promise<string> {
  return terminalHandoff(renderer, async (launch) => {
    const directory = await mkdtemp(join(tmpdir(), "opengh-draft-"))
    const path = join(directory, "draft.md")
    try {
      await writeFile(path, text, { mode: 0o600 })
      const editor = process.env.VISUAL?.trim() || process.env.EDITOR?.trim() || "vi"
      // Preserve the existing draft-editor command behavior; data remains positional.
      try {
        await launch(["/bin/sh", "-c", `${editor} "$1"`, "opengh-editor", path], process.cwd())
      } catch (error) {
        throw new Error(`${error instanceof Error ? error.message : String(error)}. Draft kept unchanged.`)
      }
      return await readFile(path, "utf8")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
}

const titleLabel = "<!-- opengh: title -->"
const descriptionLabel = "<!-- opengh: description -->"
const labelLines = (label: string) => new RegExp(`^${label}[ \\t]*(?:\\r?\\n|$)`, "gm")

export function draftEditorText(draft: ComposeDraft) {
  return `${titleLabel}\n${draft.title}\n\n${descriptionLabel}\n${draft.body}`
}

export function parseDraftEditorText(text: string): ComposeDraft {
  const titleMatch = labelLines(titleLabel).exec(text)
  const descriptionPattern = labelLines(descriptionLabel)
  descriptionPattern.lastIndex = titleMatch ? titleMatch.index + titleMatch[0].length : 0
  const descriptionMatch = titleMatch && descriptionPattern.exec(text)
  if (titleMatch && descriptionMatch) {
    const lines = text.slice(titleMatch.index + titleMatch[0].length, descriptionMatch.index).split(/\r?\n/)
    const first = lines.findIndex((line) => line.trim())
    const rest =
      first < 0
        ? ""
        : lines
            .slice(first + 1)
            .join("\n")
            .trim()
    const body = text.slice(descriptionMatch.index + descriptionMatch[0].length)
    return { title: first < 0 ? "" : lines[first]!, body: rest ? `${rest}\n\n${body}` : body }
  }
  const plain = text.replace(labelLines(titleLabel), "").replace(labelLines(descriptionLabel), "")
  const newline = /\r?\n/.exec(plain)
  if (!newline) return { title: plain, body: "" }
  return { title: plain.slice(0, newline.index), body: plain.slice(newline.index + newline[0].length).replace(/^\r?\n/, "") }
}

export async function editComposeDraftExternally(renderer: CliRenderer, draft: ComposeDraft): Promise<ComposeDraft> {
  return parseDraftEditorText(await editMarkdownExternally(renderer, draftEditorText(draft)))
}
