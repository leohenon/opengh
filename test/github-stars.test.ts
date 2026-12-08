import { expect, test } from "bun:test"
import { createGitHubStars } from "../src/github/stars"
import { githubDataFixture } from "./fixtures/github-data"

const repo = githubDataFixture.repo

test("reads and confirms star and unstar for the same repository node", async () => {
  const calls: string[] = []
  const stars = createGitHubStars({
    json: async () => {
      throw new Error("Unexpected REST request")
    },
    text: async () => {
      throw new Error("Unexpected REST request")
    },
    graphql: async <T>(query: string, variables: Record<string, string>) => {
      expect(variables).toEqual({ repositoryId: repo.nodeId })
      const operation = query.includes("addStar(") ? "addStar" : query.includes("removeStar(") ? "removeStar" : "read"
      calls.push(operation)
      const node = { id: repo.nodeId, viewerHasStarred: operation === "addStar" }
      return { data: operation === "read" ? { repository: node } : { [operation]: { starrable: node } } } as T
    },
  })
  await expect(stars.loadStar(repo)).resolves.toBe(false)
  await stars.setStar(repo, true)
  await stars.setStar(repo, false)
  expect(calls).toEqual(["read", "addStar", "removeStar"])
})

test("does not accept a different node, malformed star state, or partial mutation success", async () => {
  let node: object = { id: "R_other", viewerHasStarred: false }
  const stars = createGitHubStars({
    json: async () => {
      throw new Error("Unexpected REST request")
    },
    text: async () => {
      throw new Error("Unexpected REST request")
    },
    graphql: async <T>(query: string) =>
      (query.startsWith("query")
        ? { data: { repository: node } }
        : { data: { addStar: { starrable: node } }, errors: [{ message: "Cannot star repository" }] }) as T,
  })
  await expect(stars.loadStar(repo)).rejects.toThrow("did not confirm")
  node = { id: repo.nodeId, viewerHasStarred: "false" }
  await expect(stars.loadStar(repo)).rejects.toThrow("did not confirm")
  node = { id: repo.nodeId, viewerHasStarred: true }
  await expect(stars.setStar(repo, true)).rejects.toThrow("Cannot star repository")
})
