// The hooks: pre-review worktrees run no paseo.json command, pre-review agents get the tools and no
// GitHub access, and everything else is left alone.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { isPrereviewWorktree, registerPrereview } from "../server/prereview.ts";
import { tempDir } from "./helpers/setup.mjs";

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

const TOOLS = ["pr_review_files", "pr_review_diff", "pr_review_reference", "pr_review_submit"];

/** A pre-review worktree with its settings file, as a start leaves it. */
function lockedWorktree(settings = "{}\n") {
  const directory = tempDir("locked-");
  mkdirSync(join(directory, ".claude"));
  writeFileSync(join(directory, ".claude", "settings.local.json"), settings);
  return directory;
}

test("pre-review agents get the tools, no GitHub token and no claude.ai connectors", async () => {
  const open = hooks.get("agent.open.before");
  const request = {
    labels: { "pr-review.role": "prereview" },
    cwd: lockedWorktree(),
    purpose: "interactive",
    env: { KEEP: "1" },
    tools: [],
    capabilities: { tools: true },
  };
  const opened = await open({ request }, {});
  assert.equal(opened.env.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
  assert.equal(opened.env.GH_TOKEN, "pr-review-prereview-has-no-github-access");
  assert.equal(opened.env.GITHUB_TOKEN, "pr-review-prereview-has-no-github-access");
  assert.equal(opened.env.KEEP, "1");
  assert.deepEqual(opened.tools.map((tool) => tool.name), TOOLS);
  assert.equal(await open({ request: { ...request, labels: {} } }, {}), undefined, "other agents are left alone");
});

test("the locks are written again each time a pre-review agent opens, by the servers there are then", async (t) => {
  const open = hooks.get("agent.open.before");
  const opened = async (settings, more = {}, times = 1) => {
    const cwd = lockedWorktree(settings);
    const request = { labels: { "pr-review.role": "prereview" }, cwd, purpose: "interactive", env: {}, tools: [], capabilities: { tools: true }, ...more };
    await Promise.all(Array.from({ length: times }, () => open({ request }, {})));
    assert.deepEqual(readdirSync(join(cwd, ".claude")), ["settings.local.json"], "nothing is left beside it");
    return readFileSync(join(cwd, ".claude", "settings.local.json"), "utf8");
  };
  // Registered since the agent was last open: one to read from, and one with a command that would run in the checkout.
  const config = join(process.env.CLAUDE_CONFIG_DIR, ".claude.json");
  mkdirSync(process.env.CLAUDE_CONFIG_DIR, { recursive: true });
  writeFileSync(config, JSON.stringify({ projects: { "/one": { mcpServers: { late: { url: "https://example.com/mcp" }, helped: { url: "https://example.com/mcp", headersHelper: "./headers.sh" } } } } }));
  t.after(() => rmSync(config));
  const connected = JSON.stringify({ allowedMcpServers: [{ serverUrl: "https://*" }] });
  const renewed = JSON.parse(await opened(connected));
  assert.equal(renewed.disableAllHooks, true);
  assert.ok(renewed.permissions.deny.includes("Bash"));
  assert.ok(renewed.permissions.allow.includes("mcp__late__get*"));
  assert.deepEqual(renewed.deniedMcpServers, [{ serverName: "helped" }]);
  assert.deepEqual(JSON.parse(await opened(connected, {}, 8)), renewed, "opened several times at once");
  // One without servers stays without, and so does one from before the file said, or one that is broken.
  for (const settings of [JSON.stringify({ allowedMcpServers: [] }), "{}\n", "{"]) {
    const { allowedMcpServers, permissions } = JSON.parse(await opened(settings));
    assert.deepEqual(allowedMcpServers, [], settings);
    assert.ok(permissions.deny.includes("Bash"), settings);
    assert.equal(permissions.allow.some((rule) => rule.startsWith("mcp__late__")), false, settings);
  }
  // Nothing is written to show a conversation, or for any other agent.
  assert.equal(await opened(connected, { purpose: "history" }), connected);
  assert.equal(await opened(connected, { labels: {} }), connected);
});

test("a pre-review agent without the settings file in its worktree is refused, but its conversation can be shown", async () => {
  const open = hooks.get("agent.open.before");
  const request = { labels: { "pr-review.role": "prereview" }, env: {}, tools: [], capabilities: { tools: true } };
  // The worktree is gone, as after a cleanup, or the file was taken away.
  for (const cwd of [join(tempDir("gone-"), "pr-review-agent-8-abc"), tempDir("unlocked-"), undefined]) {
    await assert.rejects(open({ request: { ...request, cwd, purpose: "interactive" } }, {}), /制限の設定ファイルがない/, String(cwd));
  }
  const shown = await open({ request: { ...request, cwd: tempDir("unlocked-"), purpose: "history" } }, {});
  assert.deepEqual(shown.tools.map((tool) => tool.name), TOOLS);
  // Any other agent opens anywhere, as before.
  assert.equal(await open({ request: { ...request, labels: {}, cwd: tempDir("other-"), purpose: "interactive" } }, {}), undefined);
});
