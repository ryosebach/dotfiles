// What a failed start leaves behind when the agent came up before the failure, and what a start
// refuses before it touches anything.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { forgetClones } from "../server/clones.ts";
import { startPrereview } from "../server/prereview.ts";
import { servePullRequest, unexpectedGhCalls } from "./helpers/github.mjs";
import { fakeProviders } from "./helpers/paseo.mjs";
import { git, pullRequest } from "./helpers/git.mjs";
import { tempDir } from "./helpers/setup.mjs";

const PROVIDER = "claude/claude-haiku-5-5";
const BRANCH = "pr-review-prereview-1";

/**
 * Paseo, as far as a start uses it. Creating the workspace checks the pull request out as Paseo
 * does: it fetches the head GitHub keeps for it, and adds a worktree on a new branch. Creating the
 * agent always fails; `scenario` decides whether the agent came up first and whether it stops.
 */
function fakePaseo(repo, scenario, log) {
  const agents = new Map();
  let worktree = null;
  const settingsFile = () => join(worktree, ".claude", "settings.local.json");
  const paseo = {
    providers: fakeProviders(),
    projects: { list: async () => ({ projects: [{ projectId: "p1", projectKind: "git", projectRootPath: repo.clone }] }) },
    workspaces: {
      list: async () => ({ entries: [], pageInfo: { hasMore: false } }),
      create: async ({ source }) => {
        worktree = join(tempDir("wt-"), scenario === "unnamed" ? "checkout" : source.worktreeSlug);
        git(repo.clone, "fetch", "--quiet", "origin", `refs/pull/${repo.ref.number}/head`);
        git(repo.clone, "worktree", "add", "--quiet", "-b", BRANCH, worktree, repo.head);
        log.push("workspace.create");
        return {
          id: "wks_test",
          directory: worktree,
          refresh: async () => ({ workspaceDirectory: worktree, branch: BRANCH }),
          setMetadata: async () => {},
          agents: {
            create: async ({ agentId, prompt }) => {
              log.push({ settings: readFileSync(settingsFile(), "utf8"), prompt });
              if (scenario !== "never-created") agents.set(agentId, { status: "running", archivedAt: null });
              throw new Error("boom after create");
            },
          },
          archive: async () => {
            log.push({ step: "workspace.archive", settingsPresent: existsSync(settingsFile()) });
            git(repo.clone, "worktree", "remove", "--force", worktree);
          },
        };
      },
    },
    agents: {
      ref: (id) => {
        const ref = {
          status: null,
          archivedAt: null,
          archive: async () => {
            log.push({ step: "agent.archive", settingsPresent: existsSync(settingsFile()) });
            const agent = agents.get(id);
            if (!agent) throw new Error("agent not found");
            if (scenario === "stuck") throw new Error("cannot stop");
            agent.status = "closed";
            agent.archivedAt = new Date().toISOString();
          },
          refresh: async () => {
            const agent = agents.get(id);
            if (!agent) throw new Error("agent not found");
            ref.status = agent.status;
            ref.archivedAt = agent.archivedAt;
          },
        };
        return ref;
      },
    },
  };
  return { paseo, worktree: () => worktree, settingsFile };
}

/** A pull request served to the fake gh, its clone, and a fake Paseo for the scenario. */
function prepare(scenario) {
  forgetClones();
  const repo = pullRequest();
  servePullRequest(repo.github);
  const log = [];
  return { repo, log, fake: fakePaseo(repo, scenario, log) };
}

const branchLeft = (repo) => git(repo.clone, "branch", "--list", BRANCH).trim() !== "";
const steps = (log) => log.filter((entry) => typeof entry === "object" && entry.step);

async function run(scenario) {
  const { repo, log, fake } = prepare(scenario);
  await assert.rejects(startPrereview(fake.paseo, repo.ref, repo.head, PROVIDER), /boom after create/);
  return { repo, log, fake };
}

test("an agent that came up and stops: it stops while the locks are still on, then they go, then the workspace", async () => {
  const { repo, log } = await run("stops");
  assert.deepEqual(steps(log), [
    { step: "agent.archive", settingsPresent: true },
    { step: "workspace.archive", settingsPresent: false },
  ]);
  assert.equal(branchLeft(repo), false);
  const created = log.find((entry) => entry.settings);
  const parsed = JSON.parse(created.settings);
  assert.equal(parsed.disableAllHooks, true);
  assert.equal(parsed.permissions.defaultMode, "default");
  assert.deepEqual(
    parsed.permissions.allow,
    ["files", "diff", "reference", "submit"].map((name) => `mcp__paseo__pr_review_${name}`),
  );
  assert.equal(parsed.disableClaudeAiConnectors, true);
  assert.equal(parsed.permissions.deny.some((name) => name.startsWith("mcp__paseo__pr_review")), false, "the plugin's own tools stay allowed");
  for (const name of [
    "Bash",
    "Edit",
    "Write",
    "WebFetch",
    "Read(~/.ssh/**)",
    "Agent",
    "Task",
    "Skill",
    "ReadMcpResourceTool",
    "mcp__paseo__job_board",
    "mcp__paseo__create_agent",
    "mcp__paseo__get_agent_activity",
    "mcp__paseo__capture_terminal",
    "mcp__paseo__browser_screenshot",
    "mcp__paseo__delete_schedule",
  ]) {
    assert.ok(parsed.permissions.deny.includes(name), name);
  }
  // The description comes from the overview, without the template's comment.
  assert.match(created.prompt, /Greets people by name\./);
  assert.doesNotMatch(created.prompt, /template:/);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("an agent that came up and will not stop: the locks and the workspace stay, and the first error comes back", async () => {
  const { repo, log, fake } = await run("stuck");
  assert.deepEqual(steps(log), [{ step: "agent.archive", settingsPresent: true }]);
  assert.equal(existsSync(fake.settingsFile()), true);
  assert.equal(branchLeft(repo), true);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("an agent that never came up: nothing to stop, so the locks go and the workspace is archived", async () => {
  const { repo, log } = await run("never-created");
  assert.deepEqual(steps(log), [
    { step: "agent.archive", settingsPresent: true },
    { step: "workspace.archive", settingsPresent: false },
  ]);
  assert.equal(branchLeft(repo), false);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a worktree without the folder name the hooks know: refused before the locks and the agent, workspace archived", async () => {
  const { repo, log, fake } = prepare("unnamed");
  await assert.rejects(startPrereview(fake.paseo, repo.ref, repo.head, PROVIDER), /決まった名前/);
  assert.equal(log.some((entry) => typeof entry === "object" && entry.settings !== undefined), false, "no agent was created");
  assert.deepEqual(
    steps(log).map((entry) => entry.step),
    ["workspace.archive"],
  );
  assert.equal(branchLeft(repo), false, "the branch made for it is gone");
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a pull request that changes Claude config, in any case and also by moving it away, is refused before anything is made", async () => {
  const { repo, log, fake } = prepare("claude-config");
  servePullRequest({
    ...repo.github,
    files: [...repo.github.files, { filename: "docs/settings.json", previous_filename: ".Claude/settings.json", status: "renamed", additions: 0, deletions: 0 }],
  });
  await assert.rejects(startPrereview(fake.paseo, repo.ref, repo.head, PROVIDER), /Claude Code の設定（\.Claude\/settings\.json）/);
  assert.deepEqual(log, [], "no workspace was made");
  assert.equal(branchLeft(repo), false);
  assert.deepEqual(unexpectedGhCalls(), []);
});
