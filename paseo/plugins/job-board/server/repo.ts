import { execCommand, type PluginHandlerContext } from "@getpaseo/plugin/server";
import { githubRepoOf } from "../shared/links";

type Paseo = PluginHandlerContext["paseo"];

const CACHE_MS = 5 * 60_000;
/** The repository of each checkout read lately, by its folder. */
const cache = new Map<string, { at: number; repo: Promise<string | null> }>();

/** The repository of the first GitHub remote of a checkout, origin first; null when it has none. */
async function repoOfCheckout(path: string): Promise<string | null> {
  try {
    const { stdout } = await execCommand("git", ["-C", path, "remote", "-v"], { timeout: 10_000 });
    const remotes = stdout
      .split("\n")
      .map((line) => line.split(/\s+/))
      .filter((parts) => parts.length >= 2 && parts[1]);
    const ordered = [...remotes.filter((parts) => parts[0] === "origin"), ...remotes.filter((parts) => parts[0] !== "origin")];
    for (const parts of ordered) {
      const repo = githubRepoOf(parts[1]);
      if (repo) return repo;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The GitHub repository of a workspace's checkout, which a bare `#123` on its board refers to. Read
 * from the checkout's git remotes, and again after a few minutes.
 */
export async function workspaceRepo(paseo: Paseo, workspaceId: string): Promise<string | null> {
  const workspace = await paseo.workspaces.ref(workspaceId).refresh();
  if (!workspace || workspace.projectKind !== "git") return null;
  const path = workspace.workspaceDirectory ?? workspace.projectRootPath;
  const cached = cache.get(path);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.repo;
  const repo = repoOfCheckout(path);
  cache.set(path, { at: Date.now(), repo });
  return repo;
}
