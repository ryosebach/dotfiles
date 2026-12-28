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
  // Forced, as git reads the ignore file of whoever runs the tests even without their config.
  git(work, "add", "--all", "--force");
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

/** Where a repository is cloned from: over https on github.com, and over ssh on an enterprise's host, whose user is its name. */
export const remoteUrlOf = ({ host = "github.com", owner, repo }) =>
  host === "github.com" ? `https://github.com/${owner}/${repo}.git` : `${host.split(".")[0]}@${host}:${owner}/${repo}.git`;

/**
 * A clone of the remote. With `github`, it also gets a remote with that repository's GitHub URL,
 * which is how the plugin finds the clone of a repository; nothing is ever fetched from it.
 */
export function cloneOf(origin, github = null) {
  const clone = join(tempDir("clone-"), "app");
  execFileSync("git", ["clone", "--quiet", origin, clone], { stdio: ["ignore", "pipe", "pipe"] });
  if (github) git(clone, "remote", "add", "github", remoteUrlOf(github));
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
 * A GitHub stack of `example/<repo>`: main, then one branch per layer, each on the one below, and a
 * clone with the GitHub remote. `layers` are `{ number, files }`, bottom first, with the files each
 * layer writes. Each layer's head is on its branch and under refs/pull/<number>/head. The stack is
 * on `host`, github.com unless it is given.
 *
 * - `pullRequest(number, changes)`: the layer as the fake gh serves it, from the remote as it is now.
 *   Its files are its diff against the layer below, from where they part, as GitHub shows a stacked
 *   pull request. `changes` are laid over it.
 * - `push(number, files)`: one more commit on a layer, as its author would push it, leaving the
 *   layers above as they are.
 */
export function stackOfPullRequests({ host = "github.com", repo, baseFiles, layers }) {
  const { origin, work } = newRemote();
  commit(work, "Start the app", baseFiles);
  git(work, "push", "--quiet", origin, "main");
  // Each branch starts where the one below ends.
  const branches = layers.map((layer, index) => {
    const branch = `layer-${index + 1}`;
    git(work, "switch", "--quiet", "--create", branch);
    commit(work, `Layer ${index + 1}`, layer.files);
    git(work, "push", "--quiet", origin, branch, `${branch}:refs/pull/${layer.number}/head`);
    return branch;
  });
  const clone = cloneOf(origin, { host, owner: OWNER, repo });
  const indexOf = (number) => layers.findIndex((layer) => layer.number === number);
  const head = (number) => git(origin, "rev-parse", `refs/pull/${number}/head`).trim();
  return {
    host,
    owner: OWNER,
    repo,
    origin,
    work,
    clone,
    numbers: layers.map((layer) => layer.number),
    branchOf: (number) => branches[indexOf(number)],
    ref: (number) => ({ host, owner: OWNER, repo, number }),
    head,
    pullRequest(number, changes = {}) {
      const index = indexOf(number);
      const baseRef = index === 0 ? "main" : branches[index - 1];
      const headSha = head(number);
      const from = git(work, "merge-base", git(origin, "rev-parse", `refs/heads/${baseRef}`).trim(), headSha).trim();
      return {
        host,
        owner: OWNER,
        repo,
        number,
        title: `Layer ${index + 1}`,
        body: `Layer ${index + 1} of the stack.\n<!-- template: say why -->`,
        author: "dev",
        url: `https://${host}/${OWNER}/${repo}/pull/${number}`,
        baseRef,
        headRef: branches[index],
        headSha,
        files: restFiles(work, from, headSha),
        stack: { number: 1, position: index + 1 },
        ...changes,
      };
    },
    push(number, files) {
      const branch = branches[indexOf(number)];
      git(work, "switch", "--quiet", branch);
      const sha = commit(work, `More on ${branch}`, files);
      git(work, "push", "--quiet", origin, branch, `${branch}:refs/pull/${number}/head`);
      return sha;
    },
  };
}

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
    ref: { host: "github.com", owner: OWNER, repo: REPO, number },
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
