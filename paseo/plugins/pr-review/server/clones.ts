import { execCommand, type PluginHandlerContext } from "@getpaseo/plugin/server";

type Paseo = PluginHandlerContext["paseo"];

/** A local clone of a GitHub repository, as a Paseo project. `name` is the repository's, as owner/name. */
export type Clone = { projectId: string; path: string; name: string };

/** owner and repo of a GitHub remote URL, in its https or ssh form. */
export function githubRepoOf(url: string): { owner: string; repo: string } | null {
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com(?::\d+)?\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  return match ? { owner: match[1], repo: match[2] } : null;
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

/** The Paseo projects that are clones of GitHub repositories, by `owner/repo` in lower case. Read again once a minute. */
async function clonesByRepo(paseo: Paseo): Promise<Map<string, Clone>> {
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const { projects } = await paseo.projects.list();
    const clones = new Map<string, Clone>();
    for (const project of projects) {
      if (project.projectKind !== "git") continue;
      for (const url of await remotesOf(project.projectRootPath)) {
        const found = githubRepoOf(url);
        const name = found ? `${found.owner}/${found.repo}` : null;
        if (name && !clones.has(name.toLowerCase())) clones.set(name.toLowerCase(), { projectId: project.projectId, path: project.projectRootPath, name });
      }
    }
    cache = { at: Date.now(), clones };
  }
  return cache.clones;
}

/** The Paseo project that is a clone of owner/repo, by its git remotes. */
export async function findClone(paseo: Paseo, owner: string, repo: string): Promise<Clone | null> {
  return (await clonesByRepo(paseo)).get(`${owner}/${repo}`.toLowerCase()) ?? null;
}

/** The GitHub repositories that are cloned as Paseo projects, as owner/name, in order. */
export async function clonedRepos(paseo: Paseo): Promise<string[]> {
  return [...(await clonesByRepo(paseo)).values()].map((clone) => clone.name).sort((a, b) => a.localeCompare(b));
}

/** Forgets the clones read so far, so the next lookup reads the projects again. */
export function forgetClones(): void {
  cache = null;
}
