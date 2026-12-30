import { githubDataFixture } from "./fixtures/github-data"
import { describe, expect, test } from "bun:test"
import { chmod, lstat, mkdir, readdir, rm, stat, symlink } from "node:fs/promises"
import { join, resolve } from "node:path"
import { homedir, tmpdir } from "node:os"
import {
  forgetRepository,
  loadRecentRepositories,
  rememberRepository,
  resolveRepository,
  resolveStartupRepository,
} from "../src/github/repository"
import { normalizeRepository } from "../src/repository-name"

describe("repository resolution", () => {
  test("normalizes repository names and GitHub URLs", () => {
    expect(normalizeRepository("anomalyco/opentui")).toBe("anomalyco/opentui")
    expect(normalizeRepository("https://github.com/anomalyco/opentui.git")).toBe("anomalyco/opentui")
    expect(normalizeRepository("anomalyco/opentui.git/")).toBe("anomalyco/opentui")
    expect(normalizeRepository("not-a-repository")).toBeUndefined()
    for (const repository of ["../repo", "owner/..", "./repo"]) expect(normalizeRepository(repository)).toBeUndefined()
  })

  test("explicit repository wins without inspecting the directory", async () => {
    expect(await resolveRepository("cli/cli", "/path/that/does/not/exist")).toBe("cli/cli")
  })

  test("no argument opens the repository picker without inspecting the directory", async () => {
    let inspectedDirectory = false
    const resolved = await resolveRepository(undefined, "/repo", async () => {
      inspectedDirectory = true
      return "cli/cli"
    })

    expect(resolved).toBeUndefined()
    expect(inspectedDirectory).toBe(false)
  })

  test("a dot resolves the repository from the current directory", async () => {
    const resolved = await resolveRepository(".", tmpdir(), async (cwd) => {
      expect(cwd).toBe(resolve(tmpdir()))
      return "cli/cli"
    })

    expect(resolved).toBe("cli/cli")
  })

  test("resolves local paths against the launch directory, including home paths", async () => {
    const directory = (await Bun.$`mktemp -d`.text()).trim()
    try {
      await mkdir(join(directory, "owner", "repo"), { recursive: true })
      const cases: [string, string, string][] = [
        [directory, "/unrelated", directory],
        ["../", join(directory, "owner"), directory],
        ["..", join(directory, "owner"), directory],
        ["./owner/repo", directory, join(directory, "owner", "repo")],
        ["~/", directory, homedir()],
      ]
      for (const [argument, cwd, expected] of cases) {
        expect(
          await resolveRepository(argument, cwd, async (path) => {
            expect(path).toBe(resolve(expected))
            return "cli/cli"
          }),
        ).toBe("cli/cli")
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("reports missing paths, files, and directories without a GitHub repository", async () => {
    const directory = (await Bun.$`mktemp -d`.text()).trim()
    try {
      await Bun.write(join(directory, "file"), "not a directory")
      const unexpectedDiscovery = async () => {
        throw new Error("discovery should not run")
      }
      await expect(resolveRepository("./missing", directory, unexpectedDiscovery)).rejects.toThrow("Cannot open local repository path")
      await expect(resolveRepository("./file", directory, unexpectedDiscovery)).rejects.toThrow("is not a directory")
      await expect(resolveRepository(".", directory, async () => undefined)).rejects.toThrow("No GitHub repository found")
      await expect(
        resolveRepository(".", directory, async () => {
          throw new Error("no GitHub remote")
        }),
      ).rejects.toThrow("no GitHub remote")
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  test("stores unique recent repositories in newest-first order", async () => {
    const directory = await Bun.$`mktemp -d`.text()
    const path = join(directory.trim(), "nested", "recent.json")
    await rememberRepository("cli/cli", path)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect((await stat(join(directory.trim(), "nested"))).mode & 0o777).toBe(0o700)
    await chmod(path, 0o644)
    await rememberRepository("anomalyco/opentui", path)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    await rememberRepository("cli/cli", path)
    expect(await loadRecentRepositories(path)).toEqual(["cli/cli", "anomalyco/opentui"])
    await forgetRepository("CLI/CLI", path)
    expect(await loadRecentRepositories(path)).toEqual(["anomalyco/opentui"])

    const repositories = Array.from({ length: 110 }, (_, index) => `owner/repo-${index}`)
    await Bun.write(path, JSON.stringify([repositories[0], "OWNER/REPO-0", ...repositories.slice(1)]))
    expect(await loadRecentRepositories(path)).toEqual(repositories.slice(0, 100))
    await rememberRepository("owner/new-repo", path)
    expect(await loadRecentRepositories(path)).toEqual(["owner/new-repo", ...repositories.slice(0, 99)])
    await Bun.write(path, JSON.stringify(["owner/" + "x".repeat(64 * 1024)]))
    expect(await loadRecentRepositories(path)).toEqual([])
  })

  test("rejects symlink and nonregular recent-history destinations without overwriting targets", async () => {
    const directory = (await Bun.$`mktemp -d`.text()).trim()
    const path = join(directory, "recent.json")
    const target = join(directory, "keep.json")
    try {
      await Bun.write(target, '["owner/keep"]')
      await symlink("keep.json", path)
      expect(await loadRecentRepositories(path)).toEqual([])
      await expect(rememberRepository("owner/new", path)).rejects.toBeInstanceOf(Error)
      await expect(forgetRepository("owner/keep", path)).rejects.toBeInstanceOf(Error)
      expect(await Bun.file(target).text()).toBe('["owner/keep"]')
      expect((await lstat(path)).isSymbolicLink()).toBe(true)
      expect((await readdir(directory)).sort()).toEqual(["keep.json", "recent.json"])
      await rm(path)
      await mkdir(path)
      await expect(rememberRepository("owner/new", path)).rejects.toBeInstanceOf(Error)
      expect(await readdir(path)).toEqual([])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})

test("local startup reuses canonical metadata only for a plain HTTPS origin; ambiguous configs stay with gh", async () => {
  const directory = (await Bun.$`mktemp -d`.text()).trim()
  try {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }
    const oldGlobal = process.env.GIT_CONFIG_GLOBAL,
      oldSystem = process.env.GIT_CONFIG_NOSYSTEM
    process.env.GIT_CONFIG_GLOBAL = env.GIT_CONFIG_GLOBAL
    process.env.GIT_CONFIG_NOSYSTEM = env.GIT_CONFIG_NOSYSTEM
    try {
      const git = (...args: string[]) => Bun.$`git -C ${directory} ${args}`.env(env).quiet()
      await git("init")
      await git("remote", "add", "origin", "https://github.com/owner/before-rename.git")
      const verified = { ...githubDataFixture.repo, nameWithOwner: "owner/after-rename" }
      const calls: string[] = []
      const open = () =>
        resolveStartupRepository(
          ".",
          directory,
          async (origin) => {
            calls.push(origin)
            return verified
          },
          async () => {
            calls.push("gh")
            return "gh/selected"
          },
        )
      const local = await open()
      expect(calls).toEqual([])
      if (!local || typeof local === "string") throw new Error("Expected local origin")
      expect(local.repository).toBe("owner/before-rename")
      expect(await local.verify()).toBe(verified)
      expect(calls.splice(0)).toEqual(["owner/before-rename"])
      for (const [key, value] of [
        ["remote.origin.gh-resolved", "other/base"],
        ["remote.upstream.url", "https://github.com/other/base"],
        ["remote.origin.pushurl", "https://github.com/other/base"],
        ["url.https://example.org/.insteadOf", "https://github.com/"],
      ] as const) {
        await git("config", key, value)
        expect(await open()).toBe("gh/selected")
        expect(calls.splice(0)).toEqual(["gh"])
        await git("config", "--unset-all", key)
      }
      await git("remote", "set-url", "origin", "https://github.example.com/owner/repo")
      expect(await open()).toBe("gh/selected")
      expect(calls).toEqual(["gh"])
    } finally {
      if (oldGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL
      else process.env.GIT_CONFIG_GLOBAL = oldGlobal
      if (oldSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM
      else process.env.GIT_CONFIG_NOSYSTEM = oldSystem
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
