import { repositorySelector, type RepositoryTarget } from "./repository-target"
import { githubTransport, type GitHubTransport } from "./transport"

const fields = "id viewerHasStarred"
type StarNode = { id?: unknown; viewerHasStarred?: unknown }

export function createGitHubStars(transport: GitHubTransport) {
  const request = async <T>(query: string, variables: Record<string, string>) => {
    if (!transport.graphql) throw new Error("GitHub star actions are unavailable.")
    const response = await transport.graphql<{ data?: T; errors?: { message?: unknown }[] }>(query, variables)
    if (response?.errors !== undefined && !Array.isArray(response.errors)) throw new Error("Invalid GitHub star response.")
    if (response?.errors?.length) {
      const message = response.errors[0]?.message
      throw new Error(typeof message === "string" && message ? message : "GitHub star request failed.")
    }
    return response?.data
  }
  const parse = (repository: RepositoryTarget, node: StarNode | null | undefined) => {
    if (node?.id !== repository.nodeId || typeof node.viewerHasStarred !== "boolean")
      throw new Error("GitHub did not confirm the repository's star status.")
    return node.viewerHasStarred
  }
  return {
    async loadStar(repository: RepositoryTarget) {
      const selector = repositorySelector(repository)
      const data = await request<{ repository?: StarNode }>(
        `query RepositoryStar(${selector.declarations}) { ${selector.select("viewerHasStarred")} }`,
        selector.variables,
      )
      return parse(repository, data?.repository)
    },
    async setStar(repository: RepositoryTarget, starred: boolean) {
      const selector = repositorySelector(repository)
      const mutation = starred ? "addStar" : "removeStar"
      const data = await request<Partial<Record<typeof mutation, { starrable?: StarNode }>>>(
        `mutation SetRepositoryStar($repositoryId: ID!) {
          ${mutation}(input: { starrableId: $repositoryId }) { starrable { ${fields} } }
        }`,
        selector.variables,
      )
      if (parse(repository, data?.[mutation]?.starrable) !== starred) throw new Error("GitHub did not confirm the star update.")
    },
  }
}

export const githubStars = createGitHubStars(githubTransport)
