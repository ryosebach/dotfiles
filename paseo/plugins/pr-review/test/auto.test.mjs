// Pre-reviews that start on their own (shared/auto.ts, server/auto.ts): which review requests they
// are for, once for each pull request, within the limits, and on record before they begin. The clock
// they start by is in auto-clock.test.mjs. GitHub is the fake gh, Paseo a fake over a clone.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { startDue } from "../server/auto.ts";
import { archivePrereview, startPrereview } from "../server/prereview.ts";
import { readAutoTries, recordAutoTry, saveReview } from "../server/store.ts";
import { DATA, HAIKU, S, TRIES, checkedOut, numbersOf, on, settle, setup } from "./helpers/auto.mjs";
import { servePullRequest, unexpectedGhCalls } from "./helpers/github.mjs";
import { stackOfPullRequests } from "./helpers/git.mjs";

const always = (values) => async () => values;

// A pull request that changes Claude Code's settings, on which no pre-review starts.
const LOCKED = stackOfPullRequests({
  repo: "auto-locked",
  baseFiles: { "README.md": "# locked\n" },
  layers: [{ number: 61, files: { ".claude/settings.json": "{}\n" } }],
});

test("requests are taken in turn, the oldest first, each layer of a stack by itself, as many as may be at work", async () => {
  const fake = setup({ 51: {}, 52: {}, 53: { createdAt: "2026-11-30T00:00:00Z" }, 54: {} });
  assert.deepEqual(numbersOf(await startDue(fake.paseo, always(on()))), [
    [53, "started"],
    [51, "started"],
  ]);
  assert.deepEqual(numbersOf(await startDue(fake.paseo, always(on()))), [], "both are still at work");
  settle(fake);
  assert.deepEqual(numbersOf(await startDue(fake.paseo, always(on()))), [
    [52, "started"],
    [54, "started"],
  ]);
  assert.deepEqual(checkedOut(fake), [53, 51, 52, 54]);
  for (const [id, workspace] of fake.workspaces) {
    const run = workspace.metadata["pr-review.pr"];
    assert.equal(run.stack, undefined, `${id} covers one pull request`);
    assert.equal(run.kind, "review");
    assert.equal(workspace.background, true);
  }
  const [agent] = fake.agents.values();
  assert.deepEqual([agent.config.provider, agent.config.thinkingOptionId], ["claude/claude-opus-5-6", undefined], "Opus of the day, thinking as the user's settings say");
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a pre-review the user started is at work too", async () => {
  const fake = setup({ 51: {}, 52: {} });
  await startPrereview(fake.paseo, S.ref(55), S.head(55), HAIKU);
  assert.deepEqual(numbersOf(await startDue(fake.paseo, always(on()))), [[51, "started"]]);
});

test("what a start is not for is passed over: drafts, bots, forks, teams, reviewed, closed, left out, not cloned", async () => {
  const fake = setup({ 51: { isDraft: true }, 52: { fromBot: true }, 53: { fromFork: true }, 54: { requested: "team" }, 55: { reviewedByMe: true }, 56: { state: "MERGED" }, 57: {} });
  const elsewhere = { ...S.pullRequest(51), repo: "not-cloned" };
  servePullRequest({ ...elsewhere, requested: "me", createdAt: "2026-11-01T00:00:00Z" });
  assert.deepEqual(await startDue(fake.paseo, always(on({ atOnce: 10, leftOut: ["example/auto"] }))), []);
  assert.deepEqual(numbersOf(await startDue(fake.paseo, always(on({ atOnce: 10 })))), [[57, "started"]]);
  servePullRequest(elsewhere);
  assert.deepEqual(numbersOf(await readAutoTries()), [[57, "started"]], "nothing on record for the others");
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a pull request gets one on its own once: not on new commits, and not after it was cleaned up", async () => {
  const fake = setup({ 55: {} });
  assert.deepEqual(numbersOf(await startDue(fake.paseo, always(on()))), [[55, "started"]]);
  settle(fake);
  S.push(55, { "src/more.ts": "export const more = 1;\n" });
  servePullRequest(S.pullRequest(55, { requested: "me", createdAt: "2026-12-01T00:00:55Z" }));
  assert.deepEqual(await startDue(fake.paseo, always(on())), [], "new commits are for the user to have reviewed");
  await archivePrereview(fake.paseo, S.ref(55));
  assert.deepEqual(await startDue(fake.paseo, always(on())), []);
  // The record of the start is enough by itself, and so is that of the cleanup.
  rmSync(join(DATA, "cleanups.jsonl"));
  assert.deepEqual(await startDue(fake.paseo, always(on())), []);
});

test("a pull request the user had pre-reviewed gets none: by its workspace, its cleanup, or the review kept", async () => {
  const fake = setup({ 51: {} });
  await startPrereview(fake.paseo, S.ref(51), S.head(51), HAIKU, "この行の意味は？");
  settle(fake);
  assert.deepEqual(await startDue(fake.paseo, always(on())), []);
  await archivePrereview(fake.paseo, S.ref(51));
  assert.equal(existsSync(TRIES), false, "nothing was tried");
  assert.deepEqual(await startDue(fake.paseo, always(on())), []);

  const kept = setup({ 51: {} });
  await saveReview(S.ref(51), { headSha: S.head(51), summary: "", suggestions: [], submittedAt: "2026-12-01T00:00:00Z", agentId: "gone", provider: HAIKU, effort: null, startedAt: "2026-12-01T00:00:00Z" });
  assert.deepEqual(await startDue(kept.paseo, always(on())), []);
});

test("so many a day: failed tries and other days do not count, one cut off in the middle does", async () => {
  const fake = setup({ 51: {}, 52: {}, 53: {} });
  const record = (number, outcome, at) => recordAutoTry({ at: at.toISOString(), owner: "example", repo: "other", number, headSha: "a".repeat(40), outcome, reason: null });
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  await record(1, "started", yesterday);
  await record(2, "failed", now);
  await record(3, "trying", now);
  assert.deepEqual(numbersOf(await startDue(fake.paseo, always(on({ atOnce: 4, perDay: 3 })))), [
    [51, "started"],
    [52, "started"],
  ]);
  settle(fake);
  assert.deepEqual(await startDue(fake.paseo, always(on({ atOnce: 4, perDay: 3 }))), []);
  assert.deepEqual(numbersOf(await startDue(fake.paseo, always(on({ atOnce: 4, perDay: 4 })))), [[53, "started"]]);
});

test("a start that fails says why, holds up no other, and is tried three times on a commit", async () => {
  const fake = setup({ 51: {} });
  // The fake Paseo has one project; the locked repository's clone stands in for it here.
  const both = { ...fake.paseo, projects: { list: async () => ({ projects: [S, LOCKED].map(({ clone, repo }) => ({ projectId: `project-${repo}`, projectKind: "git", projectRootPath: clone })) }) } };
  const askLocked = () => servePullRequest(LOCKED.pullRequest(61, { requested: "me", createdAt: "2026-11-01T00:00:00Z" }));
  askLocked();
  const [failed, started] = await startDue(both, always(on()));
  assert.deepEqual(numbersOf([failed, started]), [
    [61, "failed"],
    [51, "started"],
  ]);
  assert.match(failed.reason, /Claude Code の設定/);
  settle(fake);
  assert.deepEqual(numbersOf(await startDue(both, always(on()))), [[61, "failed"]]);
  assert.deepEqual(numbersOf(await startDue(both, always(on()))), [[61, "failed"]]);
  assert.deepEqual(await startDue(both, always(on())), [], "given up on this commit");
  LOCKED.push(61, { "src/more.ts": "export const more = 1;\n" });
  askLocked();
  assert.deepEqual(numbersOf(await startDue(both, always(on()))), [[61, "failed"]], "a new commit is tried afresh");
  assert.deepEqual(checkedOut(fake), [51]);
  servePullRequest(LOCKED.pullRequest(61));
});

test("a start is on record before it begins, and nothing starts when it cannot be", async () => {
  const fake = setup({ 51: {} });
  const create = fake.paseo.workspaces.create;
  let onRecord = null;
  fake.paseo.workspaces.create = async (input) => {
    onRecord = numbersOf(await readAutoTries());
    return create(input);
  };
  await startDue(fake.paseo, always(on()));
  assert.deepEqual(onRecord, [[51, "trying"]]);
  assert.deepEqual(numbersOf(await readAutoTries()), [[51, "started"]], "the outcome takes the try's place");

  const unwritable = setup({ 51: {} });
  mkdirSync(DATA, { recursive: true });
  writeFileSync(TRIES, "");
  chmodSync(TRIES, 0o444);
  await assert.rejects(startDue(unwritable.paseo, always(on())), { code: "EACCES" });
  chmodSync(TRIES, 0o644);
  // What cannot be read might hold today's starts.
  chmodSync(TRIES, 0o200);
  await assert.rejects(startDue(unwritable.paseo, always(on())), { code: "EACCES" });
  chmodSync(TRIES, 0o644);
  writeFileSync(TRIES, "{ half a line\n");
  await assert.rejects(startDue(unwritable.paseo, always(on())), SyntaxError);
  assert.deepEqual(checkedOut(unwritable), []);
});

test("what the user changes in the middle counts from the next start on", async () => {
  const inTurn = (...states) => async () => (states.length > 1 ? states.shift() : states[0]);
  const all = { 51: {}, 52: {}, 53: {} };
  const off = setup(all);
  // Read once for the requests, then before each start.
  assert.deepEqual(numbersOf(await startDue(off.paseo, inTurn(on({ atOnce: 4 }), on({ atOnce: 4 }), null))), [[51, "started"]]);
  const lowered = setup(all);
  assert.deepEqual(numbersOf(await startDue(lowered.paseo, inTurn(on({ atOnce: 4 }), on({ atOnce: 4 }), on({ atOnce: 1 })))), [[51, "started"]]);
  const leftOut = setup(all);
  assert.deepEqual(numbersOf(await startDue(leftOut.paseo, inTurn(on({ atOnce: 4 }), on({ atOnce: 4 }), on({ atOnce: 4, leftOut: ["example/auto"] })))), [[51, "started"]]);
});

test("a start runs on the family's model of the day, with an effort only when the model takes it", async () => {
  for (const [settings, expected] of [
    [{ family: "sonnet", effort: "high" }, ["claude/claude-sonnet-5-6", "high"]],
    [{ family: "haiku", effort: "off" }, ["claude/claude-haiku-5-5", "off"]],
    [{ family: "opus", effort: "off" }, ["claude/claude-opus-5-6", undefined]],
    // A family Paseo no longer offers gives way to the default.
    [{ family: "poem" }, ["claude/claude-opus-5-6", undefined]],
  ]) {
    const fake = setup({ 51: {} });
    await startDue(fake.paseo, always(on(settings)));
    const [agent] = fake.agents.values();
    assert.deepEqual([agent.config.provider, agent.config.thinkingOptionId], expected, JSON.stringify(settings));
  }
});
