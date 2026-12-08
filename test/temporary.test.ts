import { expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { removeAbandonedTemporaryDirectories, temporaryDiffDirectory } from "../src/temporary"

test("only day-old directories of an exited opengh are removed", async () => {
  const parent = await mkdtemp(join(tmpdir(), "opengh-temporary-"))
  const exited = Bun.spawnSync(["true"]).pid
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000)
  const make = async (name: string, aged = true) => {
    await mkdir(join(parent, name))
    await writeFile(join(parent, name, "diff.patch"), "patch")
    if (aged) await utimes(join(parent, name), old, old)
  }
  try {
    await make(`opengh-diff-${exited}-abc123`)
    await make(`opengh-diff-${exited}-xyz789`)
    await make(`opengh-diff-${exited}-recent`, false) // Its viewer may still be open.
    await make(`opengh-diff-${process.pid}-abc123`) // Its opengh is still running.
    await make("opengh-diff-abc123") // An older version's: its owner is unknown.
    await make(`opengh-draft-${exited}-abc123`) // May hold the only copy of someone's edits.
    await removeAbandonedTemporaryDirectories(parent)
    expect((await readdir(parent)).sort()).toEqual(
      [`opengh-diff-${exited}-recent`, `opengh-diff-${process.pid}-abc123`, "opengh-diff-abc123", `opengh-draft-${exited}-abc123`].sort(),
    )
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("a temporary directory is private and named after this process", async () => {
  const directory = await temporaryDiffDirectory()
  try {
    expect(dirname(directory)).toBe(tmpdir())
    expect((await stat(directory)).mode & 0o777).toBe(0o700)
    expect(basename(directory)).toMatch(new RegExp(`^opengh-diff-${process.pid}-[A-Za-z0-9]{6}$`))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
