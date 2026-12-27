import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Repository } from "../shared/hosts";
import { findClone } from "./clones";
import { defaultBranch, git } from "./git";

/**
 * Generated files: lock files and code that tools write, and machines rather than reviewers check.
 * The screen holds their diffs back until asked, and a pre-review agent gets none of them.
 */

/** What package managers write down of the versions they chose. */
const LOCK_FILES: ReadonlySet<string> = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "go.sum",
  "go.work.sum",
  "Cargo.lock",
  "Gemfile.lock",
  "Podfile.lock",
  "Package.resolved",
  "pubspec.lock",
  "poetry.lock",
  "uv.lock",
  "pdm.lock",
  "Pipfile.lock",
  "composer.lock",
  "mix.lock",
  "gradle.lockfile",
  "packages.lock.json",
  "flake.lock",
  "mise.lock",
  ".terraform.lock.hcl",
]);

const isLockFile = (path: string) => LOCK_FILES.has(path.slice(path.lastIndexOf("/") + 1));

/** The attribute that GitHub goes by too. */
const MARK = "linguist-generated";
/** Paths go to git as arguments, which a system takes only so many of. */
const PATHS_AT_ONCE = 500;

/**
 * How the default branch marks each path in .gitattributes, as git says it: `set`, `unset`,
 * `unspecified` or a value. None without a clone of the repository.
 */
async function marksOf(paseo: PluginHandlerContext["paseo"], repository: Repository, paths: readonly string[]): Promise<Map<string, string>> {
  const marks = new Map<string, string>();
  const clone = await findClone(paseo, repository);
  const source = clone && (await defaultBranch(clone.path));
  if (!clone || !source) return marks;
  for (let start = 0; start < paths.length; start += PATHS_AT_ONCE) {
    const output = await git(clone.path, ["check-attr", "-z", `--source=${source}`, MARK, "--", ...paths.slice(start, start + PATHS_AT_ONCE)]);
    // For each path: the path, the attribute and what it is, each with a NUL after it.
    const fields = output.split("\0");
    for (let at = 0; at + 2 < fields.length; at += 3) marks.set(fields[at], fields[at + 2]);
  }
  return marks;
}

/**
 * Which of the files a pull request of the repository changes are generated: those marked so, and
 * lock files that are not marked otherwise. The marks are the default branch's, so that a pull
 * request cannot hide its own files.
 */
export async function generatedAmong(paseo: PluginHandlerContext["paseo"], repository: Repository, paths: readonly string[]): Promise<Set<string>> {
  // A git too old to read them from a branch is no reason to show nothing.
  const marks = await marksOf(paseo, repository, paths).catch(() => new Map<string, string>());
  return new Set(
    paths.filter((path) => {
      const mark = marks.get(path) ?? "unspecified";
      return mark === "unspecified" ? isLockFile(path) : mark !== "unset" && mark !== "false";
    }),
  );
}
