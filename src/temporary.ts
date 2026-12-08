import { lstat, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000
const owned = /^opengh-diff-(\d+)-[A-Za-z0-9]{6}$/

function running(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // Anything but "no such process" may be a live process of another user.
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

// A crash or kill skips normal cleanup. Remove only this user's directories whose opengh has
// exited and that are a day old, so a viewer that outlived it still has its file.
export async function removeAbandonedTemporaryDirectories(parent = tmpdir()) {
  const names = await readdir(parent).catch(() => [])
  for (const name of names) {
    const pid = Number(owned.exec(name)?.[1])
    if (!pid || running(pid)) continue
    const path = join(parent, name)
    try {
      const entry = await lstat(path)
      if (!entry.isDirectory() || entry.uid !== process.getuid?.() || entry.mtimeMs > Date.now() - ABANDONED_AFTER_MS) continue
      await rm(path, { recursive: true, force: true })
    } catch {
      // Housekeeping must not block the work that needs a directory.
    }
  }
}

let swept: Promise<void> | undefined
// The caller removes the directory when done; its name records this process for the sweep above.
export async function temporaryDiffDirectory() {
  await (swept ??= removeAbandonedTemporaryDirectories())
  return mkdtemp(join(tmpdir(), `opengh-diff-${process.pid}-`))
}
