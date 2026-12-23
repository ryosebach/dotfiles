import assert from "node:assert/strict";
import { test } from "node:test";
// The SDK's own workspace query, which `useJobTotals` hands `openJobKeys` to as `groupBy`.
import { createCollectionQuery } from "../node_modules/@getpaseo/plugin/dist/client/query.js";
import { BOARD_KEY } from "../shared/board.ts";
import {
  boardColumns,
  boardOf,
  byAttention,
  byState,
  entryOf,
  jobEntryGroups,
  listed,
  openJobKeys,
  projectCounts,
  shownJobs,
  totalsOf,
} from "../client/board-data.ts";

const job = (id, state, updatedAt = "2026-12-22T01:00:00.000Z") => ({ id, title: `Job ${id}`, state, note: "", checkedByUser: false, updatedAt });
const workspace = (id, jobs, extra = {}) => ({
  id,
  hostId: "host",
  ref: { kind: "workspace", key: `host:${id}`, hostId: "host", id },
  background: false,
  archivingAt: null,
  metadata: jobs === null ? {} : { [BOARD_KEY]: { nextId: 100, jobs } },
  ...extra,
});

test("the overview shows the jobs that wait on the user, or every open job", () => {
  const board = boardOf({ nextId: 6, jobs: [job(1, "running"), job(2, "needs-you"), job(3, "to-check"), job(4, "parked"), job(5, "done")] });
  assert.deepEqual(shownJobs(board, "waiting").map((item) => item.id), [2, 3]);
  assert.deepEqual(shownJobs(board, "all").map((item) => item.id), [1, 2, 3, 4]);
});

test("a workspace's jobs go in the order of the board's sections, then by number", () => {
  const jobs = [job(7, "running"), job(3, "to-check"), job(9, "needs-you"), job(1, "running"), job(4, "parked")];
  assert.deepEqual(byState(jobs).map((item) => item.id), [9, 3, 1, 7, 4]);
});

test("workspaces that wait on the user most come first", () => {
  const quiet = workspace("quiet", [job(1, "running", "2026-12-22T09:00:00.000Z")]);
  const checks = workspace("checks", [job(1, "to-check"), job(2, "to-check")]);
  const decides = workspace("decides", [job(1, "needs-you"), job(2, "done")]);
  const busier = workspace("busier", [job(1, "running"), job(2, "running")]);
  const later = workspace("later", [job(1, "running", "2026-12-22T10:00:00.000Z")]);
  const none = workspace("none", null);
  const order = [quiet, none, checks, busier, decides, later].sort(byAttention).map((item) => item.id);
  assert.deepEqual(order, ["decides", "checks", "busier", "later", "quiet", "none"]);
});

test("a board is read once per stored value", () => {
  const raw = { nextId: 2, jobs: [job(1, "running")] };
  assert.equal(boardOf(raw), boardOf(raw));
  assert.notEqual(boardOf(raw), boardOf(structuredClone(raw)));
  assert.deepEqual(boardOf(null), { nextId: 1, jobs: [] });
  assert.deepEqual(boardOf("broken"), { nextId: 1, jobs: [] });
});

test("the totals count every open job of every workspace by state, through the SDK's grouping", () => {
  const project = createCollectionQuery();
  const snapshots = [
    workspace("a", [job(1, "needs-you"), job(2, "to-check"), job(3, "done")]),
    workspace("b", [job(1, "to-check"), job(2, "running")]),
    workspace("c", null),
    workspace("helper", [job(1, "needs-you")], { background: true }),
    workspace("leaving", [job(1, "needs-you")], { archivingAt: "2026-12-22T11:00:00.000Z" }),
  ];
  const groups = project(snapshots, { where: listed, groupBy: openJobKeys });
  assert.equal(groups.length, 4, "one group per open job; a workspace with none is in no group");
  assert.deepEqual(groups[0].items, [snapshots[0].ref]);
  assert.deepEqual(totalsOf(groups.map((group) => group.key)), { "needs-you": 1, "to-check": 2, running: 1, parked: 0, done: 0 });
  assert.equal(project(snapshots, { where: listed, groupBy: openJobKeys }), groups, "the same groups come back while nothing changed");
});

const at = (minute) => `2026-12-22T10:${String(minute).padStart(2, "0")}:00.000Z`;

test("each job becomes an entry the board can lay out, and done ones only when asked", () => {
  const snapshot = workspace("w1", [job(1, "needs-you", at(5)), job(2, "done", at(6))], { projectId: "p1", projectDisplayName: "dotfiles" });
  const open = jobEntryGroups(snapshot, false).map(entryOf);
  assert.deepEqual(open, [{ state: "needs-you", updatedAt: at(5), projectId: "p1", projectName: "dotfiles", workspaceId: "w1", id: 1 }]);
  assert.equal(jobEntryGroups(snapshot, true).length, 2);
  assert.equal(entryOf({ key: "needs-you|w1|1", title: null }), null, "a key it did not make is no entry");
  assert.equal(entryOf({ key: JSON.stringify(["lost", at(1), "p", "w", 1]), title: "x" }), null);
});

const entry = (id, state, minute, workspaceId, projectId, projectName = projectId) => ({ state, updatedAt: at(minute), projectId, projectName, workspaceId, id });

test("the project filter counts each project's open jobs, those with the most first", () => {
  const entries = [
    entry(1, "running", 1, "w1", "p1", "dotfiles"),
    entry(2, "done", 2, "w1", "p1", "dotfiles"),
    entry(3, "needs-you", 3, "w2", "p2", "app"),
    entry(4, "to-check", 4, "w3", "p2", "app"),
    entry(5, "parked", 5, "w4", "p3", "blog"),
  ];
  assert.deepEqual(projectCounts(entries), [
    { projectId: "p2", name: "app", count: 2 },
    { projectId: "p3", name: "blog", count: 1 },
    { projectId: "p1", name: "dotfiles", count: 1 },
  ]);
});

test("the board puts each state in its column, the latest change first", () => {
  const entries = [entry(1, "running", 1, "w1", "p1"), entry(2, "needs-you", 2, "w2", "p1"), entry(3, "running", 3, "w2", "p1")];
  const columns = boardColumns(entries, ["needs-you", "to-check", "running", "parked"], "none", [], 20);
  assert.deepEqual(columns.map((column) => [column.state, column.count]), [["needs-you", 1], ["to-check", 0], ["running", 2], ["parked", 0]]);
  assert.deepEqual(columns[2].lanes.map((lane) => lane.entries.map((item) => item.id)), [[3, 1]]);
  assert.deepEqual(columns[1].lanes, []);
});

test("the board groups a column's jobs by workspace or project, in the order given", () => {
  const entries = [
    entry(1, "running", 1, "w1", "p1"),
    entry(2, "running", 2, "w2", "p2"),
    entry(3, "running", 3, "w1", "p1"),
    entry(4, "running", 4, "w3", "p1"),
  ];
  const byWorkspace = boardColumns(entries, ["running"], "workspace", ["w2", "w1"], 20)[0];
  assert.deepEqual(byWorkspace.lanes.map((lane) => [lane.key, lane.entries.map((item) => item.id)]), [["w2", [2]], ["w1", [3, 1]], ["w3", [4]]]);
  const byProject = boardColumns(entries, ["running"], "project", ["p1", "p2"], 20)[0];
  assert.deepEqual(byProject.lanes.map((lane) => [lane.key, lane.entries.map((item) => item.id)]), [["p1", [4, 3, 1]], ["p2", [2]]]);
});

test("the done column keeps the latest done jobs and counts the rest", () => {
  const entries = Array.from({ length: 25 }, (_, index) => entry(index + 1, "done", index, "w1", "p1"));
  const [done] = boardColumns(entries, ["done"], "none", [], 20);
  assert.equal(done.count, 25);
  assert.equal(done.hidden, 5);
  assert.deepEqual(done.lanes[0].entries.map((item) => item.id).slice(0, 3), [25, 24, 23]);
});
