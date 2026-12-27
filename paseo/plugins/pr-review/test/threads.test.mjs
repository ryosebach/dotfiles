// The review threads on the screen: which are on lines of the diff, which on lines it does not show, and
// which on a file as a whole, to which GitHub gives line 1. GitHub is the fake gh.
import assert from "node:assert/strict";
import { test } from "node:test";
import { lineKey, placeThreads } from "../client/threads.ts";
import { prThreads } from "../server/review.ts";
import { servePullRequest, unexpectedGhCalls } from "./helpers/github.mjs";

const ref = { host: "github.com", owner: "team", repo: "threads", number: 1 };
const idsOf = (threads) => threads.map((thread) => thread.id);

test("a thread on a file as a whole is on no line, and goes above the diff", async () => {
  servePullRequest({
    ...ref,
    title: "Add a",
    url: "https://github.com/team/threads/pull/1",
    files: [],
    shownThreads: [
      { path: "src/a.ts", line: 1, subjectType: "FILE", said: ["Is this file needed?"] },
      { path: "src/a.ts", line: 1, said: ["Is this line needed?"] },
      { path: "src/a.ts", line: 1, diffSide: "LEFT", said: ["Was it?"] },
      // Changed since, as a file and as lines, which GitHub sometimes still names.
      { path: "src/a.ts", line: 1, subjectType: "FILE", isOutdated: true, isResolved: true, said: ["Name it b?"] },
      { path: "src/a.ts", line: null, isOutdated: true, said: ["Gone"] },
      { path: "src/a.ts", line: 2, startLine: 1, startDiffSide: "RIGHT", isOutdated: true, said: ["Gone too"] },
      { path: "src/a.ts", line: 9, startLine: 7, startDiffSide: "RIGHT", said: ["Out of the diff"] },
      { path: "src/b.ts", line: 1, subjectType: "FILE", said: ["Another file"] },
    ],
  });
  const { threads, truncated } = await prThreads(ref);
  assert.equal(truncated, false);
  assert.deepEqual(
    threads.map(({ wholeFile, line, startLine }) => [wholeFile, line, startLine]),
    [
      [true, null, null],
      [false, 1, null],
      [false, 1, null],
      [true, null, null],
      [false, null, null],
      [false, 2, 1],
      [false, 9, 7],
      [true, null, null],
    ],
  );
  const placed = placeThreads(threads, "src/a.ts", new Set([lineKey("RIGHT", 1), lineKey("RIGHT", 2)]));
  assert.deepEqual(idsOf(placed.wholeFile), ["T0", "T3"]);
  assert.deepEqual([...placed.byLine].map(([key, onLine]) => [key, idsOf(onLine)]), [["RIGHT:1", ["T1"]]]);
  assert.deepEqual(idsOf(placed.elsewhere), ["T2", "T4", "T5", "T6"]);
  // A file GitHub gives no diff of has no lines, and its comments all the same.
  assert.deepEqual(idsOf(placeThreads(threads, "src/b.ts", new Set()).wholeFile), ["T7"]);
  assert.deepEqual(unexpectedGhCalls(), []);
});
