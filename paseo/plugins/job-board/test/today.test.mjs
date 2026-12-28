import assert from "node:assert/strict";
import { test } from "node:test";
import { createCollectionQuery } from "../node_modules/@getpaseo/plugin/dist/client/query.js";
import { BOARD_KEY } from "../shared/board.ts";
import {
  minutesText,
  nextInQueue,
  orderDown,
  orderLast,
  orderUp,
  perWorkspace,
  previousInQueue,
  progressOf,
  reasonOf,
  sectionOf,
  todayEntryOf,
  todayKeys,
  todayLists,
  workOf,
} from "../client/today-data.ts";

const TODAY = "2026-12-28";
const YESTERDAY = "2026-12-27";
/** Moments of the day, by the clock of the machine, as the user's day is told by it. */
const at = (hour, date = 28) => new Date(2026, 11, date, hour).toISOString();
const job = (id, state, extra = {}) => ({ id, title: `Job ${id}`, state, note: "", checkedByUser: false, updatedAt: at(9), ...extra });
const plan = (lane, extra = {}) => ({ day: TODAY, lane, order: 1, days: 1, by: "ai", why: "because", ...extra });
const workspace = (id, jobs) => ({ id, background: false, archivingAt: null, ref: { kind: "workspace", key: id, hostId: "h", id }, metadata: { [BOARD_KEY]: { nextId: 100, jobs } } });
const listsOf = (...workspaces) => todayLists(workspaces.flatMap((each) => todayKeys(each, TODAY)).map(todayEntryOf));
const ids = (entries) => entries.map((entry) => entry.id);

test("a job stands where the day's plan puts it, and among the unplaced ones without a plan for the day", () => {
  assert.equal(sectionOf(job(1, "needs-you"), TODAY), "open");
  for (const lane of ["goal", "quick", "close", "later"]) assert.equal(sectionOf(job(1, "to-check", { plan: plan(lane) }), TODAY), lane);
  assert.equal(sectionOf(job(1, "to-check", { plan: plan("goal", { day: YESTERDAY }) }), TODAY), "open", "yesterday's plan does not hold today");
});

test("a job the agents work on, set aside or finished is not on the day's list", () => {
  for (const state of ["running", "parked", "done"]) assert.equal(sectionOf(job(1, state, { plan: plan("goal") }), TODAY), null, state);
});

test("a proposal falls once an agent moved the job on, while a goal stays one", () => {
  assert.equal(sectionOf(job(1, "to-check", { plan: plan("close", { moved: true }) }), TODAY), "open");
  assert.equal(sectionOf(job(1, "to-check", { plan: plan("later", { moved: true }) }), TODAY), "open");
  assert.equal(sectionOf(job(1, "to-check", { plan: plan("goal", { moved: true }) }), TODAY), "goal");
});

test("the AI's reason holds for its day, until an agent moves the job on or the job waits no longer", () => {
  assert.equal(reasonOf(job(1, "to-check", { plan: plan("goal") }), TODAY), "because");
  assert.equal(reasonOf(job(1, "to-check", { plan: plan("goal", { moved: true }) }), TODAY), null);
  assert.equal(reasonOf(job(1, "to-check", { plan: plan("goal", { day: YESTERDAY }) }), TODAY), null);
  assert.equal(reasonOf(job(1, "done", { plan: plan("goal") }), TODAY), null);
  assert.equal(reasonOf(job(1, "to-check"), TODAY), null);
});

test("a job the user put off is off until its day", () => {
  const off = job(1, "needs-you", { later: "2027-01-04" });
  assert.equal(sectionOf(off, TODAY), "off");
  assert.equal(sectionOf(off, "2027-01-04"), "open");
});

test("a job the user ticked or replied to counts as handled that day only, unless it was taken back", () => {
  const ticked = (hour, date) => [{ state: "to-check", at: at(1), by: "agent" }, { state: "done", at: at(hour, date), by: null }];
  assert.equal(sectionOf(job(1, "done", { history: ticked(10) }), TODAY), "handled");
  assert.equal(sectionOf(job(1, "done", { history: ticked(3, 29) }), TODAY), "handled", "before four it is still the same day");
  assert.equal(sectionOf(job(1, "done", { history: ticked(10, 27) }), TODAY), null);
  assert.equal(sectionOf(job(1, "running", { history: [{ state: "running", at: at(10), by: null, answered: true }] }), TODAY), "handled");
  assert.equal(sectionOf(job(1, "running", { history: [{ state: "running", at: at(10), by: null, undone: true }] }), TODAY), null);
  assert.equal(sectionOf(job(1, "to-check", { history: [{ state: "running", at: at(10), by: null, answered: true }, { state: "to-check", at: at(11), by: "agent" }] }), TODAY), "open", "the agent came back with a result");
});

test("each job of the day's list comes back from its key, through the SDK's grouping", () => {
  const project = createCollectionQuery();
  const later = job(3, "to-check", { plan: plan("later", { until: "2027-01-04" }) });
  const snapshots = [workspace("w1", [job(1, "needs-you", { plan: plan("goal", { order: 1.5, minutes: 40, days: 3 }) }), job(2, "running"), later])];
  const groupBy = (each) => todayKeys(each, TODAY);
  const groups = project(snapshots, { where: () => true, groupBy });
  assert.deepEqual(groups.map((group) => todayEntryOf(group.key)), [
    { section: "goal", workspaceId: "w1", id: 1, state: "needs-you", updatedAt: at(9), order: 1.5, minutes: 40, days: 3, carried: false, until: null },
    { section: "later", workspaceId: "w1", id: 3, state: "to-check", updatedAt: at(9), order: 1, minutes: null, days: 0, carried: false, until: "2027-01-04" },
  ]);
  assert.equal(todayEntryOf("goal|w1|1"), null, "a key it did not make is no entry");
  assert.equal(todayEntryOf(JSON.stringify(["lost", "w1", 1, "needs-you", at(9), 1, null, 0, false, null])), null);
});

test("a job to put off without a day goes to the next one", () => {
  const [key] = todayKeys(workspace("w1", [job(1, "to-check", { plan: plan("later") })]), TODAY);
  assert.equal(todayEntryOf(key).until, "2026-12-29");
});

test("lanes go by their order, and unplaced jobs by what was left over, then what waits on a decision, then age", () => {
  const lists = listsOf(
    workspace("w1", [
      job(1, "to-check", { plan: plan("quick", { order: 2 }) }),
      job(2, "needs-you", { plan: plan("quick", { order: 1 }) }),
      job(3, "to-check", { updatedAt: at(5) }),
      job(4, "needs-you", { updatedAt: at(8) }),
      job(5, "to-check", { plan: plan("goal", { day: YESTERDAY, days: 1 }) }),
    ]),
    workspace("w2", [
      job(6, "to-check", { plan: plan("quick", { day: YESTERDAY, days: 4 }) }),
      job(7, "needs-you", { updatedAt: at(6) }),
      job(8, "to-check", { plan: plan("later", { day: YESTERDAY }) }),
    ]),
  );
  assert.deepEqual(ids(lists.quick), [2, 1]);
  assert.deepEqual(ids(lists.open), [6, 5, 7, 4, 3, 8]);
  assert.deepEqual(lists.open.map((entry) => entry.carried), [true, true, false, false, false, false], "a proposal nobody took is not left over");
});

test("the day's progress counts what is handled and left, and the time of the day's work", () => {
  const handled = [{ state: "done", at: at(10), by: null }];
  const lists = listsOf(
    workspace("w1", [
      job(1, "needs-you", { plan: plan("goal", { minutes: 40 }) }),
      job(2, "to-check", { plan: plan("quick") }),
      job(3, "to-check", { plan: plan("close", { minutes: 5 }) }),
      job(4, "to-check"),
      job(5, "needs-you", { later: "2027-01-04" }),
      job(6, "done", { history: handled }),
    ]),
  );
  assert.deepEqual(progressOf(lists), { handled: 1, left: 4, minutes: 40, untimed: 1 });
  assert.equal(minutesText(45), "45 分");
  assert.equal(minutesText(60), "1 時間");
  assert.equal(minutesText(145), "2 時間 25 分");
});

test("the user goes through the goals and quick ones, or the unplaced ones when there is no plan", () => {
  const planned = listsOf(workspace("w1", [job(1, "to-check", { plan: plan("quick") }), job(2, "to-check", { plan: plan("goal") }), job(3, "to-check")]));
  assert.deepEqual(ids(workOf(planned)), [2, 1]);
  assert.deepEqual(ids(workOf(listsOf(workspace("w1", [job(3, "to-check"), job(4, "to-check", { plan: plan("close") })])))), [3]);
});

test("a queue passes over jobs that no longer wait on the user, and ends after the last", () => {
  const jobs = [1, 2, 3, 4].map((id) => ({ workspaceId: "w1", id }));
  const lists = listsOf(workspace("w1", [job(1, "to-check"), job(2, "running"), job(3, "needs-you", { later: "2027-01-04" }), job(4, "needs-you", { plan: plan("goal") })]));
  const skipped = new Set(["w1:1"]);
  const next = nextInQueue({ jobs, at: 0, skipped }, lists);
  assert.deepEqual(next, { jobs, at: 3, skipped });
  assert.equal(nextInQueue(next, lists), null);
  assert.deepEqual(previousInQueue(next, lists), { jobs, at: 0, skipped }, "back over the same ones");
  assert.equal(previousInQueue({ jobs, at: 0, skipped }, lists), null);
});

test("a job moves to the end of a lane, or one up or down in it", () => {
  const lane = [1, 2, 2.5].map((order, index) => ({ id: index + 1, order }));
  assert.equal(orderLast([]), 1);
  assert.equal(orderLast(lane), 3.5);
  assert.equal(orderUp(lane, 0), null);
  assert.equal(orderUp(lane, 1), 0);
  assert.equal(orderUp(lane, 2), 1.5);
  assert.equal(orderDown(lane, 0), 2.25);
  assert.equal(orderDown(lane, 1), 3.5);
  assert.equal(orderDown(lane, 2), null);
});

test("jobs are gathered per workspace, for one call each", () => {
  const jobs = [{ workspaceId: "a", id: 1 }, { workspaceId: "b", id: 1 }, { workspaceId: "a", id: 7 }];
  assert.deepEqual(perWorkspace(jobs), [{ workspaceId: "a", ids: [1, 7] }, { workspaceId: "b", ids: [1] }]);
});
