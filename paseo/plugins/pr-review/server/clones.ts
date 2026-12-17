import { execCommand, type PluginHandlerContext } from "@getpaseo/plugin/server";

type Paseo = PluginHandlerContext["paseo"];

/** A local clone of a GitHub repository, as a Paseo project. */
export type Clone = { projectId: string; path: string };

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

/** The Paseo project that is a clone of owner/repo, by its git remotes. Read again once a minute. */
export async function findClone(paseo: Paseo, owner: string, repo: string): Promise<Clone | null> {
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const { projects } = await paseo.projects.list();
    const clones = new Map<string, Clone>();
    for (const project of projects) {
      if (project.projectKind !== "git") continue;
      for (const url of await remotesOf(project.projectRootPath)) {
        const found = githubRepoOf(url);
        const key = found ? `${found.owner}/${found.repo}`.toLowerCase() : null;
        if (key && !clones.has(key)) clones.set(key, { projectId: project.projectId, path: project.projectRootPath });
      }
    }
    cache = { at: Date.now(), clones };
  }
  return cache.clones.get(`${owner}/${repo}`.toLowerCase()) ?? null;
}

/** Forgets the clones read so far, so the next lookup reads the projects again. */
export function forgetClones(): void {
  cache = null;
}
