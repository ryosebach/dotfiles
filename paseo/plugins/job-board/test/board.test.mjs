import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_BOARD, parseBoard, tickedByUser } from "../shared/board.ts";
import { linkTarget } from "../shared/links.ts";

/** A board as the plugin saved it before jobs had details, checklists, links and history. */
const savedBefore = {
  nextId: 4,
  jobs: [
    { id: 1, title: "Fix the login screen", state: "running", note: "", checkedByUser: false, updatedAt: "2026-12-20T01:00:00.000Z" },
    { id: 2, title: "Write the README", state: "done", note: "merged", checkedByUser: true, updatedAt: "2026-12-21T02:00:00.000Z" },
    { id: 3, title: "Choose a name", state: "needs-you", note: "A or B?", checkedByUser: false, updatedAt: "2026-12-22T03:00:00.000Z" },
  ],
};

test("a board saved before the new fields reads as it was", () => {
  assert.deepEqual(parseBoard(structuredClone(savedBefore)), savedBefore);
});

test("a board with the new fields reads them", () => {
  const job = {
    ...savedBefore.jobs[0],
    detail: "## Plan\n- one",
    checks: [{ text: "Logs in", done: true }],
    links: [{ name: "PR #31", url: "https://github.com/me/dotfiles/pull/31" }],
    agent: { id: "agent-1", title: "Login fix" },
    history: [{ state: "running", at: "2026-12-20T01:00:00.000Z", by: "agent-1" }],
    plan: { day: "2026-12-20", lane: "later", order: 1.5, days: 2, by: "ai", minutes: 5, why: "waits", until: "2026-12-22", moved: true },
    later: "2026-12-22",
  };
  const board = { nextId: 2, jobs: [job] };
  assert.deepEqual(parseBoard(structuredClone(board)), board);
});

test("a new field that does not fit is left out, and the board stays", () => {
  const board = parseBoard({
    nextId: 2,
    jobs: [
      {
        ...savedBefore.jobs[0],
        detail: 5,
        checks: [{ text: "kept", done: false }, { text: 1 }, "loose"],
        links: "not a list",
        agent: { title: "no id" },
        history: [{ state: "lost", at: "x", by: null }, { state: "done", at: "y", by: null }],
        plan: { day: "today", lane: "goal", order: 1, days: 1, by: "ai" },
        later: "2026-13-01",
      },
    ],
  });
  assert.equal(board.jobs.length, 1);
  const [job] = board.jobs;
  assert.equal(job.title, "Fix the login screen");
  assert.equal(job.detail, undefined);
  assert.deepEqual(job.checks, [{ text: "kept", done: false }]);
  assert.equal(job.links, undefined);
  assert.equal(job.agent, undefined);
  assert.deepEqual(job.history, [{ state: "done", at: "y", by: null }]);
  assert.equal(job.plan, undefined);
  assert.equal(job.later, undefined);
});

test("a board whose old fields do not fit reads as empty, as before", () => {
  assert.deepEqual(parseBoard({ nextId: 2, jobs: [{ ...savedBefore.jobs[0], state: "lost" }] }), EMPTY_BOARD);
  assert.deepEqual(parseBoard(null), EMPTY_BOARD);
});

test("a link opens a web page over http(s), or a Paseo agent or workspace", () => {
  assert.deepEqual(linkTarget(" https://GitHub.com/me/dotfiles/pull/31#top "), {
    kind: "web",
    url: "https://GitHub.com/me/dotfiles/pull/31#top",
    host: "github.com",
  });
  assert.deepEqual(linkTarget("http://localhost:8081/"), { kind: "web", url: "http://localhost:8081/", host: "localhost" });
  assert.deepEqual(linkTarget("https://ja.wikipedia.org/wiki/日本"), { kind: "web", url: "https://ja.wikipedia.org/wiki/日本", host: "ja.wikipedia.org" });
  assert.deepEqual(linkTarget("agent:0a1b2c3d-1111-4222-8333-944455556666"), { kind: "agent", id: "0a1b2c3d-1111-4222-8333-944455556666" });
  assert.deepEqual(linkTarget("workspace:wks_0123456789abcdef"), { kind: "workspace", id: "wks_0123456789abcdef" });
});

test("a link to anything else is refused", () => {
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "paseo://agent/x",
    "mailto:a@b.co",
    "//example.com",
    "example.com",
    "https://github.com@evil.example/",
    "https://user:pass@example.com/",
    "https://ex\u0430mple.com/",
    "https://example.com/a b",
    "https://example.com/\u202Egnp.exe",
    "agent:",
    "agent:a/b",
    "workspace:../x",
  ]) {
    assert.equal(linkTarget(url), null, url);
  }
});

test("a history entry records that the user put the job back, and a bad mark on it is left out", () => {
  const job = { ...savedBefore.jobs[0], history: [{ state: "to-check", at: "x", by: null, undone: true }, { state: "to-check", at: "y", by: null, undone: 1 }] };
  const [read] = parseBoard({ nextId: 2, jobs: [job] }).jobs;
  assert.deepEqual(read.history[0], { state: "to-check", at: "x", by: null, undone: true });
  assert.deepEqual(JSON.parse(JSON.stringify(read.history[1])), { state: "to-check", at: "y", by: null });
});

test("only a job the user ticked done can be put back by the user", () => {
  assert.deepEqual(savedBefore.jobs.map(tickedByUser), [false, true, false]);
  assert.equal(tickedByUser({ state: "done", checkedByUser: false }), false, "an agent's done job is the agent's");
  assert.equal(tickedByUser({ state: "running", checkedByUser: true }), false, "a job that is not done has no tick to take back");
});

test("a history entry records a reply from the user, and a bad mark on it is left out", () => {
  const job = { ...savedBefore.jobs[0], history: [{ state: "running", at: "x", by: null, answered: true }, { state: "running", at: "y", by: null, answered: "yes" }] };
  const [read] = parseBoard({ nextId: 2, jobs: [job] }).jobs;
  assert.deepEqual(read.history[0], { state: "running", at: "x", by: null, answered: true });
  assert.equal(read.history.length, 2, "the entry with a bad mark stays");
  assert.equal(read.history[1].answered, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(read.history[1])), { state: "running", at: "y", by: null });
});
