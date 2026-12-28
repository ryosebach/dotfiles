import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_BOARD, LIMITS } from "../shared/board.ts";
import { answerJob, answerMessage, answerTarget, applyChanges, boardBytes, boardText, checkItem, tickJobs, untickJobs } from "../server/reducer.ts";

const T1 = "2026-12-22T01:00:00.000Z";
const T2 = "2026-12-22T02:00:00.000Z";
const T3 = "2026-12-22T03:00:00.000Z";
const TODAY = "2026-12-22";
const alice = { id: "agent-a", title: "Login fix" };
const bob = { id: "agent-b", title: null };

test("a new job records the agent, its first state, and its detail, checks and links", () => {
  const board = applyChanges(
    EMPTY_BOARD,
    [
      {
        title: " Fix the login screen ",
        note: "In progress",
        detail: "  ## Plan\n- one  ",
        checks: [" Logs in ", "", "Logs in", "Saves"],
        links: [{ name: " PR #31 ", url: " https://github.com/me/dotfiles/pull/31 " }, { name: "Session", url: "agent:agent-a" }],
      },
    ],
    T1,
    alice,
  );
  assert.deepEqual(board, {
    nextId: 2,
    jobs: [
      {
        id: 1,
        title: "Fix the login screen",
        state: "running",
        note: "In progress",
        checkedByUser: false,
        updatedAt: T1,
        agent: alice,
        history: [{ state: "running", at: T1, by: "agent-a" }],
        detail: "## Plan\n- one",
        checks: [
          { text: "Logs in", done: false },
          { text: "Saves", done: false },
        ],
        links: [
          { name: "PR #31", url: "https://github.com/me/dotfiles/pull/31" },
          { name: "Session", url: "agent:agent-a" },
        ],
      },
    ],
  });
});

test("a change records the agent that made it last, and a new state in the history", () => {
  let board = applyChanges(EMPTY_BOARD, [{ title: "Job" }], T1, alice);
  board = applyChanges(board, [{ id: 1, note: "noted" }], T2, bob);
  assert.deepEqual(board.jobs[0].agent, { id: "agent-b", title: null });
  assert.equal(board.jobs[0].history.length, 1, "a change without a new state adds no history");
  board = applyChanges(board, [{ id: 1, state: "running" }], T2, bob);
  assert.equal(board.jobs[0].history.length, 1, "the same state again adds no history");
  board = applyChanges(board, [{ id: 1, state: "to-check" }], T3, alice);
  assert.deepEqual(board.jobs[0].history, [
    { state: "running", at: T1, by: "agent-a" },
    { state: "to-check", at: T3, by: "agent-a" },
  ]);
});

test("the history keeps the latest state changes", () => {
  let board = applyChanges(EMPTY_BOARD, [{ title: "Job" }], T1, alice);
  const states = ["to-check", "running", "needs-you", "running", "parked", "running"];
  for (const state of states) board = applyChanges(board, [{ id: 1, state }], T2, alice);
  assert.deepEqual(
    board.jobs[0].history.map((entry) => entry.state),
    states.slice(-LIMITS.history),
  );
});

test("an agent's long title is cut, and a blank one is recorded as none", () => {
  const long = applyChanges(EMPTY_BOARD, [{ title: "Job" }], T1, { id: "a", title: "x".repeat(200) });
  assert.equal(long.jobs[0].agent.title.length, LIMITS.agentTitle);
  const blank = applyChanges(EMPTY_BOARD, [{ title: "Job" }], T1, { id: "a", title: "  " });
  assert.equal(blank.jobs[0].agent.title, null);
});

test("new checks keep the user's ticks on items whose text did not change", () => {
  let board = applyChanges(EMPTY_BOARD, [{ title: "Job", checks: ["A", "B", "C"] }], T1, alice);
  board = checkItem(board, { id: 1, index: 1, text: "B", done: true }).board;
  board = applyChanges(board, [{ id: 1, checks: ["B", "D"] }], T2, alice);
  assert.deepEqual(board.jobs[0].checks, [
    { text: "B", done: true },
    { text: "D", done: false },
  ]);
});

test("an empty value removes the detail, the checks or the links", () => {
  let board = applyChanges(
    EMPTY_BOARD,
    [{ title: "Job", detail: "text", checks: ["A"], links: [{ name: "a", url: "https://example.com" }] }],
    T1,
    alice,
  );
  board = applyChanges(board, [{ id: 1, detail: " ", checks: [], links: [] }], T2, alice);
  assert.equal("detail" in board.jobs[0], false);
  assert.equal("checks" in board.jobs[0], false);
  assert.equal("links" in board.jobs[0], false);
});

test("a link the board would not open fails the call and changes nothing", () => {
  const board = applyChanges(EMPTY_BOARD, [{ title: "Job" }], T1, alice);
  const before = structuredClone(board);
  assert.throws(
    () => applyChanges(board, [{ id: 1, note: "x" }, { id: 1, links: [{ name: "Secrets", url: "file:///etc/passwd" }] }], T2, alice),
    /must be an http\(s\) URL, agent:<id> or workspace:<id>/,
  );
  assert.throws(() => applyChanges(board, [{ id: 1, links: [{ name: " ", url: "https://example.com" }] }], T2, alice), /needs a name/);
  assert.deepEqual(board, before);
});

test("ticking a job done records the user in its history", () => {
  const board = applyChanges(EMPTY_BOARD, [{ title: "Job", state: "to-check" }, { title: "Finished", state: "done" }], T1, alice);
  const { board: ticked, ticked: ids } = tickJobs(board, [1, 2, 9], T2);
  assert.deepEqual(ids, [1], "a job already done and one not on the board are not the user's to put back");
  assert.equal(ticked.jobs[0].state, "done");
  assert.equal(ticked.jobs[0].checkedByUser, true);
  assert.deepEqual(ticked.jobs[0].history.at(-1), { state: "done", at: T2, by: null });
  assert.deepEqual(ticked.jobs[0].agent, alice, "the user's tick leaves the agent as it was");
});

test("the user ticks and unticks a check, and nothing changes when the list moved on", () => {
  const board = applyChanges(EMPTY_BOARD, [{ title: "Job", checks: ["A", "B"] }], T1, alice);
  const ticked = checkItem(board, { id: 1, index: 0, text: "A", done: true });
  assert.equal(ticked.changed, true);
  assert.deepEqual(ticked.board.jobs[0].checks[0], { text: "A", done: true });
  assert.equal(ticked.board.jobs[0].updatedAt, T1, "a tick is the user's, not an update from the agent");
  const again = checkItem(ticked.board, { id: 1, index: 0, text: "A", done: true });
  assert.equal(again.changed, false);
  assert.equal(again.board, ticked.board, "an unchanged board is the same object, so the store saves nothing");
  assert.throws(() => checkItem(board, { id: 1, index: 0, text: "B", done: true }), /書き換わりました/);
  assert.throws(() => checkItem(board, { id: 1, index: 5, text: "A", done: true }), /書き換わりました/);
  assert.throws(() => checkItem(board, { id: 2, index: 0, text: "A", done: true }), /ありません/);
});

test("a board over its size drops its oldest done jobs first", () => {
  const detail = "あ".repeat(LIMITS.detail);
  let board = EMPTY_BOARD;
  // Done jobs with long details, the first the oldest.
  for (let index = 0; index < 20; index += 1) {
    const at = new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString();
    board = applyChanges(board, [{ title: `Done ${index + 1}`, state: "done", detail, checks: ["x".repeat(LIMITS.checkText)] }], at, alice);
  }
  // Open jobs that, with the done ones, go over the size.
  for (let index = 0; index < 30; index += 1) {
    board = applyChanges(board, [{ title: `Open ${index + 1}`, detail }], T1, alice);
  }
  assert.ok(boardBytes(board) <= LIMITS.boardBytes);
  const done = board.jobs.filter((job) => job.state === "done");
  assert.ok(done.length > 0 && done.length < 20, `${done.length} done jobs left`);
  assert.equal(done[0].title, `Done ${21 - done.length}`, "the oldest done jobs went");
  assert.equal(board.jobs.filter((job) => job.state !== "done").length, 30);
});

test("open jobs alone over the size fail the call", () => {
  const detail = "あ".repeat(LIMITS.detail);
  const links = Array.from({ length: LIMITS.links }, (_, index) => ({ name: "n".repeat(LIMITS.linkName), url: `https://example.com/${index}/${"p".repeat(LIMITS.linkUrl - 30)}` }));
  let board = EMPTY_BOARD;
  assert.throws(() => {
    for (let index = 0; index < LIMITS.openJobs; index += 1) {
      board = applyChanges(board, [{ title: `Open ${index + 1}`, detail, links, checks: Array.from({ length: LIMITS.checks }, (_, at) => `${at}`.repeat(LIMITS.checkText)) }], T1, alice);
    }
  }, /over its 128 KB/);
  assert.ok(boardBytes(board) <= LIMITS.boardBytes, "the board kept is the last one that fit");
});

test("the agent's text shows open jobs' checks with the user's ticks, and their links, but not their detail", () => {
  let board = applyChanges(
    EMPTY_BOARD,
    [
      {
        title: "Job",
        state: "to-check",
        note: "look",
        detail: "secret plan",
        checks: ["A", "B"],
        links: [{ name: "PR", url: "https://github.com/me/dotfiles/pull/31" }],
      },
      { title: "Other" },
    ],
    T1,
    alice,
  );
  board = checkItem(board, { id: 1, index: 1, text: "B", done: true }).board;
  assert.equal(
    boardText(board, TODAY),
    "#1 [to-check] Job (look)\n" +
      "  checks ([x] ticked by the user): [ ] A; [x] B\n" +
      "  links: PR (https://github.com/me/dotfiles/pull/31)\n" +
      "#2 [running] Other",
  );
});

test("a reply goes to the agent that last changed a job that waits on the user", () => {
  let board = applyChanges(EMPTY_BOARD, [{ title: "Choose", state: "needs-you", note: "A or B?" }], T1, alice);
  board = applyChanges(board, [{ id: 1, note: "A or B? Or C?" }], T2, bob);
  const { job, agentId } = answerTarget(board, 1);
  assert.equal(agentId, "agent-b");
  assert.equal(job.note, "A or B? Or C?");
  board = applyChanges(board, [{ id: 1, state: "to-check" }], T2, alice);
  assert.equal(answerTarget(board, 1).agentId, "agent-a", "a result to check takes a reply too");
});

test("a reply is refused for a job that is gone, does not wait on the user, or has no agent on record", () => {
  const board = applyChanges(EMPTY_BOARD, [{ title: "Work" }], T1, alice);
  assert.throws(() => answerTarget(board, 9), /ジョブ 9 はもうボードにありません/);
  assert.throws(() => answerTarget(board, 1), /もうあなたを待っていません/);
  const saved = { nextId: 2, jobs: [{ id: 1, title: "Old", state: "needs-you", note: "", checkedByUser: false, updatedAt: T1 }] };
  assert.throws(() => answerTarget(saved, 1), /担当のエージェントの記録がありません/);
});

test("the reply's message names the job and quotes its note", () => {
  assert.equal(
    answerMessage({ id: 12, title: "ログイン画面の直し", note: "A と B の\nどちらにしますか？" }, "  A で。\n理由は…  "),
    "（ジョブボードから）ジョブ 12「ログイン画面の直し」への返事です。\n> A と B の どちらにしますか？\n\nA で。\n理由は…",
  );
  assert.equal(answerMessage({ id: 3, title: "Look", note: "" }, "OK"), "（ジョブボードから）ジョブ 3「Look」への返事です。\n\nOK");
});

test("a job the user replied to goes back to running, with the reply in its history", () => {
  const board = applyChanges(EMPTY_BOARD, [{ title: "Choose", state: "needs-you" }, { title: "Other" }], T1, alice);
  const answered = answerJob(board, 1, T2);
  const [job, other] = answered.jobs;
  assert.equal(job.state, "running");
  assert.equal(job.updatedAt, T2);
  assert.deepEqual(job.history.at(-1), { state: "running", at: T2, by: null, answered: true });
  assert.deepEqual(job.agent, alice, "the reply leaves the agent in charge as it was");
  assert.equal(other, board.jobs[1], "other jobs stay as they were");
});

test("a reply changes nothing when the job moved on or went meanwhile", () => {
  let board = applyChanges(EMPTY_BOARD, [{ title: "Choose", state: "needs-you" }], T1, alice);
  board = applyChanges(board, [{ id: 1, state: "done" }], T2, alice);
  assert.equal(answerJob(board, 1, T3), board, "the same board comes back, so the store saves nothing");
  assert.equal(answerJob(board, 9, T3), board);
});

/** A board with one job per state, the user's tick on those named, at T2. */
function tickedBoard(states, ids = states.map((_, index) => index + 1)) {
  const board = applyChanges(EMPTY_BOARD, states.map((state, index) => ({ title: `Job ${index + 1}`, state })), T1, alice);
  return tickJobs(board, ids, T2).board;
}

test("a job the user ticked goes back to the state it had, with that in its history", () => {
  const board = tickedBoard(["needs-you", "to-check"]);
  const before = structuredClone(board);
  const { board: back, restored, kept } = untickJobs(board, [1], T3);
  assert.deepEqual(restored, [{ id: 1, state: "needs-you" }]);
  assert.deepEqual(kept, []);
  const [job, other] = back.jobs;
  assert.equal(job.state, "needs-you");
  assert.equal(job.checkedByUser, false);
  assert.equal(job.updatedAt, T3);
  assert.deepEqual(job.history, [
    { state: "needs-you", at: T1, by: "agent-a" },
    { state: "done", at: T2, by: null },
    { state: "needs-you", at: T3, by: null, undone: true },
  ]);
  assert.deepEqual(job.agent, alice, "the agent in charge stays, so a reply still reaches it");
  assert.equal(other, board.jobs[1], "other jobs stay as they were");
  assert.deepEqual(board, before, "the board given is left as it was");
});

test("jobs ticked at once go back at once, each to its own state", () => {
  const { board, restored, kept } = untickJobs(tickedBoard(["to-check", "needs-you", "to-check"]), [1, 2, 3, 3], T3);
  assert.deepEqual(restored, [
    { id: 1, state: "to-check" },
    { id: 2, state: "needs-you" },
    { id: 3, state: "to-check" },
  ]);
  assert.deepEqual(kept, []);
  assert.deepEqual(board.jobs.map((job) => job.state), ["to-check", "needs-you", "to-check"]);
});

test("a job an agent took up as the user ticked it goes back to being worked on", () => {
  // The user saw the job as one to check; the tick arrived after the agent had moved it on.
  const board = applyChanges(tickedBoard(["to-check"], []), [{ id: 1, state: "running" }], T2, alice);
  const { restored } = untickJobs(tickJobs(board, [1], T3).board, [1], T3);
  assert.deepEqual(restored, [{ id: 1, state: "running" }]);
});

test("a job ticked before jobs had a history goes back to be checked", () => {
  const saved = { nextId: 2, jobs: [{ id: 1, title: "Old", state: "done", note: "", checkedByUser: true, updatedAt: T1 }] };
  const { board, restored } = untickJobs(saved, [1], T3);
  assert.deepEqual(restored, [{ id: 1, state: "to-check" }]);
  assert.deepEqual(board.jobs[0].history, [{ state: "to-check", at: T3, by: null, undone: true }]);
});

test("only the user's own tick is taken back", () => {
  let board = applyChanges(EMPTY_BOARD, [{ title: "The agent's", state: "done" }, { title: "Open" }], T1, alice);
  let result = untickJobs(board, [1, 2, 9], T3);
  assert.equal(result.board, board, "the same board comes back, so the store saves nothing");
  assert.deepEqual(result.restored, []);
  assert.deepEqual(result.kept, [
    { id: 1, state: "done" },
    { id: 2, state: "running" },
    { id: 9, state: null },
  ]);
  // An agent that marks a job done again makes it the agent's.
  board = applyChanges(tickedBoard(["to-check"]), [{ id: 1, state: "done" }], T3, alice);
  result = untickJobs(board, [1], T3);
  assert.equal(result.board, board);
  assert.deepEqual(result.kept, [{ id: 1, state: "done" }]);
});

test("a job an agent changed since the tick stays, and the others go back", () => {
  const board = applyChanges(tickedBoard(["to-check", "to-check", "needs-you"]), [{ id: 2, state: "running" }], T3, bob);
  const { board: back, restored, kept } = untickJobs(board, [1, 2, 3], T3);
  assert.deepEqual(restored, [{ id: 1, state: "to-check" }, { id: 3, state: "needs-you" }]);
  assert.deepEqual(kept, [{ id: 2, state: "running" }]);
  assert.equal(back.jobs[1], board.jobs[1]);
});

test("a note an agent added since the tick does not hold the job back", () => {
  const board = applyChanges(tickedBoard(["needs-you"]), [{ id: 1, note: "merged" }], T3, bob);
  const { board: back, restored } = untickJobs(board, [1], T3);
  assert.deepEqual(restored, [{ id: 1, state: "needs-you" }]);
  assert.equal(back.jobs[0].note, "merged");
});

test("taking a tick back twice does no harm", () => {
  const { board } = untickJobs(tickedBoard(["needs-you"]), [1], T3);
  const again = untickJobs(board, [1], T3);
  assert.deepEqual(again.restored, [{ id: 1, state: "needs-you" }]);
  assert.deepEqual(again.kept, []);
  assert.equal(again.board, board, "the same board comes back, so the store saves nothing");
});

test("a job ticked and put back many times keeps its state and a short history", () => {
  let board = applyChanges(EMPTY_BOARD, [{ title: "Job", state: "needs-you" }], T1, alice);
  for (let round = 0; round < 4; round += 1) {
    board = untickJobs(tickJobs(board, [1], T2).board, [1], T3).board;
    assert.equal(board.jobs[0].state, "needs-you");
    assert.ok(board.jobs[0].history.length <= LIMITS.history);
  }
  assert.deepEqual(board.jobs[0].history.map((entry) => entry.state), ["needs-you", "done", "needs-you", "done", "needs-you"]);
});

test("a tick is not taken back when the board has no room for another open job", () => {
  let board = tickedBoard(["to-check", "to-check"]);
  const open = Array.from({ length: LIMITS.openJobs - 1 }, (_, index) => ({ title: `Open ${index + 1}` }));
  board = applyChanges(board, open, T3, alice);
  const before = structuredClone(board);
  assert.throws(() => untickJobs(board, [1, 2], T3), /未完了のジョブは 50 件まで/);
  assert.deepEqual(board, before);
  assert.deepEqual(untickJobs(board, [1], T3).restored, [{ id: 1, state: "to-check" }], "one still fits");
});

test("a job put back in a full board takes the room of the oldest done job", () => {
  let board = applyChanges(EMPTY_BOARD, [{ title: "Old", state: "done" }, { title: "Ticked", state: "to-check" }, { title: "Filler" }], T1, alice);
  board = tickJobs(board, [2], T2).board;
  // Fill the board to the byte, so that the entry the job gets in its history no longer fits.
  board.jobs[2].detail = "";
  board.jobs[2].detail = "x".repeat(LIMITS.boardBytes - boardBytes(board));
  assert.equal(boardBytes(board), LIMITS.boardBytes);
  const { board: back } = untickJobs(board, [2], T3);
  assert.deepEqual(back.jobs.map((job) => job.title), ["Ticked", "Filler"]);
  assert.ok(boardBytes(back) <= LIMITS.boardBytes);
});

test("the agent's text says that the user put a job back, until its state changes", () => {
  let { board } = untickJobs(tickedBoard(["to-check", "to-check"]), [1], T3);
  assert.equal(boardText(board, TODAY), "#1 [to-check] Job 1 [the user ticked it done, then took that back]\nDone: #2 Job 2 [ticked by the user]");
  board = applyChanges(board, [{ id: 1, note: "look again" }], T3, alice);
  assert.match(boardText(board, TODAY), /^#1 \[to-check\] Job 1 \(look again\) \[the user ticked it done, then took that back\]$/m);
  board = applyChanges(board, [{ id: 1, state: "running" }], T3, alice);
  assert.match(boardText(board, TODAY), /^#1 \[running\] Job 1 \(look again\)$/m);
});
