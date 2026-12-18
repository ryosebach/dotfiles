/**
 * Repositories for the tests, made in the test file's temporary folder: a bare repository stands in
 * for GitHub, a work tree beside it authors the commits, and clones of it are the user's clone that
 * a Paseo project points at.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempDir } from "./setup.mjs";

export const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Lines of git's output, such as file names. */
export const lines = (output) => output.split("\n").filter(Boolean);

/** Writes files into the work tree and commits them. Returns the commit. */
export function commit(work, message, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true });
    writeFileSync(join(work, path), text);
  }
  git(work, "add", "--all");
  git(work, "commit", "--quiet", "--message", message);
  return git(work, "rev-parse", "HEAD").trim();
}

/**
 * A bare repository for the remote, whose default branch is main, and a work tree to commit in. The
 * work tree starts on `branch`; pushing it under another name leaves the remote without a default
 * branch.
 */
export function newRemote({ branch = "main" } = {}) {
  const dir = tempDir("repo-");
  const origin = join(dir, "origin.git");
  const work = join(dir, "work");
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=main", origin]);
  execFileSync("git", ["init", "--quiet", `--initial-branch=${branch}`, work]);
  return { origin, work };
}

/**
 * A clone of the remote. With `github`, it also gets a remote with that GitHub URL, which is how the
 * plugin finds the clone of a repository; nothing is ever fetched from it.
 */
export function cloneOf(origin, github = null) {
  const clone = join(tempDir("clone-"), "app");
  execFileSync("git", ["clone", "--quiet", origin, clone], { stdio: ["ignore", "pipe", "pipe"] });
  if (github) git(clone, "remote", "add", "github", `https://github.com/${github.owner}/${github.repo}.git`);
  return clone;
}

const STATUS = { A: "added", M: "modified", D: "removed" };

/** The files of a pull request as GitHub's REST API lists them, with the diff of each as its `patch`. */
function restFiles(work, base, head) {
  const counts = new Map(
    lines(git(work, "diff", "--numstat", base, head)).map((line) => {
      const [additions, deletions, path] = line.split("\t");
      return [path, { additions: Number(additions), deletions: Number(deletions) }];
    }),
  );
  return lines(git(work, "diff", "--name-status", base, head)).map((line) => {
    const [code, filename] = line.split("\t");
    const diff = git(work, "diff", base, head, "--", filename);
    return { filename, status: STATUS[code[0]], ...counts.get(filename), patch: diff.slice(diff.indexOf("@@")).trimEnd() };
  });
}

export const OWNER = "example";
export const REPO = "app";

/**
 * Pull request #8 of example/app, which a pre-review looked at once and which has moved on since:
 *
 * - main: the app, with the repository's own Claude config (`.claude/settings.json`), which the
 *   pull request leaves as it is.
 * - `old`: the head the earlier pre-review saw. Greets by name, in a new file src/name.ts.
 * - `head`: the head now. Changes src/name.ts only.
 *
 * The remote has the pull request's commits only under refs/pull/8/head, where GitHub keeps every
 * pull request's head, as for a pull request from a fork: fetching the remote's branches does not
 * bring them. The user's clone fetched `old` when the earlier pre-review checked it out; `head` was
 * pushed after, so the clone has to fetch it. `github` is the pull request for the fake `gh`.
 */
export function pullRequest() {
  const number = 8;
  const pullRef = `refs/pull/${number}/head`;
  const { origin, work } = newRemote();
  const base = commit(work, "Start the app", {
    "README.md": "# app\n",
    ".claude/settings.json": '{\n  "permissions": { "allow": [] }\n}\n',
    "src/greet.ts": 'export function greet(): string {\n  return "Hello";\n}\n',
  });
  git(work, "switch", "--quiet", "--create", "greet-by-name");
  const old = commit(work, "Greet by name", {
    "src/greet.ts": 'import { displayName } from "./name";\n\nexport function greet(name: string): string {\n  return `Hello, ${displayName(name)}`;\n}\n',
    "src/name.ts": "export function displayName(name: string): string {\n  return name;\n}\n",
  });
  git(work, "push", "--quiet", origin, "main", `greet-by-name:${pullRef}`);
  const clone = cloneOf(origin, { owner: OWNER, repo: REPO });
  git(clone, "fetch", "--quiet", "origin", pullRef);
  const head = commit(work, "Trim the name", {
    "src/name.ts": "export function displayName(name: string): string {\n  return name.trim();\n}\n",
  });
  git(work, "push", "--quiet", origin, `greet-by-name:${pullRef}`);
  return {
    clone,
    base,
    old,
    head,
    ref: { owner: OWNER, repo: REPO, number },
    github: {
      owner: OWNER,
      repo: REPO,
      number,
      title: "Greet by name",
      // The plugin drops HTML comments, which pull request templates leave, from the agent's prompt.
      body: "Greets people by name.\n<!-- template: say why -->",
      author: "dev",
      url: `https://github.com/${OWNER}/${REPO}/pull/${number}`,
      baseRef: "main",
      headRef: "greet-by-name",
      headSha: head,
      files: restFiles(work, base, head),
    },
  };
}
