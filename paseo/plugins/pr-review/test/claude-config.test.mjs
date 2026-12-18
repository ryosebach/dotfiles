// The checks that keep a pre-review agent from starting under a pull request's own Claude Code
// config: the pull request's files, and the checkout compared with the default branch.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { claudeConfigInCheckout, touchesClaudeConfig } from "../server/prereview.ts";
import { cloneOf, commit, git, lines, newRemote } from "./helpers/git.mjs";
import { tempDir } from "./helpers/setup.mjs";

test("touchesClaudeConfig ignores case, as macOS does", () => {
  assert.deepEqual(touchesClaudeConfig([".Claude/settings.json", ".CLAUDE/hooks/check.sh", ".claude", ".MCP.json", "src/app.ts", "docs/claude.md"]), [
    ".Claude/settings.json",
    ".CLAUDE/hooks/check.sh",
    ".claude",
    ".MCP.json",
  ]);
});

test("claudeConfigInCheckout finds Claude config that a lower layer of a stack changed", async () => {
  // main <- layer 1, which adds an agent and an MCP config <- layer 2, which only adds code.
  const { origin, work } = newRemote();
  commit(work, "Start the app", { "README.md": "# app\n", "src/app.ts": "export const app = 1;\n" });
  git(work, "switch", "--quiet", "--create", "layer-1");
  const layer1 = commit(work, "Add a reviewer agent", { ".claude/agents/reviewer.md": "Review carefully.\n", ".MCP.json": "{}\n" });
  git(work, "switch", "--quiet", "--create", "layer-2");
  const layer2 = commit(work, "Use the app", { "src/use.ts": 'import { app } from "./app";\n' });
  git(work, "push", "--quiet", origin, "main", "layer-1", "layer-2");
  const clone = cloneOf(origin);
  git(clone, "switch", "--quiet", "--detach", layer2);

  // GitHub shows layer 2 against layer 1, so its own files hold no Claude config...
  const ownFiles = lines(git(clone, "diff", "--name-only", `${layer1}...${layer2}`));
  assert.deepEqual(ownFiles, ["src/use.ts"]);
  assert.deepEqual(touchesClaudeConfig(ownFiles), []);
  // ...but its checkout has what layer 1 changed, beside the default branch, in any case.
  assert.deepEqual(await claudeConfigInCheckout(clone), [".MCP.json", ".claude/agents/reviewer.md"]);

  // A commit given by its hash is compared the same way, while the checkout is still elsewhere.
  git(clone, "switch", "--quiet", "--detach", "origin/main");
  assert.deepEqual(await claudeConfigInCheckout(clone), []);
  assert.deepEqual(await claudeConfigInCheckout(clone, layer2), [".MCP.json", ".claude/agents/reviewer.md"]);
});

test("claudeConfigInCheckout compares with the default branch as it is now, not as the clone last saw it", async () => {
  // main changes its own Claude config after the clone was made, and the pull request merges main.
  const { origin, work } = newRemote();
  const start = commit(work, "Start the app", { ".claude/settings.json": "{}\n", "src/app.ts": "export const app = 1;\n" });
  git(work, "push", "--quiet", origin, "main");
  const clone = cloneOf(origin);
  commit(work, "Allow the tests", { ".claude/settings.json": '{ "permissions": { "allow": ["Bash(npm test)"] } }\n' });
  git(work, "switch", "--quiet", "--create", "feature", start);
  commit(work, "Change the app", { "src/app.ts": "export const app = 2;\n" });
  git(work, "merge", "--quiet", "--no-edit", "main");
  const head = git(work, "rev-parse", "HEAD").trim();
  git(work, "push", "--quiet", origin, "main", "feature", "feature:refs/pull/9/head");
  // Only the pull request is fetched, as a checkout of it does; the clone's origin/main stays behind.
  git(clone, "fetch", "--quiet", "origin", "refs/pull/9/head");
  git(clone, "switch", "--quiet", "--detach", head);
  assert.deepEqual(lines(git(clone, "diff", "--name-only", `origin/main...${head}`, "--", ".claude")), [".claude/settings.json"], "main's own change, seen from the old main");

  assert.deepEqual(await claudeConfigInCheckout(clone), []);
});

test("claudeConfigInCheckout returns null without a default branch to compare with", async () => {
  // The remote has neither main nor master, and names no default branch: its HEAD points at a branch that does not exist.
  const { origin, work } = newRemote({ branch: "develop" });
  commit(work, "Start the app", { ".claude/settings.json": "{}\n", "src/app.ts": "export const app = 1;\n" });
  git(work, "push", "--quiet", origin, "develop");
  const clone = cloneOf(origin);
  git(clone, "switch", "--quiet", "develop");
  assert.equal(await claudeConfigInCheckout(clone), null);

  // Nor with no remote at all.
  const alone = join(tempDir("alone-"), "app");
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", alone]);
  commit(alone, "Start the app", { "src/app.ts": "export const app = 1;\n" });
  assert.equal(await claudeConfigInCheckout(alone), null);
});
