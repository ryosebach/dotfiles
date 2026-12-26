import { execCommand, type PluginHandlerContext } from "@getpaseo/plugin/server";
import { isGitHubHost, repoKey, repoName, type Repository } from "../shared/hosts";

type Paseo = PluginHandlerContext["paseo"];

/** A local clone of a GitHub repository, as a Paseo project. */
export type Clone = { projectId: string; path: string; repository: Repository };

/**
 * The repository of a GitHub remote URL, in its https or ssh form. The ssh user is `git` on
 * github.com, and an enterprise's own name on its host.
 */
export function githubRepoOf(url: string): Repository | null {
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?([a-z0-9.-]+)\/|ssh:\/\/[^@/]+@([a-z0-9.-]+)(?::\d+)?\/|[^@/:]+@([a-z0-9.-]+):)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  if (!match) return null;
  const host = match[1] ?? match[2] ?? match[3];
  return isGitHubHost(host) ? { host, owner: match[4], repo: match[5] } : null;
}

/** Remote URLs of a checkout, origin first. */
async function remotesOf(path: string): Promise<string[]> {
  try {
    const { stdout } = await execCommand("git", ["-C", path, "remote", "-v"], { timeout: 10_000 });
    const entries = stdout
      .split("\n")
      .map((line) => line.split(/\s+/))
      .filter((parts) => parts.length >= 2 && parts[1]);
    return [...entries.filter((parts) => parts[0] === "origin"), ...entries.filter((parts) => parts[0] !== "origin")].map((parts) => parts[1]);
  } catch {
    return [];
  }
}

const CACHE_MS = 60_000;
let cache: { at: number; clones: Map<string, Clone> } | null = null;

/**
 * The Paseo projects that are clones of GitHub repositories, by `repoKey`. Read again once a minute.
 * A clone counts for the host of its first remote alone: Paseo checks a pull request out from the
 * host of `origin`, and a remote on another host is one the repository has moved away from.
 */
async function clonesByRepo(paseo: Paseo): Promise<Map<string, Clone>> {
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const { projects } = await paseo.projects.list();
    const clones = new Map<string, Clone>();
    for (const project of projects) {
      if (project.projectKind !== "git") continue;
      const repositories = (await remotesOf(project.projectRootPath)).map(githubRepoOf).filter((repository) => repository !== null);
      for (const repository of repositories) {
        if (repository.host !== repositories[0].host || clones.has(repoKey(repository))) continue;
        clones.set(repoKey(repository), { projectId: project.projectId, path: project.projectRootPath, repository });
      }
    }
    cache = { at: Date.now(), clones };
  }
  return cache.clones;
}

/** The Paseo project that is a clone of the repository, by its git remotes. */
export async function findClone(paseo: Paseo, repository: Repository): Promise<Clone | null> {
  return (await clonesByRepo(paseo)).get(repoKey(repository)) ?? null;
}

/**
 * The clone of a repository that has moved: no remote leads to it where it was, and one leads to a
 * repository of the same owner and name on another host. Null for a repository that has not moved.
 */
export async function movedClone(paseo: Paseo, repository: Repository): Promise<Clone | null> {
  const clones = await clonesByRepo(paseo);
  if (clones.has(repoKey(repository))) return null;
  return [...clones.values()].find((clone) => repoKey({ ...clone.repository, host: repository.host }) === repoKey(repository)) ?? null;
}

/** The names of the GitHub repositories that are cloned as Paseo projects, in order. */
export async function clonedRepos(paseo: Paseo): Promise<string[]> {
  return [...(await clonesByRepo(paseo)).values()].map((clone) => repoName(clone.repository)).sort((a, b) => a.localeCompare(b));
}

/** Forgets the clones read so far, so the next lookup reads the projects again. */
export function forgetClones(): void {
  cache = null;
}
