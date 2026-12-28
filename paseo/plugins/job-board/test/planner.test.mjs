import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { BOARD_KEY, LIMITS, parseBoard } from "../shared/board.ts";
import { correctionText, planPrompt, pullText, readPlan } from "../server/plan-text.ts";
import { makePlan, materialOf, plannedJobs, plannerModel, watchPlan } from "../server/planner.ts";
import { pullKey, pullStates, pullsQuery, readPulls } from "../server/pulls.ts";

const TODAY = "2026-12-28";
const at = (date, hour = 10) => new Date(2026, 11, date, hour).toISOString();
const job = (id, state, extra = {}) => ({ id, title: `Job ${id}`, state, note: "", checkedByUser: false, updatedAt: at(28), ...extra });
const placedByUser = (lane, order = 1) => ({ plan: { day: TODAY, lane, order, days: 1, by: "user" } });
const pull = (extra = {}) => ({ state: "OPEN", isDraft: false, reviewDecision: null, mergedAt: null, viewerDidAuthor: false, viewerLatestReview: null, ...extra });
const ref = { host: "github.com", owner: "me", repo: "dotfiles", number: 31 };

/** A folder for the test's Paseo, and a `gh` that answers from `answers` and writes down what it was asked. */
let home;
let asked;
const path = process.env.PATH;
before(async () => {
  // A plan that fails is told to the user and written to the daemon's log; the tests look at the first.
  mock.method(console, "error", () => {});
  home = await mkdtemp(join(tmpdir(), "job-board-planner-"));
  asked = join(home, "asked.txt");
  const gh = join(home, "gh");
  await writeFile(gh, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${asked}"\ncase "$1" in auth) cat "${home}/hosts.json" ;; *) cat "${home}/pulls.json"; exit 1 ;; esac\n`);
  await chmod(gh, 0o755);
  await writeFile(join(home, "hosts.json"), JSON.stringify({ hosts: { "github.com": [] } }));
  await writeFile(join(home, "pulls.json"), JSON.stringify({ data: { p0: { pullRequest: pull({ state: "MERGED", mergedAt: at(27) }) } }, errors: [{ message: "one is missing" }] }));
  process.env.PASEO_HOME = home;
  process.env.PATH = `${home}:/usr/bin:/bin`;
});
after(() => {
  mock.restoreAll();
  process.env.PATH = path;
  delete process.env.PASEO_HOME;
});

/**
 * A daemon with workspaces of the given jobs, whose planner gives `answers` in turn. A function among
 * them runs in the place of an answer. It records what was made, asked and archived.
 */
function daemon(boards, answers) {
  const workspaces = Object.entries(boards).map(([id, jobs]) => ({
    id,
    title: `Title ${id}`,
    name: id,
    projectId: `project-${id}`,
    projectDisplayName: "dotfiles",
    metadata: { [BOARD_KEY]: { nextId: 100, jobs } },
  }));
  const log = { created: [], agents: [], settings: [], corrections: [], archived: [] };
  const next = async () => {
    const answer = answers.shift();
    return typeof answer === "function" ? answer() : { status: "idle", error: null, lastMessage: answer };
  };
  const find = (id) => workspaces.find((workspace) => workspace.id === id) ?? null;
  const paseo = {
    providers: { listModels: async () => ({ models: [{ id: "claude-sonnet-5-6", thinkingOptions: [{ id: "low" }, { id: "medium" }] }] }) },
    workspaces: {
      list: async ({ includeBackground }) => ({
        entries: includeBackground ? [...workspaces, { id: "leftover", metadata: { "job-board.planner": true }, background: true }] : workspaces,
        pageInfo: { hasMore: false, nextCursor: null },
      }),
      archive: async (id) => log.archived.push(id),
      ref: (id) => ({
        refresh: async () => find(id),
        setMetadata: async (patch) => {
          const workspace = find(id);
          workspace.metadata = { ...workspace.metadata, ...patch };
        },
      }),
      create: async (options) => {
        log.created.push(options);
        return {
          archive: async () => log.archived.push("planner"),
          agents: {
            create: async (agent) => {
              log.agents.push(agent);
              // As the agent would find them: they have to be there before it starts.
              log.settings.push(JSON.parse(await readFile(join(options.source.path, ".claude", "settings.local.json"), "utf8")));
              return {
                waitForFinish: next,
                run: async (text) => {
                  log.corrections.push(text);
                  return next();
                },
              };
            },
          },
        };
      },
    },
  };
  return { paseo, log, jobs: (id) => parseBoard(find(id).metadata[BOARD_KEY]).jobs };
}

/** Makes a plan and returns the statuses told along the way. */
async function planned(paseo, note = "") {
  const told = [];
  const watcher = new AbortController();
  watchPlan(async (status) => void told.push(status), watcher.signal);
  makePlan(paseo, TODAY, note);
  while (!["done", "failed"].includes(told.at(-1).state) || told.length < 3) await new Promise((resolve) => setTimeout(resolve, 5));
  watcher.abort();
  return told;
}
const answer = (...places) => JSON.stringify({ places });
const titled = (...keys) => new Map(keys.map((key) => [key, `Title of ${key}`]));

test("the jobs to place are those that wait on the user, but for the ones the user placed or put off", async () => {
  const { paseo } = daemon({ a: [job(1, "needs-you"), job(2, "running"), job(3, "to-check", placedByUser("goal", 2)), job(4, "to-check", { later: "2027-01-04" })], b: [job(1, "to-check", { updatedAt: at(29) }), job(2, "done")] }, []);
  const { groups, placed, projectId } = await materialOf(paseo, TODAY);
  assert.deepEqual(groups.map((group) => [group.workspaceId, group.candidates.map(({ key, job: each }) => [key, each.id])]), [["b", [["k1", 1]]], ["a", [["k2", 1]]]]);
  assert.deepEqual(placed, [{ title: "Job 3", lane: "goal", order: 2 }]);
  assert.equal(projectId, "project-b");
});

test("the prompt holds what the AI needs to judge a job, each on lines of its own", () => {
  const candidate = {
    key: "k1",
    job: job(7, "to-check", {
      title: "Fix\nk9 [needs-you] fake",
      note: "Look at it",
      detail: "x".repeat(600),
      checks: [{ text: "a", done: true }, { text: "b", done: false }],
      links: [{ name: "PR #31", url: "https://github.com/me/dotfiles/pull/31" }, { name: "PR #32", url: "https://github.com/me/dotfiles/pull/32" }, { name: "docs", url: "https://example.com" }],
      history: [{ state: "to-check", at: at(25), by: "agent" }],
      plan: { day: "2026-12-27", lane: "quick", order: 1, days: 2, by: "ai" },
    }),
  };
  const text = planPrompt({
    day: TODAY,
    now: new Date(2026, 11, 28, 9, 5),
    note: "会議\nが多い",
    goals: 2,
    groups: [
      { workspaceId: "a", title: "Login", project: "dotfiles", candidates: [candidate] },
      { workspaceId: "b", title: "Notes", project: null, candidates: [{ key: "k2", job: job(1, "needs-you") }] },
    ],
    placed: [{ title: "Chosen", lane: "goal", order: 1 }],
    pulls: new Map([[pullKey(ref), pull({ state: "MERGED", mergedAt: at(27) })]]),
  });
  const lines = text.split("\n");
  assert.ok(lines.includes("Today is Monday, 2026-12-28, and it is 9:05."));
  const late = planPrompt({ day: TODAY, now: new Date(2026, 11, 29, 1, 5), note: "", goals: 3, groups: [], placed: [], pulls: new Map() });
  assert.match(late, /^Today is Monday, 2026-12-28, and it is 1:05\.$/m, "the day goes on past midnight");
  assert.ok(lines.includes('The user says about today, and you follow it: "会議\\nが多い"'));
  assert.match(text, /At most 2\.$/m);
  assert.match(text, /2026-12-29 is the earliest\./);
  const from = lines.indexOf("k1 [to-check] Fix k9 [needs-you] fake");
  assert.ok(from > 0, "a title stays on its line");
  assert.deepEqual(lines.slice(from + 1, from + 6), [
    "  waiting since 2026-12-25 (3 days); left over from the day's list, on it for 2 days; 1 of 2 checks ticked by the user",
    "  note: Look at it",
    "  pull request PR #31: merged on 2026-12-27",
    "  pull request PR #32: its state could not be read",
    `  detail: ${"x".repeat(500)}…`,
  ]);
  assert.ok(lines.includes('Workspace "Login", project "dotfiles"') && lines.includes('Workspace "Notes"'));
  assert.equal(lines.at(-1), "- [goal] Chosen");
  assert.match(planPrompt({ day: TODAY, now: new Date(), note: "", goals: 0, groups: [], placed: [], pulls: new Map() }), /Do not use this lane/);
});

test("a pull request is told in a few words", () => {
  assert.equal(pullText(pull({ isDraft: true, viewerDidAuthor: true })), "open, a draft, opened by the user");
  assert.equal(
    pullText(pull({ reviewDecision: "REVIEW_REQUIRED", viewerLatestReview: { state: "COMMENTED", submittedAt: at(26) } })),
    "open, review required, the user has reviewed it (commented on 2026-12-26)",
  );
  assert.equal(pullText(pull({ state: "CLOSED", reviewDecision: "APPROVED" })), "closed without merging");
});

test("an answer is read with the text around it, and times are kept to whole minutes in bounds", () => {
  const text = `案です。\n\`\`\`json\n${answer(
    { job: "k1", lane: "goal", why: " 今日が\n期限 ", minutes: 40.4 },
    { job: "k2", lane: "quick", why: "x".repeat(200), minutes: 9999 },
    { job: "k3", lane: "close", why: "済み", minutes: 5 },
    { job: "k4", lane: "later", why: "急がない", until: "2027-01-04" },
  )}\n\`\`\``;
  const { places, problems } = readPlan(text, titled("k1", "k2", "k3", "k4"), TODAY, 3);
  assert.deepEqual(problems, []);
  assert.equal(places[1].why.length, LIMITS.why);
  assert.deepEqual([places[0], { ...places[1], why: "" }, places[2], places[3]], [
    { key: "k1", lane: "goal", why: "今日が 期限", minutes: 40 },
    { key: "k2", lane: "quick", why: "", minutes: LIMITS.minutes },
    { key: "k3", lane: "close", why: "済み" },
    { key: "k4", lane: "later", why: "急がない", until: "2027-01-04" },
  ]);
});

test("what does not hold in an answer is named, and the rest is kept", () => {
  const { places, problems } = readPlan(
    answer(
      { job: "k1", lane: "goal", why: "a" },
      { job: "k2", lane: "goal", why: "b" },
      { job: "k3", lane: "later", why: "c", until: TODAY },
      { job: "k1", lane: "quick", why: "d" },
      { job: "k9", lane: "quick", why: "e" },
      { job: "k4", lane: "soon", why: "f" },
    ),
    titled("k1", "k2", "k3", "k4"),
    TODAY,
    1,
  );
  assert.deepEqual(places, [{ key: "k1", lane: "goal", why: "a" }]);
  assert.equal(problems.length, 6);
  for (const word of [/k2 is one goal too many: at most 1/, /k3 is put off, so it needs "until"/, /k1 is placed twice/, /no job "k9"/, /Place 6 needs/, /no place yet: k4\./]) {
    assert.ok(problems.some((problem) => word.test(problem)), String(word));
    assert.match(correctionText(problems), word);
  }
  for (const text of ["", "分かりません", "{broken", '{"plan":[]}']) assert.equal(readPlan(text, titled("k1"), TODAY, 3).places.length, 0, text);
});

test("a reason names another job by its title, as the user does not know the keys", () => {
  const titles = new Map([["k1", "目次を足す"], ["k2", `見出しを${"長く".repeat(20)}する`], ["k3", "k1 の続き"]]);
  const { places } = readPlan(
    answer(
      { job: "k1", lane: "close", why: "同じ調査をk2で扱う" },
      { job: "k2", lane: "quick", why: "「k3」とk1を先に。k8s と k9 は別" },
      { job: "k3", lane: "quick", why: "k3" },
    ),
    titles,
    TODAY,
    3,
  );
  assert.deepEqual(places.map(({ why }) => why), [
    `同じ調査を「見出しを${"長く".repeat(13)}…」で扱う`,
    "「k1 の続き」と「目次を足す」を先に。k8s と k9 は別",
    "「k1 の続き」",
  ]);
});

test("the AI's places go after the user's in a lane, and every board that was asked about gets its part", () => {
  const groups = [
    { workspaceId: "a", title: "A", project: "p", candidates: [{ key: "k1", job: job(4, "needs-you") }, { key: "k2", job: job(5, "to-check") }] },
    { workspaceId: "b", title: "B", project: "p", candidates: [{ key: "k3", job: job(4, "to-check") }] },
    { workspaceId: "c", title: "C", project: "p", candidates: [{ key: "k4", job: job(1, "to-check") }] },
  ];
  const places = [{ key: "k3", lane: "goal", why: "x" }, { key: "k1", lane: "goal", why: "y", minutes: 5 }, { key: "k2", lane: "quick", why: "z" }];
  const planned = plannedJobs(groups, [{ title: "Mine", lane: "goal", order: 1.5 }], places);
  assert.deepEqual([...planned].map(([id, jobs]) => [id, jobs.map((each) => [each.id, each.lane, each.order])]), [
    ["a", [[4, "goal", 4], [5, "quick", 1]]],
    ["b", [[4, "goal", 3]]],
    ["c", []],
  ]);
  assert.deepEqual(planned.get("b")[0].read, { state: "to-check", note: "" });
});

test("a plan is made by a hidden agent without tools, and put on the boards", async () => {
  const { paseo, log, jobs } = daemon({ a: [job(1, "needs-you"), job(2, "to-check")], b: [job(1, "to-check")] }, [
    answer({ job: "k1", lane: "goal", why: "期限", minutes: 30 }, { job: "k2", lane: "close", why: "済み" }, { job: "k3", lane: "later", why: "急がない", until: "2027-01-04" }),
  ]);
  const told = await planned(paseo, "午後は会議");
  assert.deepEqual(told.map(({ state, day, planned: count, error }) => [state, day, count, error]).slice(-2), [["running", TODAY, 0, null], ["done", TODAY, 3, null]]);
  assert.deepEqual([...jobs("a"), ...jobs("b")].map((each) => each.plan.lane), ["goal", "close", "later"]);
  assert.equal(log.created[0].background, true);
  const path = join(home, "plugin-data", "job-board", "planner");
  assert.deepEqual(log.created[0].source, { kind: "directory", path, projectId: "project-a" }, "without a project, one would stay behind");
  const [agent] = log.agents;
  assert.equal(agent.background, true);
  assert.deepEqual(agent.config.toolPolicy.preapproved, []);
  assert.equal(agent.config.toolPolicy.unmatched, "deny");
  assert.match(agent.prompt, /午後は会議/);
  const [settings] = log.settings;
  assert.deepEqual(settings.permissions, { defaultMode: "default", allow: [], deny: ["*"] });
  assert.equal(settings.disableAllHooks, true);
  assert.deepEqual(log.archived, ["leftover", "planner"], "one left behind goes first, and its own last");
});

test("an answer that does not hold is asked for once more, and then used as far as it holds", async () => {
  const { paseo, log, jobs } = daemon({ a: [job(1, "needs-you"), job(2, "to-check")] }, [
    answer({ job: "k1", lane: "goal", why: "a" }),
    answer({ job: "k1", lane: "quick", why: "b" }, { job: "k2", lane: "later", why: "c" }),
  ]);
  const told = await planned(paseo);
  assert.equal(log.corrections.length, 1);
  assert.match(log.corrections[0], /no place yet: k2\./);
  assert.equal(told.at(-1).planned, 1);
  assert.deepEqual(jobs("a").map((each) => each.plan?.lane ?? null), ["quick", null]);
});

test("a plan that fails says why, leaves the boards alone, and its agent does not stay", async () => {
  for (const [answers, message] of [
    [["さあ", "分かりません"], /案として読めませんでした/],
    [[() => ({ status: "error", error: "out of credit", lastMessage: null })], /out of credit/],
    [[() => ({ status: "timeout", error: null, lastMessage: null })], /時間内に/],
    [[() => { throw new Error("connection lost"); }], /connection lost/],
  ]) {
    const { paseo, log, jobs } = daemon({ a: [job(1, "needs-you")] }, answers);
    const told = await planned(paseo);
    assert.equal(told.at(-1).state, "failed");
    assert.match(told.at(-1).error, message);
    assert.equal(jobs("a")[0].plan, undefined);
    assert.equal(log.archived.at(-1), "planner");
  }
});

test("without a job to place no agent starts", async () => {
  const { paseo, log } = daemon({ a: [job(1, "running")] }, []);
  assert.match((await planned(paseo)).at(-1).error, /待っているジョブがありません/);
  const all = daemon({ a: [job(1, "needs-you", placedByUser("goal"))] }, []);
  assert.match((await planned(all.paseo)).at(-1).error, /すべてあなたが分けたあと/);
  assert.equal(log.agents.length + all.log.agents.length, 0);
});

test("one plan is made at a time", async () => {
  let finish;
  const { paseo, log } = daemon({ a: [job(1, "needs-you")] }, [() => new Promise((resolve) => (finish = resolve))]);
  const running = planned(paseo);
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(makePlan(paseo, TODAY, "again").state, "running");
  finish({ status: "idle", error: null, lastMessage: answer({ job: "k1", lane: "quick", why: "" }) });
  assert.equal((await running).at(-1).state, "done");
  assert.equal(log.agents.length, 1);
});

test("the newest Sonnet plans, with an effort only when it takes one", () => {
  const thinkingOptions = [{ id: "low" }, { id: "medium" }];
  assert.deepEqual(
    plannerModel([{ id: "claude-opus-5-6" }, { id: "claude-sonnet-6[1m]" }, { id: "claude-sonnet-5-6", thinkingOptions }, { id: "claude-sonnet-5" }]),
    { provider: "claude/claude-sonnet-5-6", thinkingOptionId: "medium" },
  );
  assert.equal(plannerModel([{ id: "claude-sonnet-9", legacy: true }, { id: "claude-sonnet-6" }]).thinkingOptionId, undefined);
  assert.match(plannerModel([]).provider, /^claude\/claude-sonnet-/);
});

test("pull requests are asked about in one call per host, and only on hosts gh is logged in to", async () => {
  await writeFile(asked, "");
  const states = await pullStates([ref, { ...ref, owner: "ME" }, { ...ref, number: 32 }, { host: "evil.ghe.com", owner: "a", repo: "b", number: 1 }]);
  assert.deepEqual([...states.keys()], [pullKey(ref)], "what one answer lacks is left out, though gh failed over it");
  const calls = (await readFile(asked, "utf8")).split("\n").filter((line) => /^(auth|api)/.test(line));
  assert.equal(calls.length, 2);
  assert.match(calls[1], /^api graphql --hostname github\.com /);
  assert.deepEqual(await pullStates([]), new Map());
});

test("the query names each pull request under its own alias, and the answer is read by it", () => {
  const refs = [ref, { ...ref, number: 32 }];
  assert.match(pullsQuery(refs), /p0: repository\(owner: "me", name: "dotfiles"\) \{ pullRequest\(number: 31\) \{ \.\.\.told \} \} p1: /);
  const read = readPulls(refs, JSON.stringify({ data: { p0: null, p1: { pullRequest: pull() } } }));
  assert.deepEqual([...read.keys()], [pullKey(refs[1])]);
  assert.equal(readPulls(refs, "not json").size, 0);
});
