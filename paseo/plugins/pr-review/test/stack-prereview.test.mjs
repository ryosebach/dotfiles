// A pre-review of several layers of a stack by one agent: the start and its checks, the tools taking
// the layer, each layer's pane, archiving, and the queue they all share. GitHub is the fake gh, the
// stacks are synthetic repositories, and Paseo is a fake over a real clone (helpers/paseo.mjs).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import contribute from "../index.server.ts";
import { HEAD_MOVED_MESSAGE, prereviewStatusSchema } from "../shared/contracts.ts";
import { stackRunLayers } from "../shared/stack-run.ts";
import { forgetClones } from "../server/clones.ts";
import { archivePrereview, askPrereview, isPrereviewWorktree, prereviewStatus, prereviewTools, rereviewPrereview, startPrereview, startStackPrereview } from "../server/prereview.ts";
import { prStack } from "../server/stack.ts";
import { readReviews } from "../server/store.ts";
import { ghCalls, servePullRequest, serveStack, unexpectedGhCalls } from "./helpers/github.mjs";
import { git, stackOfPullRequests } from "./helpers/git.mjs";
import { fakePaseo } from "./helpers/paseo.mjs";
import { root } from "./helpers/setup.mjs";

const OPUS = "claude/claude-opus-5-6";
const HAIKU = "claude/claude-haiku-5-5";
const TOOLS = ["pr_review_files", "pr_review_diff", "pr_review_reference", "pr_review_submit"];

/** A file of numbered lines, so that changing one line makes a small hunk. */
const numbered = (count, change = {}) => `${Array.from({ length: count }, (_, index) => change[index + 1] ?? `export const line${index + 1} = ${index + 1};`).join("\n")}\n`;
const small = (name) => ({ [`src/${name}.ts`]: `export const ${name} = 1;\n` });

/** A fake Paseo over the stack's clone. The plugin reads the projects again. */
function paseoFor(stack, options) {
  forgetClones();
  return fakePaseo(stack, options);
}

/** As the daemon calls a tool of the agent: the input parsed by the tool's schema first. */
async function call(fake, agentId, name, input) {
  const tool = prereviewTools.find((entry) => entry.name === name);
  return tool.execute(tool.input.parse(input), fake.toolContext(agentId));
}

const branchLeft = (stack, branch) => git(stack.clone, "branch", "--list", branch).trim() !== "";
const kinds = (fake) => fake.log.map(([kind]) => kind);
const stored = (stack, number) => join(process.env.PASEO_HOME, "plugin-data", "pr-review", "prereviews", stack.owner, stack.repo, `${number}.json`);

async function waitFor(check, ms = 10_000) {
  for (const end = Date.now() + ms; !check(); await new Promise((resolve) => setTimeout(resolve, 10))) {
    if (Date.now() > end) throw new Error("timed out");
  }
}

// Eight layers, two groups of four; the numbers say nothing about the order. Layers 1 and 3 change
// the same file, at lines 5 and 25.
//
// Unlike the other tests, the ones on A run in order and build on each other: the first starts the
// pre-review of the lower group, the next ones use it, one moves a layer, and then it is archived.
const A = stackOfPullRequests({
  repo: "widgets",
  baseFiles: { "README.md": "# widgets\n", "src/app.ts": numbered(30) },
  layers: [
    { number: 21, files: { "src/app.ts": numbered(30, { 5: 'export const line5 = "one";' }), ...small("one") } },
    { number: 17, files: small("two") },
    { number: 30, files: { "src/app.ts": numbered(30, { 5: 'export const line5 = "one";', 25: 'export const line25 = "three";' }), ...small("three") } },
    { number: 44, files: small("four") },
    { number: 52, files: small("five") },
    { number: 60, files: small("six") },
    { number: 61, files: small("seven") },
    { number: 62, files: small("eight") },
  ],
});
serveStack(A);

test("the stack carries each layer's changed lines, and the pane groups it as the daemon does", async () => {
  const { stack, position } = await prStack(A.ref(30));
  assert.equal(position, 3);
  assert.deepEqual(
    stack.entries.map((entry) => [entry.number, entry.additions, entry.deletions]),
    [
      [21, 2, 1],
      [17, 1, 0],
      [30, 2, 1],
      [44, 1, 0],
      [52, 1, 0],
      [60, 1, 0],
      [61, 1, 0],
      [62, 1, 0],
    ],
  );
  // The pane works the group out from this stack with the daemon's own function.
  assert.deepEqual(
    stackRunLayers(stack, position).layers.map((layer) => layer.number),
    [21, 17, 30, 44],
  );
  assert.deepEqual(unexpectedGhCalls(), []);
});

let fakeA;
let runA;

test("one agent reviews the group in a checkout of its top layer, under the same locks", async () => {
  fakeA = paseoFor(A);
  runA = await startStackPrereview(fakeA.paseo, A.ref(21), A.head(21), OPUS, [21, 17, 30, 44]);
  assert.deepEqual(runA.numbers, [21, 17, 30, 44]);
  assert.equal(fakeA.live().length, 1);
  const workspace = fakeA.workspaces.get(runA.workspaceId);
  assert.equal(workspace.title, "Stack の事前レビュー（#21、#17、#30、#44）");
  // The folder name that keeps paseo.json from running, and the top layer checked out.
  assert.match(basename(workspace.directory), /^pr-review-agent-44-[0-9a-z]+$/);
  assert.equal(isPrereviewWorktree(workspace.directory), true);
  assert.equal(git(workspace.directory, "rev-parse", "HEAD").trim(), A.head(44));
  // The settings file of a pre-review of one pull request.
  const settings = JSON.parse(readFileSync(join(workspace.directory, ".claude", "settings.local.json"), "utf8"));
  assert.equal(settings.disableAllHooks, true);
  assert.equal(settings.disableClaudeAiConnectors, true);
  // Anyone can read this repository, so none of the user's MCP servers is connected.
  assert.deepEqual(settings.allowedMcpServers, []);
  assert.equal(settings.permissions.defaultMode, "default");
  assert.deepEqual(settings.permissions.allow, TOOLS.map((name) => `mcp__paseo__${name}`));
  for (const name of ["Bash", "Edit", "Write", "WebFetch", "Agent", "Skill", "Read(~/.ssh/**)", "mcp__paseo__create_agent"]) {
    assert.ok(settings.permissions.deny.includes(name), name);
  }
  // Its tool policy, mode and label, and no effort when none was picked.
  const agent = fakeA.agents.get(runA.agentId);
  assert.equal(agent.workspaceId, runA.workspaceId);
  assert.equal(agent.config.provider, OPUS);
  assert.equal(agent.config.modeId, "default");
  assert.equal("thinkingOptionId" in agent.config, false);
  assert.equal(agent.config.toolPolicy.unmatched, "deny");
  assert.deepEqual(
    agent.config.toolPolicy.preapproved.map((entry) => `${entry.kind}:${entry.server}:${entry.tool}`),
    TOOLS.map((name) => `mcp:paseo:${name}`),
  );
  assert.deepEqual(agent.labels, { "pr-review.role": "prereview" });
  // Each layer pinned at its head commit, on the workspace and on the agent.
  const pins = (value) => value.stack.layers.map((layer) => [layer.number, layer.headSha, layer.position]);
  const expected = [21, 17, 30, 44].map((number, index) => [number, A.head(number), index + 1]);
  const run = workspace.metadata["pr-review.pr"];
  assert.deepEqual([run.number, run.headSha, run.kind, run.createdBranch, run.effort], [44, A.head(44), "review", "layer-4", null]);
  assert.deepEqual(pins(run), expected);
  assert.deepEqual(pins(agent.metadata["pr-review.pr"]), expected);
  // The prompt: each layer, bottom first, without the template's comment, and the checkout of the top one.
  const at = (text) => agent.prompt.indexOf(text);
  assert.ok(at('1. #21 "Layer 1"') >= 0 && at('1. #21 "Layer 1"') < at('2. #17 "Layer 2"') && at('2. #17 "Layer 2"') < at('4. #44 "Layer 4"'));
  assert.match(agent.prompt, /layer-1 <- layer-2/);
  assert.match(agent.prompt, /a checkout of the top one, #44/);
  assert.match(agent.prompt, /one of #21, #17, #30, #44\./);
  assert.doesNotMatch(agent.prompt, /#52|template:/);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("each layer's pane shows the stack pre-review, with its own head commit", async () => {
  for (const number of [21, 17, 30, 44]) {
    const status = prereviewStatusSchema.parse(await prereviewStatus(fakeA.paseo, A.ref(number)));
    assert.equal(status.run.workspaceId, runA.workspaceId);
    assert.equal(status.run.agentId, runA.agentId);
    assert.equal(status.run.headSha, A.head(number));
    assert.equal(status.run.result, null);
    assert.equal(status.run.stack.checkedOut, 44);
    assert.deepEqual(
      status.run.stack.layers.map((layer) => [layer.number, layer.reviewed]),
      [
        [21, false],
        [17, false],
        [30, false],
        [44, false],
      ],
    );
  }
  assert.equal((await prereviewStatus(fakeA.paseo, A.ref(52))).run, null);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("the next group of the stack starts beside the first, and shares no layer with it", async () => {
  const second = await startStackPrereview(fakeA.paseo, A.ref(61), A.head(61), OPUS, [52, 60, 61, 62]);
  assert.deepEqual(second.numbers, [52, 60, 61, 62]);
  assert.equal(fakeA.live().length, 2);
  assert.match(basename(fakeA.workspaces.get(second.workspaceId).directory), /^pr-review-agent-62-/);
  assert.equal((await prereviewStatus(fakeA.paseo, A.ref(52))).run.workspaceId, second.workspaceId);
  assert.equal((await prereviewStatus(fakeA.paseo, A.ref(44))).run.workspaceId, runA.workspaceId);
  const across = await call(fakeA, second.agentId, "pr_review_files", { pr: 44 });
  assert.equal(across.isError, true);
  await archivePrereview(fakeA.paseo, A.ref(60));
  assert.equal(fakeA.live().length, 1);
  assert.equal(branchLeft(A, "layer-8"), false);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("the tools take the layer, and refuse any pull request outside the group", async () => {
  const id = runA.agentId;
  const unnamed = await call(fakeA, id, "pr_review_files", {});
  assert.equal(unnamed.isError, true);
  assert.match(unnamed.text, /pr に、PR の番号（#21、#17、#30、#44）を指定/);
  // A layer of the stack in another group, and a pull request outside the stack.
  for (const number of [52, 999]) {
    for (const [name, input] of [
      ["pr_review_files", { pr: number }],
      ["pr_review_diff", { pr: number, path: "src/five.ts" }],
      ["pr_review_submit", { pr: number, summary: "x", suggestions: [] }],
    ]) {
      const refused = await call(fakeA, id, name, input);
      assert.equal(refused.isError, true, `${name} ${number}`);
      assert.match(refused.text, new RegExp(`#${number} は、この事前レビューの対象ではありません`));
    }
  }
  const files = await call(fakeA, id, "pr_review_files", { pr: 17 });
  assert.equal(files.isError, undefined);
  assert.match(files.text, /^Layer 2\nlayer-1 <- layer-2\n/);
  assert.match(files.text, /added\tsrc\/two\.ts\t\+1 -0/);
  assert.doesNotMatch(files.text, /app\.ts|one\.ts/);
  // Each layer's diff is against the layer below.
  const lower = await call(fakeA, id, "pr_review_diff", { pr: 21, path: "src/app.ts" });
  assert.match(lower.text, /\s5 {2}\+ export const line5 = "one";/);
  assert.doesNotMatch(lower.text, /three/);
  const upper = await call(fakeA, id, "pr_review_diff", { pr: 30, path: "src/app.ts" });
  assert.match(upper.text, /\s25 {2}\+ export const line25 = "three";/);
  assert.doesNotMatch(upper.text, /"one"/);
  assert.equal((await call(fakeA, id, "pr_review_diff", { pr: 17, path: "src/app.ts" })).isError, true);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a layer's suggestions are checked against that layer's own diff, and kept per pull request", async () => {
  const id = runA.agentId;
  const on = (line) => ({ path: "src/app.ts", line, severity: "should", body: "直したほうがよい" });
  // The same file in two layers: line 25 is only in the third one's diff, line 5 only in the first one's.
  const intoFirst = await call(fakeA, id, "pr_review_submit", { pr: 21, summary: "1 層目", suggestions: [on(25)] });
  assert.equal(intoFirst.isError, true);
  assert.match(intoFirst.text, /src\/app\.ts の RIGHT 25 行目は差分に含まれていません/);
  assert.equal((await call(fakeA, id, "pr_review_submit", { pr: 30, summary: "3 層目", suggestions: [on(5)] })).isError, true);
  const first = await call(fakeA, id, "pr_review_submit", { pr: 21, summary: "1 層目", suggestions: [on(5)] });
  assert.deepEqual(first, { text: "#21 のレビューをユーザーに渡しました（案 1 件）。" });
  const third = await call(fakeA, id, "pr_review_submit", { pr: 30, summary: "3 層目", suggestions: [{ ...on(25), startLine: 24 }] });
  assert.equal(third.isError, undefined);
  // Beside each other on the workspace, and in the store under each pull request.
  const metadata = fakeA.workspaces.get(runA.workspaceId).metadata;
  assert.equal(metadata["pr-review.result#21"].headSha, A.head(21));
  assert.deepEqual(
    metadata["pr-review.result#30"].suggestions.map((item) => [item.startLine, item.line]),
    [[24, 25]],
  );
  assert.equal(metadata["pr-review.result"], undefined);
  assert.ok(stored(A, 21).startsWith(root));
  const kept = await readReviews(A.ref(21));
  assert.deepEqual(
    kept.map((review) => [review.summary, review.agentId, review.provider]),
    [["1 層目", id, OPUS]],
  );
  assert.equal(existsSync(stored(A, 17)), false);
  const status = prereviewStatusSchema.parse(await prereviewStatus(fakeA.paseo, A.ref(30)));
  assert.equal(status.run.result.summary, "3 層目");
  assert.equal(status.history.length, 1);
  assert.deepEqual(
    status.run.stack.layers.map((layer) => layer.reviewed),
    [true, false, true, false],
  );
  assert.equal((await prereviewStatus(fakeA.paseo, A.ref(17))).run.result, null);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a layer that moves is refused on submit, even from a warm cache, and the run does not go on to it", async () => {
  const id = runA.agentId;
  const pinned = A.head(17);
  // The diff of the pinned commit is in the daemon's cache now.
  assert.equal((await call(fakeA, id, "pr_review_diff", { pr: 17, path: "src/two.ts" })).isError, undefined);
  A.push(17, { "src/two.ts": "export const two = 22;\n" });
  serveStack(A);
  assert.notEqual(A.head(17), pinned);
  const submitted = await call(fakeA, id, "pr_review_submit", { pr: 17, summary: "2 層目", suggestions: [] });
  assert.equal(submitted.isError, true);
  assert.match(submitted.text, /#17 に新しいコミットが push されたため/);
  assert.equal(fakeA.workspaces.get(runA.workspaceId).metadata["pr-review.result#17"], undefined);
  assert.equal((await call(fakeA, id, "pr_review_files", { pr: 17 })).isError, true);
  // The others go on.
  assert.equal((await call(fakeA, id, "pr_review_submit", { pr: 44, summary: "4 層目", suggestions: [] })).isError, undefined);
  // The layer's pane still sees the pinned commit, so it says the pull request moved on.
  assert.equal((await prereviewStatus(fakeA.paseo, A.ref(17))).run.headSha, pinned);
  // A stack pre-review does not go on to the new commit, and its checkout stays where it is.
  const worktree = fakeA.workspaces.get(runA.workspaceId).directory;
  await assert.rejects(rereviewPrereview(fakeA.paseo, A.ref(17), A.head(17), OPUS), /片付けてから、始め直してください/);
  assert.equal(git(worktree, "rev-parse", "HEAD").trim(), A.head(44));
  await assert.rejects(askPrereview(fakeA.paseo, A.ref(17), A.head(17), OPUS, "この行は？"), /片付けてから、始め直してください/);
  // A question from a layer that did not move goes to the run's agent, told which pull request it is about.
  assert.deepEqual(await askPrereview(fakeA.paseo, A.ref(21), A.head(21), OPUS, "この行は？"), { agentId: id, started: false });
  assert.deepEqual(fakeA.agents.get(id).sent.at(-1), {
    text: "This question is about #21, one of the pull requests you review.\n\nこの行は？",
    options: { activeTurnBehavior: "queue" },
  });
  assert.equal(fakeA.live().length, 1);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("archiving from any layer archives the stack pre-review, and each layer keeps its reviews", async () => {
  const workspace = fakeA.workspaces.get(runA.workspaceId);
  assert.ok(existsSync(join(workspace.directory, ".claude", "settings.local.json")));
  // From a layer in the middle; the fake's git refuses to remove the worktree while the settings file is in it.
  await archivePrereview(fakeA.paseo, A.ref(17));
  assert.equal(fakeA.agents.get(runA.agentId).status, "closed");
  assert.equal(workspace.archived, true);
  assert.equal(existsSync(workspace.directory), false);
  assert.equal(branchLeft(A, "layer-4"), false);
  const log = fakeA.log.map(([kind, id]) => `${kind}:${id}`);
  assert.ok(log.indexOf(`stop:${runA.agentId}`) >= 0 && log.indexOf(`stop:${runA.agentId}`) < log.indexOf(`archive:${runA.workspaceId}`));
  for (const number of [21, 17, 30, 44]) assert.equal((await prereviewStatus(fakeA.paseo, A.ref(number))).run, null);
  assert.equal((await prereviewStatus(fakeA.paseo, A.ref(21))).history[0].summary, "1 層目");
  assert.equal((await prereviewStatus(fakeA.paseo, A.ref(44))).history[0].summary, "4 層目");
  assert.equal((await prereviewStatus(fakeA.paseo, A.ref(17))).history.length, 0);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a pre-review of one pull request of the stack works as before, with no pr", async () => {
  const started = await startPrereview(fakeA.paseo, A.ref(52), A.head(52), OPUS);
  const workspace = fakeA.workspaces.get(started.workspaceId);
  const agent = fakeA.agents.get(started.agentId);
  assert.equal("stack" in workspace.metadata["pr-review.pr"], false);
  assert.deepEqual(agent.metadata["pr-review.pr"], { host: "github.com", owner: "example", repo: "widgets", number: 52, headSha: A.head(52) });
  assert.match(agent.prompt, /^You are preparing a code review of pull request example\/widgets#52 /);
  assert.equal(workspace.title, "#52 の事前レビュー");
  assert.match((await call(fakeA, started.agentId, "pr_review_files", {})).text, /^Layer 5\nlayer-4 <- layer-5\n\nadded\tsrc\/five\.ts/);
  assert.equal((await call(fakeA, started.agentId, "pr_review_diff", { pr: 52, path: "src/five.ts" })).isError, undefined);
  const other = await call(fakeA, started.agentId, "pr_review_diff", { pr: 21, path: "src/one.ts" });
  assert.equal(other.isError, true);
  assert.match(other.text, /この事前レビューは #52 のものです/);
  const submitted = await call(fakeA, started.agentId, "pr_review_submit", {
    summary: "ひとつ",
    suggestions: [{ path: "src/five.ts", line: 1, severity: "nit", body: "細かい点" }],
  });
  assert.deepEqual(submitted, { text: "ユーザーに渡しました（案 1 件）。" });
  assert.equal(workspace.metadata["pr-review.result"].summary, "ひとつ");
  const status = prereviewStatusSchema.parse(await prereviewStatus(fakeA.paseo, A.ref(52)));
  assert.equal(status.run.stack, undefined);
  assert.equal(status.run.result.summary, "ひとつ");
  await archivePrereview(fakeA.paseo, A.ref(52));
  assert.equal(fakeA.live().length, 0);
  assert.equal(branchLeft(A, "layer-5"), false);
  assert.deepEqual(unexpectedGhCalls(), []);
});

// Three small layers, one group.
const B = stackOfPullRequests({
  repo: "gadgets",
  baseFiles: { "README.md": "# gadgets\n" },
  layers: [
    { number: 5, files: small("a") },
    { number: 6, files: small("b") },
    { number: 7, files: small("c") },
  ],
});
serveStack(B);

test("a start on a layer waits for the stack start, and the stack start for it", async () => {
  const fake = paseoFor(B);
  const [stack, single] = await Promise.allSettled([
    startStackPrereview(fake.paseo, B.ref(5), B.head(5), OPUS, [5, 6, 7]),
    startPrereview(fake.paseo, B.ref(6), B.head(6), OPUS),
  ]);
  assert.equal(stack.status, "fulfilled");
  assert.equal(single.status, "rejected");
  assert.match(single.reason.message, /この PR の事前レビューがすでにあります/);
  assert.equal(fake.live().length, 1);
  await archivePrereview(fake.paseo, B.ref(7));
  assert.equal(fake.live().length, 0);

  const [first, second] = await Promise.allSettled([
    startPrereview(fake.paseo, B.ref(7), B.head(7), OPUS),
    startStackPrereview(fake.paseo, B.ref(5), B.head(5), OPUS, [5, 6, 7]),
  ]);
  assert.equal(first.status, "fulfilled");
  assert.equal(second.status, "rejected");
  assert.match(second.reason.message, /#7 の事前レビューがすでにあります。まとめてレビューするときは、先に片付けてください/);
  assert.equal(fake.live().length, 1);
  await archivePrereview(fake.paseo, B.ref(7));
  assert.equal(fake.live().length, 0);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("while a stack pre-review is archived from one layer, a question on another waits for it", async () => {
  const fake = paseoFor(B, { slowArchiveMs: 300 });
  const started = await startStackPrereview(fake.paseo, B.ref(6), B.head(6), OPUS, [5, 6, 7]);
  const archiving = archivePrereview(fake.paseo, B.ref(5));
  // The agent stops once the archive holds every layer.
  await waitFor(() => kinds(fake).includes("stop"));
  const asking = askPrereview(fake.paseo, B.ref(7), B.head(7), OPUS, "この行は？");
  await archiving;
  // The stack pre-review was gone by then, so the question started an agent of its own.
  assert.equal((await asking).started, true);
  assert.deepEqual(fake.agents.get(started.agentId).sent, []);
  assert.ok(kinds(fake).indexOf("archive") < kinds(fake).lastIndexOf("create"));
  assert.equal(fake.live()[0].title, "#7 についての質問");
  await archivePrereview(fake.paseo, B.ref(7));
  assert.equal(fake.live().length, 0);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a run whose worktree does not get its name is refused, and leaves nothing behind", async () => {
  const fake = paseoFor(B, { ignoreSlug: true });
  await assert.rejects(startStackPrereview(fake.paseo, B.ref(5), B.head(5), OPUS, [5, 6, 7]), /決まった名前を付けられなかった/);
  assert.deepEqual(kinds(fake), ["create", "archive"]);
  assert.equal(fake.agents.size, 0);
  assert.equal(branchLeft(B, "layer-3"), false);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a stack start passes the chosen effort, and refuses one the model does not take before anything", async () => {
  const fake = paseoFor(B);
  const calls = ghCalls().length;
  await assert.rejects(startStackPrereview(fake.paseo, B.ref(5), B.head(5), OPUS, [5, 6, 7], "off"), /Opus 5\.6 では、思考の「Off」を選べません。/);
  assert.equal(ghCalls().length, calls, "the stack was not even read");
  assert.deepEqual(fake.log, []);
  const started = await startStackPrereview(fake.paseo, B.ref(5), B.head(5), HAIKU, [5, 6, 7], "off");
  const agent = fake.agents.get(started.agentId);
  assert.deepEqual([agent.config.provider, agent.config.thinkingOptionId], [HAIKU, "off"]);
  assert.equal(fake.workspaces.get(started.workspaceId).metadata["pr-review.pr"].effort, "off");
  const status = prereviewStatusSchema.parse(await prereviewStatus(fake.paseo, B.ref(6)));
  assert.deepEqual([status.run.provider, status.run.effort], [HAIKU, "off"]);
  // A layer's review keeps the effort too.
  assert.equal((await call(fake, started.agentId, "pr_review_submit", { pr: 6, summary: "2 層目", suggestions: [] })).isError, undefined);
  assert.deepEqual(
    (await readReviews(B.ref(6))).map((review) => [review.provider, review.effort]),
    [[HAIKU, "off"]],
  );
  await archivePrereview(fake.paseo, B.ref(6));
  assert.equal(fake.live().length, 0);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("the daemon's handler of the stack start passes the effort of the request on", async () => {
  const handlers = new Map();
  const settings = { read: async () => ({ status: "invalid", revision: "0", error: "none" }), subscribe: () => () => {} };
  contribute({ handle: (rpc, handler) => handlers.set(rpc.name, { rpc, handler }), addHook: () => {}, registerSettings: () => settings });
  const { rpc, handler } = handlers.get("pr.prereview.stack.start");
  const fake = paseoFor(B);
  const input = rpc.input.parse({ ...B.ref(6), headSha: B.head(6), provider: HAIKU, effort: "high", numbers: [5, 6, 7] });
  const started = await handler(input, { paseo: fake.paseo });
  assert.deepEqual(started.numbers, [5, 6, 7]);
  const { config } = fake.agents.get(started.agentId);
  assert.deepEqual([config.provider, config.thinkingOptionId], [HAIKU, "high"]);
  await archivePrereview(fake.paseo, B.ref(7));
  assert.equal(fake.live().length, 0);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a layer that changes Claude Code's settings stops the start before any worktree", async () => {
  const C = stackOfPullRequests({
    repo: "tools",
    baseFiles: { "README.md": "# tools\n" },
    layers: [
      { number: 1, files: small("a") },
      { number: 2, files: { ".claude/settings.json": "{}\n" } },
      { number: 3, files: small("c") },
    ],
  });
  serveStack(C);
  const fake = paseoFor(C);
  await assert.rejects(startStackPrereview(fake.paseo, C.ref(1), C.head(1), OPUS, [1, 2, 3]), /Claude Code の設定（\.claude\/settings\.json）を変えている/);
  assert.deepEqual(fake.log, []);
  assert.deepEqual(unexpectedGhCalls(), []);
});

// Two groups, 11-13 and 14-16. The lower group adds .mcp.json: for the upper one, only the
// comparison of the checkout with the default branch sees it.
const D = stackOfPullRequests({
  repo: "parts",
  baseFiles: { "README.md": "# parts\n" },
  layers: [
    { number: 11, files: { ".mcp.json": "{}\n" } },
    { number: 12, files: small("b") },
    { number: 13, files: small("c") },
    { number: 14, files: small("d") },
    { number: 15, files: small("e") },
    { number: 16, files: small("f") },
  ],
});
serveStack(D);

test("the checkout is compared with the default branch, below the group too", async () => {
  const fake = paseoFor(D);
  await assert.rejects(startStackPrereview(fake.paseo, D.ref(15), D.head(15), OPUS, [14, 15, 16]), /チェックアウトは Claude Code の設定（\.mcp\.json）を変えている/);
  // The worktree was made, then went with the branch made for it, and no agent ever started.
  assert.deepEqual(kinds(fake), ["create", "archive"]);
  assert.equal(fake.agents.size, 0);
  assert.equal(branchLeft(D, "layer-6"), false);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("each layer gets the checks of a start, and the layers must be the ones the pane showed", async () => {
  const fake = paseoFor(D);
  // The pane showed other layers than the daemon picks, as when the stack changed meanwhile.
  await assert.rejects(startStackPrereview(fake.paseo, D.ref(15), D.head(15), OPUS, [15, 16]), /Stack の層が変わりました/);
  // The layer on screen must be at the commit the user sees.
  await assert.rejects(startStackPrereview(fake.paseo, D.ref(15), D.head(16), OPUS, [14, 15, 16]), (error) => error.message === HEAD_MOVED_MESSAGE);
  // A layer whose file list GitHub cut short.
  const top = D.pullRequest(16);
  const generated = Array.from({ length: 3000 - top.files.length }, (_, index) => ({ filename: `generated/${index}.txt`, status: "added", additions: 0, deletions: 0 }));
  serveStack(D, { 16: { files: [...top.files, ...generated] } });
  await assert.rejects(startStackPrereview(fake.paseo, D.ref(15), D.head(15), OPUS, [14, 15, 16]), /変更ファイルが多すぎて/);
  // A pull request outside any stack.
  serveStack(D);
  servePullRequest(D.pullRequest(15, { stack: null }));
  await assert.rejects(startStackPrereview(fake.paseo, D.ref(15), D.head(15), OPUS, [14, 15, 16]), /Stack に入っていません/);
  serveStack(D);
  assert.deepEqual(fake.log, []);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("every layer's pinned commit must be in the one above it", async () => {
  // The first layer changed after the second was stacked on it.
  const E = stackOfPullRequests({
    repo: "chain",
    baseFiles: { "README.md": "# chain\n" },
    layers: [
      { number: 31, files: small("a") },
      { number: 32, files: small("b") },
      { number: 33, files: small("c") },
    ],
  });
  E.push(31, small("a2"));
  serveStack(E);
  const fake = paseoFor(E);
  await assert.rejects(startStackPrereview(fake.paseo, E.ref(31), E.head(31), OPUS, [31, 32, 33]), /#32 が #31 の最新のコミットの上に積まれていない/);
  assert.deepEqual(kinds(fake), ["create", "archive"]);
  assert.equal(fake.agents.size, 0);
  assert.equal(branchLeft(E, "layer-3"), false);
  assert.deepEqual(unexpectedGhCalls(), []);
});
