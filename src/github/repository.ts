import { normalizeRepository } from "../repository-name"
import { spawnGitHub } from "./process"
import { GitHubApiError } from "./errors"
import { configDirectory } from "../paths"
import { atomicPrivateWrite, ensureTrustedDirectory, readPrivateJson, regularOwnedFile } from "../filesystem"
import { dirname, join, resolve } from "node:path"
import { homedir } from "node:os"
import { stat } from "node:fs/promises"
import { isRepositoryPath } from "../repository-path"
import { withFileLock } from "../file-lock"

const MAX_RECENT = 100

export async function repositoryFromDirectory(cwd: string): Promise<string | undefined> {
  const child = spawnGitHub(["repo", "view", "--json", "nameWithOwner,url"], cwd)
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    child.kill()
  }, 20_000)
  try {
    const [output, error, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (timedOut) throw new GitHubApiError("repository discovery", "Repository discovery timed out")
    if (exitCode !== 0)
      throw new GitHubApiError(
        "repository discovery",
        error.trim() || `gh repo view failed (${exitCode})`,
        exitCode === 4 ? 401 : undefined,
      )
    const repository = JSON.parse(output) as { nameWithOwner: string; url: string }
    // gh repo view can select a host from a Git remote even with GH_HOST set.
    if (!/^https:\/\/github\.com\//i.test(repository.url))
      throw new Error("Only GitHub.com repositories are supported; GitHub Enterprise remotes cannot be opened.")
    return normalizeRepository(repository.nameWithOwner)
  } finally {
    clearTimeout(timeout)
  }
}

export async function resolveRepository(argument: string | undefined, cwd: string, fromDirectory = repositoryFromDirectory) {
  if (!argument) return undefined
  if (isRepositoryPath(argument)) {
    const directory = resolve(cwd, argument.startsWith("~/") ? join(homedir(), argument.slice(2)) : argument)
    let info
    try {
      info = await stat(directory)
    } catch (error) {
      throw new Error(`Cannot open local repository path “${directory}”: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (!info.isDirectory()) throw new Error(`Local repository path “${directory}” is not a directory.`)
    const repository = await fromDirectory(directory)
    if (!repository) throw new Error(`No GitHub repository found in “${directory}”.`)
    return repository
  }
  return normalizeRepository(argument)
}

export function recentRepositoriesPath() {
  return join(configDirectory(), "recent.json")
}

export async function loadRecentRepositories(path = recentRepositoriesPath()): Promise<string[]> {
  try {
    const value = await readPrivateJson(path, { maxBytes: 64 * 1024 })
    if (!Array.isArray(value)) return []
    const seen = new Set<string>()
    return value
      .flatMap((item) => (typeof item === "string" ? [normalizeRepository(item)] : []))
      .filter((repository): repository is string => {
        if (!repository || seen.has(repository.toLowerCase())) return false
        seen.add(repository.toLowerCase())
        return true
      })
      .slice(0, MAX_RECENT)
  } catch {
    return []
  }
}

async function updateRecentRepositories(repository: string, path: string, remember: boolean) {
  const normalized = normalizeRepository(repository)
  if (!normalized) return
  const key = normalized.toLowerCase()
  await ensureTrustedDirectory(dirname(path))
  await withFileLock(path, async () => {
    if (!(await regularOwnedFile(path)) && !remember) return
    const recent = await loadRecentRepositories(path)
    const rest = recent.filter((item) => item.toLowerCase() !== key)
    if (!remember && rest.length === recent.length) return
    const next = remember ? [normalized, ...rest].slice(0, MAX_RECENT) : rest
    await atomicPrivateWrite(path, JSON.stringify(next, null, 2) + "\n")
  })
}

export function rememberRepository(repository: string, path = recentRepositoriesPath()) {
  return updateRecentRepositories(repository, path, true)
}

export function forgetRepository(repository: string, path = recentRepositoriesPath()) {
  return updateRecentRepositories(repository, path, false)
}
