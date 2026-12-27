// Re-reviewing a pull request's new head: going on in the run's own session, or starting over.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { forgetClones } from "../server/clones.ts";
import { rereviewPrereview } from "../server/prereview.ts";
import { saveReview } from "../server/store.ts";
import { servePullRequest, unexpectedGhCalls } from "./helpers/github.mjs";
import { fakeProviders } from "./helpers/paseo.mjs";
import { git, OWNER, pullRequest, REPO } from "./helpers/git.mjs";
import { tempDir } from "./helpers/setup.mjs";

const SETTINGS = join(".claude", "settings.local.json");
const CHANGED = "Files of the pull request that changed since that commit: src/name.ts";

// An older result the plugin kept. The run's own result is newer, so this one must not be used.
await saveReview(
  { host: "github.com", owner: OWNER, repo: REPO, number: 8 },
  { headSha: "0".repeat(40), summary: "older summary", suggestions: [], submittedAt: "2026-12-01T00:00:00.000Z", agentId: "ancient", provider: "claude/claude-haiku-5-5", startedAt: "2026-12-01T00:00:00.000Z" },
);

/**
 * A clone with an earlier pre-review: its worktree with the lock file, at the old head unless
 * `atHead`, and its run in a fake Paseo. An agent "closed" is archived unless `resting`: put to
 * rest by Paseo an hour after its last use, as Paseo does, and opened again by a message.
 */
function setup({ agentStatus = "idle", resting = false, usedTokens = 100_000, atHead = false, failSend = false } = {}) {
  forgetClones();
  const repo = pullRequest();
  servePullRequest(repo.github);
  const { clone, ref } = repo;
  const runHead = atHead ? repo.head : repo.old;
  if (atHead) git(clone, "fetch", "--quiet", "origin", `refs/pull/${ref.number}/head`);
  const oldTree = join(tempDir("wt-old-"), "checkout");
  git(clone, "worktree", "add", "--quiet", "-b", "pr-review-prereview-1", oldTree, runHead);
  mkdirSync(join(oldTree, ".claude"), { recursive: true });
  writeFileSync(join(oldTree, SETTINGS), "{}\n");
  const log = [];
  const workspaces = new Map();
  workspaces.set("wks_old", {
    id: "wks_old",
    metadata: {
      "pr-review.pr": { ...ref, headSha: runHead, agentId: "old-agent", provider: "claude/claude-opus-5-5", startedAt: "2026-12-17T01:00:00.000Z", directory: oldTree, createdBranch: "pr-review-prereview-1", kind: "review" },
      "pr-review.result": {
        headSha: runHead,
        summary: "run summary",
        suggestions: [{ path: "src/greet.ts", line: 4, side: "RIGHT", startLine: null, severity: "should", body: "earlier point" }],
        submittedAt: "2026-12-17T02:00:00.000Z",
      },
    },
  });
  const agents = new Map([
    ["old-agent", { status: agentStatus, archivedAt: agentStatus === "closed" && !resting ? "2026-12-17T03:00:00.000Z" : null, lastUsage: { contextWindowUsedTokens: usedTokens }, metadata: {} }],
  ]);
  let newTree = null;
  const paseo = {
    providers: fakeProviders(),
    projects: { list: async () => ({ projects: [{ projectId: "p1", projectKind: "git", projectRootPath: clone }] }) },
    workspaces: {
      list: async () => ({ entries: [...workspaces.values()], pageInfo: { hasMore: false } }),
      ref: (id) => ({
        setMetadata: async (patch) => {
          log.push({ step: "workspace.setMetadata", patch });
          Object.assign(workspaces.get(id).metadata, patch);
        },
      }),
      archive: async (id) => {
        const tree = workspaces.get(id).metadata["pr-review.pr"].directory;
        log.push({ step: "workspace.archive", id, settingsPresent: existsSync(join(tree, SETTINGS)) });
        git(clone, "worktree", "remove", "--force", tree);
        workspaces.delete(id);
      },
      // Checks the pull request out as Paseo does: fetches its head and adds a worktree on a new branch.
      create: async ({ source, metadata }) => {
        newTree = join(tempDir("wt-new-"), source.worktreeSlug);
        git(clone, "fetch", "--quiet", "origin", `refs/pull/${ref.number}/head`);
        git(clone, "worktree", "add", "--quiet", "-b", "pr-review-prereview-2", newTree, repo.head);
        log.push({ step: "workspace.create" });
        const handle = {
          id: "wks_new",
          directory: newTree,
          metadata,
          refresh: async () => ({ workspaceDirectory: newTree, branch: "pr-review-prereview-2" }),
          setMetadata: async (patch) => Object.assign(handle.metadata, patch),
          agents: {
            create: async ({ prompt, config }) => {
              log.push({ step: "agent.create", settingsPresent: existsSync(join(newTree, SETTINGS)), prompt, mode: config.modeId, provider: config.provider });
            },
          },
          archive: async () => log.push({ step: "new.archive" }),
        };
        workspaces.set("wks_new", handle);
        return handle;
      },
    },
    agents: {
      ref: (id) => {
        const ref = {
          status: null,
          archivedAt: null,
          lastUsage: null,
          archive: async () => {
            log.push({ step: "agent.archive", id, settingsPresent: existsSync(join(oldTree, SETTINGS)) });
            const agent = agents.get(id);
            if (!agent) throw new Error("agent not found");
            agent.status = "closed";
            agent.archivedAt ??= new Date().toISOString();
          },
          refresh: async () => {
            const agent = agents.get(id);
            if (!agent) throw new Error("agent not found");
            Object.assign(ref, { status: agent.status, archivedAt: agent.archivedAt, lastUsage: agent.lastUsage });
          },
          setMetadata: async (patch) => {
            log.push({ step: "agent.setMetadata", patch });
            Object.assign(agents.get(id).metadata, patch);
          },
          send: async (text, options) => {
            log.push({ step: "agent.send", text, options });
            if (failSend) throw new Error("send failed");
          },
        };
        return ref;
      },
    },
  };
  return { repo, oldTree, log, paseo, workspaces, steps: () => log.map((entry) => entry.step) };
}

function hasCommit(clone, commit) {
  try {
    git(clone, "cat-file", "-e", `${commit}^{commit}`);
    return true;
  } catch {
    return false;
  }
}

test("the run's own agent is idle and its session small: it goes on, in its worktree, at the new head", async () => {
  const { repo, oldTree, log, paseo, workspaces, steps } = setup();
  const { clone, ref, old, head } = repo;
  assert.equal(hasCommit(clone, head), false, "the clone has yet to fetch the new head");
  const result = await rereviewPrereview(paseo, ref, head, "claude/claude-haiku-5-5");
  assert.deepEqual(result, { workspaceId: "wks_old", agentId: "old-agent", continued: true });
  assert.deepEqual(steps(), ["workspace.setMetadata", "agent.setMetadata", "agent.send"]);
  assert.equal(git(oldTree, "rev-parse", "HEAD").trim(), head, "the worktree is at the new head");
  assert.equal(git(clone, "rev-parse", "refs/heads/pr-review-prereview-1").trim(), head, "the run's branch follows it");
  assert.equal(existsSync(join(oldTree, SETTINGS)), true, "the locks stay on");
  assert.equal(git(oldTree, "status", "--porcelain", "--untracked-files=no").trim(), "");
  const run = workspaces.get("wks_old").metadata["pr-review.pr"];
  assert.equal(run.headSha, head);
  assert.equal(run.kind, "review");
  assert.equal(run.agentId, "old-agent");
  assert.equal(log[1].patch["pr-review.pr"].headSha, head);
  const sent = log[2];
  assert.deepEqual(sent.options, { activeTurnBehavior: "queue" });
  assert.match(sent.text, new RegExp(`moved from ${old.slice(0, 7)} to ${head.slice(0, 7)}`));
  // src/greet.ts is in the pull request too, but did not change since the old head.
  assert.ok(sent.text.split("\n").includes(CHANGED), sent.text);
  assert.match(sent.text, /run summary/);
  assert.match(sent.text, /earlier point/);
  assert.match(sent.text, /The user may have posted some of them since, and the author may have answered: read what is on the pull request now with pr_review_reference, leave out what was posted/);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("however large the session, it goes on: there is no limit for now", async () => {
  const { repo, paseo, steps } = setup({ usedTokens: 900_000 });
  const result = await rereviewPrereview(paseo, repo.ref, repo.head, "claude/claude-haiku-5-5");
  assert.equal(result.continued, true);
  assert.deepEqual(steps(), ["workspace.setMetadata", "agent.setMetadata", "agent.send"]);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("an agent Paseo put to rest after an hour goes on in its session, which the follow-up opens again", async () => {
  const { repo, oldTree, paseo, workspaces, steps } = setup({ agentStatus: "closed", resting: true });
  const result = await rereviewPrereview(paseo, repo.ref, repo.head, "claude/claude-haiku-5-5");
  assert.deepEqual(result, { workspaceId: "wks_old", agentId: "old-agent", continued: true });
  assert.deepEqual(steps(), ["workspace.setMetadata", "agent.setMetadata", "agent.send"]);
  assert.equal(git(oldTree, "rev-parse", "HEAD").trim(), repo.head);
  assert.equal(existsSync(join(oldTree, SETTINGS)), true, "the locks stay on for the agent to open with");
  assert.equal(workspaces.get("wks_old").metadata["pr-review.pr"].headSha, repo.head);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("an agent that is gone starts over: stop, unlock, archive, create, lock, agent, with the earlier review", async () => {
  const { repo, oldTree, log, paseo, steps } = setup({ agentStatus: "closed" });
  const { clone, ref, old, head } = repo;
  const result = await rereviewPrereview(paseo, ref, head, "claude/claude-opus-5-6");
  assert.equal(result.continued, false);
  assert.deepEqual(steps(), ["agent.archive", "workspace.archive", "workspace.create", "agent.create"]);
  assert.equal(log[0].settingsPresent, true, "the old agent stops while its locks are on");
  assert.equal(log[1].settingsPresent, false, "the locks go before the old workspace is archived");
  assert.equal(existsSync(oldTree), false);
  assert.equal(git(clone, "branch", "--list", "pr-review-prereview-1").trim(), "", "the old run's branch is gone");
  const created = log[3];
  assert.equal(created.settingsPresent, true, "the new agent starts locked");
  assert.equal(created.provider, "claude/claude-opus-5-6");
  assert.equal(created.mode, "default");
  assert.match(created.prompt, new RegExp(`An earlier pre-review saw commit ${old.slice(0, 7)}`));
  assert.match(created.prompt, /run summary/);
  assert.match(created.prompt, /The user may have posted some of them since, and the author may have answered: read what is on the pull request now with pr_review_reference, leave out what was posted/);
  assert.doesNotMatch(created.prompt, /older summary/);
  assert.ok(created.prompt.split("\n").includes(CHANGED), created.prompt);
  assert.match(created.prompt, /Greets people by name\./);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("the run's agent goes on with its own model, one Paseo calls legacy by now", async () => {
  // The screen sends the run's own model for an agent that goes on; Opus 5.5 is no longer offered.
  const { repo, paseo, steps } = setup();
  const result = await rereviewPrereview(paseo, repo.ref, repo.head, "claude/claude-opus-5-5");
  assert.deepEqual(result, { workspaceId: "wks_old", agentId: "old-agent", continued: true });
  assert.deepEqual(steps(), ["workspace.setMetadata", "agent.setMetadata", "agent.send"]);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("an agent that is gone starts over only on a model offered now, refused before the earlier pre-review goes", async () => {
  const { repo, oldTree, paseo, steps } = setup({ agentStatus: "closed" });
  await assert.rejects(rereviewPrereview(paseo, repo.ref, repo.head, "claude/claude-opus-5-5"), { message: "Opus 5.5 は、今は事前レビューに使えません。モデルを選び直してください。" });
  assert.deepEqual(steps(), []);
  assert.equal(existsSync(join(oldTree, SETTINGS)), true, "the earlier pre-review is as it was");
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a running agent is not interrupted, and nothing moves", async () => {
  const { repo, oldTree, paseo, steps } = setup({ agentStatus: "running" });
  await assert.rejects(rereviewPrereview(paseo, repo.ref, repo.head, "claude/claude-haiku-5-5"), /動いている間/);
  assert.deepEqual(steps(), []);
  assert.equal(git(oldTree, "rev-parse", "HEAD").trim(), repo.old);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a head the pull request no longer has, and a run already on the head, are refused first", async () => {
  const moved = setup();
  await assert.rejects(rereviewPrereview(moved.paseo, moved.repo.ref, moved.repo.old, "claude/claude-haiku-5-5"), /新しいコミット|push/);
  assert.deepEqual(moved.steps(), []);
  assert.equal(existsSync(join(moved.oldTree, SETTINGS)), true);
  const current = setup({ atHead: true });
  await assert.rejects(rereviewPrereview(current.paseo, current.repo.ref, current.repo.head, "claude/claude-haiku-5-5"), /すでに最新/);
  assert.deepEqual(current.steps(), []);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a follow-up that cannot be sent: the run, its worktree and its agent go back to the commit they saw", async () => {
  const { repo, oldTree, paseo, workspaces, steps } = setup({ failSend: true });
  await assert.rejects(rereviewPrereview(paseo, repo.ref, repo.head, "claude/claude-haiku-5-5"), /send failed/);
  assert.equal(git(oldTree, "rev-parse", "HEAD").trim(), repo.old, "the worktree is back at the old head");
  assert.equal(git(repo.clone, "rev-parse", "refs/heads/pr-review-prereview-1").trim(), repo.old);
  assert.equal(workspaces.get("wks_old").metadata["pr-review.pr"].headSha, repo.old, "the pane offers to try again");
  assert.equal(existsSync(join(oldTree, SETTINGS)), true, "the locks stay on");
  assert.ok(steps().includes("agent.send"));
  assert.deepEqual(unexpectedGhCalls(), []);
});
