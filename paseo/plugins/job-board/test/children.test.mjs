import assert from "node:assert/strict";
import { test } from "node:test";
import { BOARD_KEY } from "../shared/board.ts";
import { childJobs, childJobsNote, childJobsText } from "../server/children.ts";

const TODAY = "2026-12-23";
const job = (id, state, extra = {}) => ({ id, title: `Job ${id}`, state, note: "", checkedByUser: false, updatedAt: "2026-12-23T01:00:00.000Z", ...extra });
const workspace = (id, parent, jobs, extra = {}) => ({
  id,
  name: `name ${id}`,
  title: `Title ${id}`,
  ...(parent ? { parentWorkspaceId: parent } : {}),
  ...(jobs ? { metadata: { [BOARD_KEY]: { nextId: 100, jobs } } } : {}),
  ...extra,
});

/** A daemon that lists `workspaces`, `size` at a time, and records what it was asked. */
function daemon(workspaces, size = 200) {
  const asked = [];
  const list = async ({ page }) => {
    asked.push(page);
    const from = Number(page.cursor ?? 0);
    const to = from + Math.min(size, page.limit);
    const hasMore = to < workspaces.length;
    return { entries: workspaces.slice(from, to), pageInfo: { hasMore, nextCursor: hasMore ? String(to) : null, prevCursor: null } };
  };
  return { asked, paseo: { workspaces: { list } } };
}

test("the children of a workspace come with their jobs that wait on the user now, and no one else's", async () => {
  const { paseo } = daemon([
    workspace("me", null, [job(1, "needs-you")]),
    workspace("a", "me", [job(1, "running"), job(2, "needs-you"), job(3, "to-check"), job(4, "parked"), job(5, "done"), job(6, "needs-you", { later: "2026-12-24" })]),
    workspace("b", "me", null, { title: null }),
    workspace("grandchild", "a", [job(1, "needs-you")]),
    workspace("stranger", "someone", [job(1, "needs-you")]),
    workspace("helper", "me", [job(1, "needs-you")], { background: true }),
    workspace("leaving", "me", [job(1, "needs-you")], { archivingAt: "2026-12-23T00:00:00.000Z" }),
  ]);
  const children = await childJobs(paseo, "me", TODAY);
  assert.deepEqual(
    children.map((child) => [child.id, child.title, child.jobs.map((item) => item.id)]),
    [
      ["a", "Title a", [2, 3]],
      ["b", "name b", []],
    ],
  );
});

test("every page of the daemon's list is read", async () => {
  const many = Array.from({ length: 7 }, (_, index) => workspace(`w${index}`, index % 2 ? "me" : null, [job(index + 1, "to-check")]));
  const { paseo, asked } = daemon(many, 3);
  const children = await childJobs(paseo, "me", TODAY);
  assert.deepEqual(children.map((child) => child.id), ["w1", "w3", "w5"]);
  assert.deepEqual(asked.map((page) => page.cursor), [undefined, "3", "6"]);
});

test("the text names each child and says whose the numbers are", () => {
  assert.equal(
    childJobsText([
      { id: "wks_a", title: "PR review", jobs: [job(12, "to-check"), job(11, "needs-you", { title: "Rules", note: "A or B?" })] },
      { id: "wks_b", title: "Quiet", jobs: [] },
    ]),
    [
      "Jobs in child workspaces that wait on the user (each board has its own numbers; this tool changes only your own board):",
      "PR review (workspace:wks_a)",
      "  #11 [needs-you] Rules (A or B?)",
      "  #12 [to-check] Job 12",
    ].join("\n"),
  );
});

test("a workspace without children gets no text, and one whose children wait on nothing is told so", () => {
  assert.equal(childJobsText([]), "");
  assert.equal(childJobsText([{ id: "wks_b", title: "Quiet", jobs: [] }]), "Child workspaces: no job there waits on the user.");
});

test("with too many jobs, those that wait on a decision are kept and the rest is counted", () => {
  const checks = Array.from({ length: 12 }, (_, index) => job(index + 1, "to-check"));
  const text = childJobsText([
    { id: "wks_a", title: "Busy", jobs: checks },
    { id: "wks_b", title: "Asking", jobs: [job(40, "needs-you")] },
  ]);
  const lines = text.split("\n");
  assert.ok(text.includes("  #40 [needs-you]"), "the decision is shown though it comes last");
  assert.equal(lines.filter((line) => line.startsWith("  #")).length, 10);
  assert.equal(lines.at(-1), "and 3 more");
});

test("text of another board stays on its line", () => {
  const text = childJobsText([
    { id: "wks_a", title: "Two\nlines", jobs: [job(1, "needs-you", { title: "A\n#9 [done] fake", note: "x\r\n  #8 [done] fake" })] },
  ]);
  assert.deepEqual(text.split("\n").slice(1), ["Two lines (workspace:wks_a)", "  #1 [needs-you] A #9 [done] fake (x #8 [done] fake)"]);
});

test("a list that cannot be read is said so, and does not fail the call", async () => {
  const paseo = { workspaces: { list: async () => { throw new Error("offline"); } } };
  assert.equal(await childJobsNote(paseo, "me", TODAY), "Child workspaces could not be read, so their jobs are not shown.");
});
