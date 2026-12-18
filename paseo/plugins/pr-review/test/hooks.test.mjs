// The hooks: pre-review worktrees run no paseo.json command, pre-review agents get the tools and no
// GitHub access, and everything else is left alone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isPrereviewWorktree, registerPrereview } from "../server/prereview.ts";

const hooks = new Map();
registerPrereview({ addHook: (name, handler) => hooks.set(name, handler) });

const ours = "/home/dev/.paseo/worktrees/a1b2c3d4/pr-review-agent-8-mjb3k2x1";
const elsewhere = "/home/dev/src/app";

test("the plugin hooks commands, terminals and agent launches", () => {
  assert.deepEqual([...hooks.keys()].sort(), ["agent.open.before", "command.run.before", "terminal.create.before"]);
});

test("pre-review worktrees are known by their folder name alone", () => {
  for (const path of [ours, `${ours}-1`, `${ours}/sub/dir`]) assert.equal(isPrereviewWorktree(path), true, path);
  for (const path of ["/home/dev/.paseo/worktrees/a1b2c3d4/pr-review-prereview", elsewhere, "/home/dev/.paseo/worktrees/a1b2c3d4/pr-review-agent-notes"]) {
    assert.equal(isPrereviewWorktree(path), false, path);
  }
});

test("setup, teardown and worktree terminals do nothing in pre-review worktrees only", async () => {
  const run = hooks.get("command.run.before");
  for (const purpose of ["setup", "teardown"]) {
    const result = await run({ request: { workspaceId: "w", cwd: ours, purpose, command: "touch /tmp/x", env: {} } }, {});
    assert.equal(result.wrap.length, 1);
    assert.match(result.wrap[0], /\/true$/);
    assert.equal(result.command, "touch /tmp/x");
  }
  assert.equal(await run({ request: { workspaceId: "w", cwd: elsewhere, purpose: "setup", command: "npm i", env: {} } }, {}), undefined);

  const terminal = hooks.get("terminal.create.before");
  for (const source of ["worktree", "script"]) {
    const result = await terminal({ request: { workspaceId: "w", cwd: ours, source, name: "dev", command: null, args: [], input: "npm run dev", env: {} } }, {});
    assert.match(result.wrap[0], /\/true$/);
  }
  for (const [source, cwd] of [
    ["client", ours],
    ["agent", ours],
    ["worktree", elsewhere],
  ]) {
    assert.equal(await terminal({ request: { workspaceId: "w", cwd, source, name: null, command: null, args: [], input: null, env: {} } }, {}), undefined);
  }
});

test("pre-review agents get the tools, no GitHub token and no claude.ai connectors", async () => {
  const open = hooks.get("agent.open.before");
  const request = { labels: { "pr-review.role": "prereview" }, env: { KEEP: "1" }, tools: [], capabilities: { tools: true } };
  const opened = await open({ request }, {});
  assert.equal(opened.env.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
  assert.equal(opened.env.GH_TOKEN, "pr-review-prereview-has-no-github-access");
  assert.equal(opened.env.GITHUB_TOKEN, "pr-review-prereview-has-no-github-access");
  assert.equal(opened.env.KEEP, "1");
  assert.equal(opened.tools.length, 3);
  assert.equal(await open({ request: { ...request, labels: {} } }, {}), undefined, "other agents are left alone");
});
