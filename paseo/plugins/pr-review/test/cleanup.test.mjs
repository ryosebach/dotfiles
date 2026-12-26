// Hidden pre-reviews, the notice of a review that arrived, and cleaning up the runs that are done
// with: merged or closed pull requests, idle runs, and the 片付ける button, each in the cleanup log.
// GitHub is the fake gh, the repositories are synthetic, and Paseo is a fake over a real clone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PREREVIEW_IDLE_DAYS, prereviewStatusSchema } from "../shared/contracts.ts";
import { sweepPrereviews } from "../server/cleanup.ts";
import { forgetClones } from "../server/clones.ts";
import { archivePrereview, archiveRun, askPrereview, prereviewRuns, prereviewStatus, prereviewTools, startPrereview, startStackPrereview } from "../server/prereview.ts";
import { readCleanups, readReviews } from "../server/store.ts";
import { ENTERPRISE, ghCalls, serveHosts, servePullRequest, serveStack, unservePullRequest } from "./helpers/github.mjs";
import { git, remoteUrlOf, stackOfPullRequests } from "./helpers/git.mjs";
import { fakePaseo } from "./helpers/paseo.mjs";

const HAIKU = "claude/claude-haiku-5-5";
const small = (name) => ({ [`src/${name}.ts`]: `export const ${name} = 1;\n` });
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days) => new Date(Date.now() - days * DAY_MS).toISOString();

/** A fake Paseo over the repository's clone. The plugin reads the projects again. */
function paseoFor(repo) {
  forgetClones();
  return fakePaseo(repo);
}

/** As the daemon calls a tool of the agent: the input parsed by the tool's schema first. */
async function call(fake, agentId, name, input) {
  const tool = prereviewTools.find((entry) => entry.name === name);
  return tool.execute(tool.input.parse(input), fake.toolContext(agentId));
}

/** The agent's turn is over: it waits for the user. */
const settle = (fake, agentId) => {
  fake.agents.get(agentId).status = "idle";
};

/** Moves the run's start and its agent's last message back by `days`. */
function age(fake, { workspaceId, agentId }, days) {
  fake.workspaces.get(workspaceId).metadata["pr-review.pr"].startedAt = daysAgo(days);
  fake.agents.get(agentId).lastUserMessageAt = daysAgo(days);
}

const merged = (repo, number) => servePullRequest(repo.pullRequest(number, { state: "MERGED" }));
const closed = (repo, number) => servePullRequest(repo.pullRequest(number, { state: "CLOSED" }));
const branchLeft = (repo, branch) => git(repo.clone, "branch", "--list", branch).trim() !== "";
const lastCleanup = async () => (await readCleanups()).at(-1);

// One-layer pre-reviews, a pull request each; the layers only give each test its own.
const S = stackOfPullRequests({
  repo: "sweep-single",
  baseFiles: { "README.md": "# sweep\n" },
  layers: [11, 12, 13, 14, 15, 16, 17, 18, 19].map((number) => ({ number, files: small(`file${number}`) })),
});
serveStack(S);
// Two-layer stacks, reviewed by one agent each.
const T = stackOfPullRequests({ repo: "sweep-notice", baseFiles: { "README.md": "# notice\n" }, layers: [{ number: 21, files: small("one") }, { number: 22, files: small("two") }] });
serveStack(T);
const U = stackOfPullRequests({ repo: "sweep-stack", baseFiles: { "README.md": "# stack\n" }, layers: [{ number: 31, files: small("one") }, { number: 32, files: small("two") }] });
serveStack(U);
// Of the same names and numbers as the first ones, on an enterprise's host beside github.com.
const E = stackOfPullRequests({ host: ENTERPRISE, repo: "sweep-single", baseFiles: { "README.md": "# sweep\n" }, layers: [{ number: 11, files: small("there") }] });
serveStack(E);
serveHosts({ "github.com": null, [ENTERPRISE]: null });

test("a pre-review is hidden from Paseo's lists, and its pane still finds it", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(11), S.head(11), HAIKU);
  assert.equal(fake.workspaces.get(started.workspaceId).background, true);
  assert.equal(fake.agents.get(started.agentId).background, true);
  const plain = await fake.paseo.workspaces.list();
  assert.equal(plain.entries.length, 0, "a list that does not ask for hidden workspaces leaves it out");
  const status = prereviewStatusSchema.parse(await prereviewStatus(fake.paseo, S.ref(11)));
  assert.equal(status.run?.workspaceId, started.workspaceId);
  assert.equal(status.run?.agentId, started.agentId);
  await archivePrereview(fake.paseo, S.ref(11));
});

test("an agent Paseo put to rest shows as resting, an archived one as archived, and reading either wakes neither", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(19), S.head(19), HAIKU);
  // An hour after its last use, Paseo closes the agent and keeps its session.
  const agent = fake.agents.get(started.agentId);
  agent.status = "closed";
  const resting = prereviewStatusSchema.parse(await prereviewStatus(fake.paseo, S.ref(19)));
  assert.equal(resting.run?.agentStatus, "closed");
  assert.equal(agent.status, "closed", "the status read leaves the agent as it is");
  agent.archivedAt = new Date().toISOString();
  const archived = prereviewStatusSchema.parse(await prereviewStatus(fake.paseo, S.ref(19)));
  assert.equal(archived.run?.agentStatus, "archived");
  await archivePrereview(fake.paseo, S.ref(19));
});

test("a review that arrives is told of, its text by number and count only, and opens the pull request's screen", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(17), S.head(17), HAIKU);
  const result = await call(fake, started.agentId, "pr_review_submit", { summary: "Looks fine.", suggestions: [] });
  assert.equal(result.isError, undefined, result.text);
  assert.deepEqual(fake.notifications, [
    {
      title: "#17 の事前レビューが届きました",
      body: "案 0 件。",
      key: `pr-review.arrived.${started.agentId}`,
      open: { type: "screen", screenId: "pr", params: { owner: S.owner, repo: S.repo, number: "17" } },
    },
  ]);
  await archivePrereview(fake.paseo, S.ref(17));
});

test("a review is kept even when its notice cannot be sent", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(18), S.head(18), HAIKU);
  const tool = prereviewTools.find((entry) => entry.name === "pr_review_submit");
  const context = { ...fake.toolContext(started.agentId), notifications: { send: async () => Promise.reject(new Error("no notices")) } };
  const result = await tool.execute(tool.input.parse({ summary: "Kept anyway.", suggestions: [] }), context);
  assert.equal(result.isError, undefined, result.text);
  const status = prereviewStatusSchema.parse(await prereviewStatus(fake.paseo, S.ref(18)));
  assert.equal(status.run?.result?.summary, "Kept anyway.");
  await archivePrereview(fake.paseo, S.ref(18));
});

test("a stack pre-review is told of once every layer has its review", async () => {
  const fake = paseoFor(T);
  const started = await startStackPrereview(fake.paseo, T.ref(21), T.head(21), HAIKU, [21, 22]);
  await call(fake, started.agentId, "pr_review_submit", { pr: 21, summary: "Lower.", suggestions: [] });
  assert.equal(fake.notifications.length, 0, "not while a layer has no review");
  await call(fake, started.agentId, "pr_review_submit", { pr: 22, summary: "Upper.", suggestions: [] });
  assert.equal(fake.notifications.length, 1);
  assert.equal(fake.notifications[0].title, "Stack の事前レビューが届きました");
  assert.equal(fake.notifications[0].body, "#21、#22 の案がそろいました。");
  assert.deepEqual(fake.notifications[0].open.params, { owner: T.owner, repo: T.repo, number: "22" });
  await archivePrereview(fake.paseo, T.ref(21));
});

test("a merged pull request's pre-review is cleaned up, its branch too, and the cleanup is logged", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(12), S.head(12), HAIKU);
  settle(fake, started.agentId);
  assert.deepEqual(await sweepPrereviews(fake.paseo), [], "nothing goes while the pull request is open and in use");
  merged(S, 12);
  const swept = await sweepPrereviews(fake.paseo);
  assert.deepEqual(
    swept.map(({ workspaceId, numbers, reason }) => ({ workspaceId, numbers, reason })),
    [{ workspaceId: started.workspaceId, numbers: [12], reason: "merged" }],
  );
  assert.equal(fake.live().length, 0);
  assert.equal(fake.agents.get(started.agentId).status, "closed");
  assert.equal(branchLeft(S, S.branchOf(12)), false, "the branch made for the run goes with it");
  const logged = await lastCleanup();
  assert.equal(logged.reason, "merged");
  assert.deepEqual(logged.numbers, [12]);
  assert.equal(logged.idleLimitDays, PREREVIEW_IDLE_DAYS);
  assert.ok(logged.idleDays >= 0 && logged.idleDays < 1, `idle ${logged.idleDays} days`);
});

test("a closed pull request's pre-review is cleaned up as closed", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(13), S.head(13), HAIKU);
  settle(fake, started.agentId);
  closed(S, 13);
  const swept = await sweepPrereviews(fake.paseo);
  assert.deepEqual(swept.map(({ reason }) => reason), ["closed"]);
  assert.equal((await lastCleanup()).reason, "closed");
});

test(`an open pull request's pre-review stays while used, and goes after ${PREREVIEW_IDLE_DAYS} idle days`, async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(14), S.head(14), HAIKU);
  settle(fake, started.agentId);
  // Started long ago, but asked something two days ago.
  age(fake, started, PREREVIEW_IDLE_DAYS + 1);
  fake.agents.get(started.agentId).lastUserMessageAt = daysAgo(2);
  assert.deepEqual(await sweepPrereviews(fake.paseo), []);
  // Nobody asked since, but a review came back three days ago.
  age(fake, started, PREREVIEW_IDLE_DAYS + 1);
  fake.workspaces.get(started.workspaceId).metadata["pr-review.result"] = { headSha: S.head(14), summary: "s", suggestions: [], submittedAt: daysAgo(3) };
  assert.deepEqual(await sweepPrereviews(fake.paseo), []);
  // Nothing at all for longer than the limit.
  fake.workspaces.get(started.workspaceId).metadata["pr-review.result"].submittedAt = daysAgo(PREREVIEW_IDLE_DAYS + 1);
  const swept = await sweepPrereviews(fake.paseo);
  assert.deepEqual(swept.map(({ reason }) => reason), ["idle"]);
  assert.equal(fake.live().length, 0);
  const logged = await lastCleanup();
  assert.equal(logged.reason, "idle");
  assert.ok(Math.abs(logged.idleDays - (PREREVIEW_IDLE_DAYS + 1)) < 0.2, `idle ${logged.idleDays} days`);
});

test("a working agent stays, even when its pull request is merged", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(15), S.head(15), HAIKU);
  merged(S, 15);
  // Agents come up running in the fake.
  assert.deepEqual(await sweepPrereviews(fake.paseo), []);
  assert.equal(fake.live().length, 1);
  settle(fake, started.agentId);
  assert.deepEqual((await sweepPrereviews(fake.paseo)).map(({ reason }) => reason), ["merged"]);
});

test("a pull request GitHub cannot tell about keeps its pre-review until it is idle", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(16), S.head(16), HAIKU);
  settle(fake, started.agentId);
  unservePullRequest(S.ref(16));
  const before = ghCalls().length;
  assert.deepEqual(await sweepPrereviews(fake.paseo), []);
  assert.ok(
    ghCalls().slice(before).some((entry) => entry.kind === "unexpected"),
    "the state was asked, and GitHub could not answer",
  );
  age(fake, started, PREREVIEW_IDLE_DAYS + 1);
  assert.deepEqual((await sweepPrereviews(fake.paseo)).map(({ reason }) => reason), ["idle"]);
  servePullRequest(S.pullRequest(16));
});

test("a stack pre-review stays while a layer is open, and goes once every layer is merged", async () => {
  const fake = paseoFor(U);
  const started = await startStackPrereview(fake.paseo, U.ref(31), U.head(31), HAIKU, [31, 32]);
  settle(fake, started.agentId);
  merged(U, 31);
  assert.deepEqual(await sweepPrereviews(fake.paseo), [], "the upper layer is still open");
  merged(U, 32);
  const swept = await sweepPrereviews(fake.paseo);
  assert.deepEqual(swept.map(({ numbers, reason }) => ({ numbers, reason })), [{ numbers: [31, 32], reason: "merged" }]);
  assert.deepEqual((await lastCleanup()).numbers, [31, 32]);
  serveStack(U);
});

test("workspaces that are not pre-reviews are never touched", async () => {
  const fake = paseoFor(S);
  const projectId = `project-${S.repo}`;
  fake.workspaces.set("plain", { id: "plain", projectId, directory: "/nowhere", metadata: {}, background: false, archived: false });
  fake.workspaces.set("other", { id: "other", projectId, directory: "/nowhere", metadata: { "pr-review.pr": { note: "not a run" } }, background: true, archived: false });
  const started = await startPrereview(fake.paseo, S.ref(12), S.head(12), HAIKU);
  settle(fake, started.agentId);
  merged(S, 12);
  assert.deepEqual((await sweepPrereviews(fake.paseo)).map(({ workspaceId }) => workspaceId), [started.workspaceId]);
  assert.deepEqual(fake.live().map((workspace) => workspace.id).sort(), ["other", "plain"]);
  servePullRequest(S.pullRequest(12));
});

test("an agent that cannot be read keeps an idle run, but not one whose pull request is merged", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(11), S.head(11), HAIKU);
  age(fake, started, PREREVIEW_IDLE_DAYS + 1);
  fake.agents.delete(started.agentId);
  assert.deepEqual(await sweepPrereviews(fake.paseo), [], "the last message it got is not known");
  merged(S, 11);
  assert.deepEqual((await sweepPrereviews(fake.paseo)).map(({ reason }) => reason), ["merged"]);
  assert.equal(fake.live().length, 0);
  servePullRequest(S.pullRequest(11));
});

test("片付ける logs a manual cleanup", async () => {
  const fake = paseoFor(S);
  const started = await startPrereview(fake.paseo, S.ref(13), S.head(13), HAIKU);
  await archivePrereview(fake.paseo, S.ref(13));
  assert.equal(fake.live().length, 0);
  const logged = await lastCleanup();
  assert.equal(logged.reason, "manual");
  assert.deepEqual(logged.numbers, [13]);
  assert.equal(logged.startedAt, fake.workspaces.get(started.workspaceId).metadata["pr-review.pr"].startedAt);
});

test("a run that another took the place of before its turn stays: the new one is not cleaned up in its stead", async () => {
  const fake = paseoFor(S);
  servePullRequest(S.pullRequest(14));
  await startPrereview(fake.paseo, S.ref(14), S.head(14), HAIKU);
  const [stale] = await prereviewRuns(fake.paseo);
  await archivePrereview(fake.paseo, S.ref(14));
  const fresh = await startPrereview(fake.paseo, S.ref(14), S.head(14), HAIKU);
  const due = await archiveRun(fake.paseo, stale, async ({ run }) => ({ reason: "idle", lastUsedAt: run.startedAt }));
  assert.equal(due, null);
  assert.deepEqual(fake.live().map((workspace) => workspace.id), [fresh.workspaceId]);
  await archivePrereview(fake.paseo, S.ref(14));
});

test("a pre-review on an enterprise's host keeps to it: what it reads, its notice, its review and its cleanup", async () => {
  const fake = paseoFor(E);
  const started = await startPrereview(fake.paseo, E.ref(11), E.head(11), HAIKU);
  assert.match(fake.agents.get(started.agentId).prompt, /pull request acme\.ghe\.com\/example\/sweep-single#11 /);
  const files = await call(fake, started.agentId, "pr_review_files", {});
  assert.match(files.text, /src\/there\.ts/);
  assert.doesNotMatch(files.text, /src\/file11\.ts/);
  await call(fake, started.agentId, "pr_review_submit", { summary: "Here.", suggestions: [] });
  assert.deepEqual(fake.notifications[0].open.params, { host: ENTERPRISE, owner: E.owner, repo: E.repo, number: "11" });
  assert.deepEqual((await readReviews(E.ref(11))).map((review) => review.summary), ["Here."]);
  assert.deepEqual(await readReviews(S.ref(11)), [], "the pull request of the same number on github.com has none");
  const status = prereviewStatusSchema.parse(await prereviewStatus(fake.paseo, E.ref(11)));
  assert.deepEqual([status.cloned, status.run?.result?.summary], [true, "Here."]);
  settle(fake, started.agentId);
  merged(S, 11);
  assert.deepEqual(await sweepPrereviews(fake.paseo), [], "that one is merged, not this one");
  servePullRequest(S.pullRequest(11));
  merged(E, 11);
  assert.deepEqual((await sweepPrereviews(fake.paseo)).map(({ reason }) => reason), ["merged"]);
  assert.equal((await lastCleanup()).host, ENTERPRISE);
  serveStack(E);
});

test("the pre-reviews of a repository that moved to an enterprise's host still show, go on answering, and go", async (t) => {
  const fake = paseoFor(S);
  const byHand = await startPrereview(fake.paseo, S.ref(17), S.head(17), HAIKU);
  const swept = await startPrereview(fake.paseo, S.ref(18), S.head(18), HAIKU);
  settle(fake, byHand.agentId);
  settle(fake, swept.agentId);
  // As a run of before pull requests had a host.
  for (const { workspaceId } of [byHand, swept]) delete fake.workspaces.get(workspaceId).metadata["pr-review.pr"].host;
  const point = (host) => {
    git(S.clone, "remote", "set-url", "github", remoteUrlOf({ ...S, host }));
    forgetClones();
  };
  point(ENTERPRISE);
  t.after(() => point("github.com"));

  const left = prereviewStatusSchema.parse(await prereviewStatus(fake.paseo, S.ref(17)));
  assert.deepEqual([left.cloned, left.run?.workspaceId], [false, byHand.workspaceId]);
  const there = prereviewStatusSchema.parse(await prereviewStatus(fake.paseo, { ...S.ref(17), host: ENTERPRISE }));
  assert.deepEqual([there.cloned, there.run], [true, null], "the new host's pull request of that number is another one");
  assert.deepEqual(await askPrereview(fake.paseo, S.ref(17), S.head(17), "この行の意味は？", HAIKU), { agentId: byHand.agentId, started: false });
  settle(fake, byHand.agentId);
  await assert.rejects(startPrereview(fake.paseo, S.ref(19), S.head(19), HAIKU), /clone されていません/);

  await archivePrereview(fake.paseo, S.ref(17));
  assert.deepEqual(fake.live().map(({ id }) => id), [swept.workspaceId]);
  assert.deepEqual([(await lastCleanup()).host, (await lastCleanup()).numbers], ["github.com", [17]]);
  merged(S, 18);
  assert.deepEqual((await sweepPrereviews(fake.paseo)).map(({ numbers, reason }) => [numbers, reason]), [[[18], "merged"]]);
  assert.equal(fake.live().length, 0);
  assert.equal(branchLeft(S, S.branchOf(18)), false);
  servePullRequest(S.pullRequest(18));
});
