// The overview's conversation (client/conversation.ts): which line comment threads it shows, and
// where, when the user has comments waiting in a pending review.
import assert from "node:assert/strict";
import { test } from "node:test";
import { conversation } from "../client/conversation.ts";

const comment = (id, createdAt, extra = {}) => ({ id, body: id, images: {}, author: "dev", createdAt, pending: false, mine: false, ...extra });
const thread = (id, comments) => ({ id, path: "src/app.ts", line: 3, side: "RIGHT", startLine: null, startSide: null, outdated: false, resolved: false, comments });

test("a thread the user started in the pending review stays out of the overview", () => {
  const entries = conversation([], [thread("started", [comment("mine", "2026-12-21T03:00:00Z", { pending: true, mine: true })])]);
  assert.deepEqual(entries, []);
});

test("the user's pending reply stays in its thread, which keeps its place among the others", () => {
  const entries = conversation(
    [],
    [
      thread("replied", [comment("theirs", "2026-12-20T01:00:00Z"), comment("reply", "2026-12-21T04:00:00Z", { pending: true, mine: true })]),
      thread("newer", [comment("other", "2026-12-20T02:00:00Z")]),
    ],
  );
  assert.deepEqual(
    entries.map((entry) => [entry.key, entry.at]),
    [
      ["newer", "2026-12-20T02:00:00Z"],
      ["replied", "2026-12-20T01:00:00Z"],
    ],
  );
  assert.deepEqual(
    entries[1].thread.comments.map((entry) => [entry.id, entry.pending]),
    [
      ["theirs", false],
      ["reply", true],
    ],
  );
});
