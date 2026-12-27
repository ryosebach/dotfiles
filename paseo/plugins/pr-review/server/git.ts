import { execCommand } from "@getpaseo/plugin/server";

/** Runs git in a checkout, with an argument list and never through a shell, and returns its standard output. */
export const git = async (path: string, args: string[], timeout = 20_000) => (await execCommand("git", ["-C", path, ...args], { timeout })).stdout;

/** The commit of the remote's default branch, as it was last fetched. Null when there is none. */
export async function defaultBranch(path: string): Promise<string | null> {
  for (const name of ["origin/HEAD", "origin/main", "origin/master"]) {
    const commit = (await git(path, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]).catch(() => "")).trim();
    if (commit) return commit;
  }
  return null;
}
