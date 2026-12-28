import assert from "node:assert/strict";
import { test } from "node:test";
import { EMPTY_BOARD, putOff, shownState } from "../shared/board.ts";
import { answerJob, applyChanges, applyPlan, boardText, planJob, tickJobs, untickJobs } from "../server/reducer.ts";

const NOW = "2026-12-28T01:00:00.000Z";
const TODAY = "2026-12-28";
const TOMORROW = "2026-12-29";
const YESTERDAY = "2026-12-27";
const agent = { id: "agent-a", title: "Login fix" };

/** A board with a job in each of the states given, numbered from 1. */
const boardOf = (...states) => applyChanges(EMPTY_BOARD, states.map((state, index) => ({ title: `Job ${index + 1}`, state })), NOW, agent);
const jobOf = (board, id) => board.jobs.find((job) => job.id === id);
const goal = (order = 1) => ({ to: "lane", lane: "goal", order });
const quick = (order = 1) => ({ to: "lane", lane: "quick", order });
/** Puts a plan of the AI on a board that is as it was when the AI read it. */
const planned = (board, places, day) =>
  applyPlan(board, places.map((place) => ({ read: jobOf(board, place.id) ?? { state: "needs-you", note: "" }, ...place })), day);

test("the user places a job in the day's plan, and moves it to another lane", () => {
  let { board, changed } = planJob(boardOf("needs-you"), 1, TODAY, goal(2));
  assert.equal(changed, true);
  assert.deepEqual(jobOf(board, 1).plan, { day: TODAY, lane: "goal", order: 2, days: 1, by: "user" });
  board = planJob(board, 1, TODAY, quick(5)).board;
  assert.deepEqual(jobOf(board, 1).plan, { day: TODAY, lane: "quick", order: 5, days: 1, by: "user" });
  assert.equal(jobOf(board, 1).updatedAt, NOW, "moving a job is no news from its agent");
  assert.equal(jobOf(board, 1).history.length, 1);
});

test("a job the user moves keeps the AI's reason and time, but not a reason that no longer holds", () => {
  const { board } = planned(boardOf("needs-you", "to-check"), [
    { id: 1, lane: "later", order: 1, why: "can wait", until: TOMORROW },
    { id: 2, lane: "quick", order: 1, why: "one look", minutes: 5 },
  ], TODAY);
  assert.deepEqual(jobOf(planJob(board, 1, TODAY, goal()).board, 1).plan, { day: TODAY, lane: "goal", order: 1, days: 1, by: "user", why: "can wait" });
  const moved = applyChanges(board, [{ id: 2, note: "a second problem came up" }], NOW, agent);
  assert.deepEqual(jobOf(planJob(moved, 2, TODAY, goal()).board, 2).plan, { day: TODAY, lane: "goal", order: 1, days: 1, by: "user", minutes: 5 });
});

test("a job counts the days it has been on the day's list", () => {
  let board = planJob(boardOf("needs-you"), 1, YESTERDAY, goal()).board;
  board = planJob(board, 1, YESTERDAY, quick()).board;
  assert.equal(jobOf(board, 1).plan.days, 1, "moving within a day counts once");
  board = planned(board, [{ id: 1, lane: "quick", order: 1, why: "" }], TODAY).board;
  assert.equal(jobOf(board, 1).plan.days, 2);
  board = planJob(board, 1, TODAY, goal()).board;
  assert.equal(jobOf(board, 1).plan.days, 2);
  board = planJob(board, 1, "2026-12-31", goal()).board;
  assert.equal(jobOf(board, 1).plan.days, 3, "days off the list do not count");
});

test("a job taken off the day's list has no place, and taking it off again changes nothing", () => {
  const placed = planJob(boardOf("needs-you"), 1, TODAY, goal()).board;
  const out = planJob(placed, 1, TODAY, { to: "out" });
  assert.equal(out.changed, true);
  assert.equal("plan" in jobOf(out.board, 1), false);
  const again = planJob(out.board, 1, TODAY, { to: "out" });
  assert.equal(again.changed, false);
  assert.equal(again.board, out.board, "the same board, so that nothing is saved");
});

test("a job put off leaves the list until its day, and stands with those set aside", () => {
  const placed = planJob(boardOf("needs-you"), 1, TODAY, goal()).board;
  const { board } = planJob(placed, 1, TODAY, { to: "later", until: "2027-01-04" });
  const job = jobOf(board, 1);
  assert.equal(job.later, "2027-01-04");
  assert.equal("plan" in job, false);
  assert.equal(job.state, "needs-you", "for its agent, the job still waits on the user");
  assert.equal(putOff(job, TODAY), true);
  assert.equal(shownState(job, TODAY), "parked");
  assert.equal(putOff(job, "2027-01-04"), false);
  assert.equal(shownState(job, "2027-01-04"), "needs-you");
  const back = planJob(board, 1, TODAY, { to: "now" });
  assert.equal(back.changed, true);
  assert.equal("later" in jobOf(back.board, 1), false);
  assert.equal(planJob(back.board, 1, TODAY, { to: "now" }).changed, false);
  assert.throws(() => planJob(placed, 1, TODAY, { to: "later", until: TODAY }), /明日からの日付/);
});

test("placing a job for the day takes back putting it off", () => {
  const off = planJob(boardOf("needs-you"), 1, TODAY, { to: "later", until: TOMORROW }).board;
  const job = jobOf(planJob(off, 1, TODAY, goal()).board, 1);
  assert.equal("later" in job, false);
  assert.equal(job.plan.lane, "goal");
});

test("only a job that waits on the user is placed or put off", () => {
  const board = boardOf("running", "done");
  assert.throws(() => planJob(board, 1, TODAY, goal()), /もうあなたを待っていません/);
  assert.throws(() => planJob(board, 2, TODAY, { to: "later", until: TOMORROW }), /もうあなたを待っていません/);
  assert.throws(() => planJob(board, 9, TODAY, goal()), /もうボードにありません/);
});

test("news from the agent brings back a job the user had put off; the same state and note again do not", () => {
  const asking = applyChanges(EMPTY_BOARD, [{ title: "Job", state: "needs-you", note: "A or B?" }], NOW, agent);
  const off = planJob(asking, 1, TODAY, { to: "later", until: TOMORROW }).board;
  assert.equal(jobOf(applyChanges(off, [{ id: 1, state: "needs-you", note: " A or B? ", detail: "more" }], NOW, agent), 1).later, TOMORROW);
  assert.equal("later" in jobOf(applyChanges(off, [{ id: 1, note: "C?" }], NOW, agent), 1), false);
  assert.equal("later" in jobOf(applyChanges(off, [{ id: 1, state: "to-check" }], NOW, agent), 1), false);
});

test("the agent's text says until when the user put a job off, and only while it is", () => {
  const off = planJob(boardOf("needs-you"), 1, TODAY, { to: "later", until: TOMORROW }).board;
  assert.equal(boardText(off, TODAY), `#1 [needs-you] Job 1 [the user put it off until ${TOMORROW}]`);
  assert.equal(boardText(off, TOMORROW), "#1 [needs-you] Job 1");
});

test("the AI's plan places jobs that wait on the user, and no others", () => {
  const board = boardOf("needs-you", "to-check", "running", "parked", "done");
  const places = [1, 2, 3, 4, 5, 6].map((id) => ({ id, lane: "quick", order: id, why: `why ${id}`, minutes: 5 }));
  const { board: after, placed } = planned(board, places, TODAY);
  assert.equal(placed, 2);
  assert.deepEqual(after.jobs.map((job) => job.plan?.lane ?? null), ["quick", "quick", null, null, null]);
  assert.deepEqual(jobOf(after, 1).plan, { day: TODAY, lane: "quick", order: 1, days: 1, by: "ai", why: "why 1", minutes: 5 });
  assert.equal(jobOf(after, 1).updatedAt, NOW);
});

test("the AI's plan leaves alone what the user placed or put off for the day", () => {
  let board = planJob(boardOf("needs-you", "needs-you", "needs-you"), 1, TODAY, goal()).board;
  board = planJob(board, 2, TODAY, { to: "later", until: TOMORROW }).board;
  const { board: after, placed } = planned(board, [1, 2, 3].map((id) => ({ id, lane: "quick", order: id, why: "" })), TODAY);
  assert.equal(placed, 1);
  assert.equal(jobOf(after, 1), jobOf(board, 1));
  assert.equal(jobOf(after, 2), jobOf(board, 2));
  assert.equal(jobOf(after, 3).plan.lane, "quick");
  // Yesterday's choice of the user is not one for today.
  const next = planned(board, [{ id: 1, lane: "quick", order: 1, why: "" }], TOMORROW);
  assert.deepEqual(jobOf(next.board, 1).plan, { day: TOMORROW, lane: "quick", order: 1, days: 2, by: "ai", why: "" });
});

test("a new plan of the AI takes the place of its earlier one, and an empty one saves nothing", () => {
  const first = planned(boardOf("needs-you", "to-check"), [{ id: 1, lane: "goal", order: 1, why: "a" }, { id: 2, lane: "close", order: 1, why: "b" }], TODAY).board;
  const second = planned(first, [{ id: 1, lane: "later", order: 1, why: "c", until: TOMORROW }], TODAY);
  assert.deepEqual(jobOf(second.board, 1).plan, { day: TODAY, lane: "later", order: 1, days: 1, by: "ai", why: "c", until: TOMORROW });
  assert.equal("plan" in jobOf(second.board, 2), false, "a job the new plan leaves out has no place");
  const untouched = boardOf("needs-you");
  assert.equal(planned(untouched, [], TODAY).board, untouched);
});

test("a job that an agent changed while the AI was thinking is planned as one that has moved on", () => {
  const board = applyChanges(boardOf("needs-you", "to-check", "to-check"), [{ id: 2, note: "one more question" }, { id: 3, detail: "more" }], NOW, agent);
  const places = [
    { id: 1, lane: "goal", order: 1, why: "a", read: { state: "to-check", note: "" } },
    { id: 2, lane: "close", order: 1, why: "b", read: { state: "to-check", note: "" } },
    { id: 3, lane: "close", order: 2, why: "c", read: { state: "to-check", note: "" } },
  ];
  const after = applyPlan(board, places, TODAY).board;
  assert.deepEqual(after.jobs.map((job) => job.plan.moved), [true, true, undefined]);
});

test("a plan says so once an agent changed the job, while ticks and replies of the user leave it", () => {
  const { board } = planned(boardOf("needs-you"), [{ id: 1, lane: "goal", order: 1, why: "a" }], TODAY);
  assert.equal(jobOf(applyChanges(board, [{ id: 1, detail: "more" }], NOW, agent), 1).plan.moved, undefined);
  assert.equal(jobOf(applyChanges(board, [{ id: 1, state: "to-check" }], NOW, agent), 1).plan.moved, true);
  const ticked = tickJobs(board, [1], NOW).board;
  assert.equal(jobOf(untickJobs(ticked, [1], NOW).board, 1).plan.moved, undefined);
  assert.equal(jobOf(answerJob(board, 1, NOW), 1).plan.moved, undefined);
});
