// The store keeps one result per agent and commit, in PASEO_HOME, which setup.mjs points at a temporary folder.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readReviews, saveReview } from "../server/store.ts";

test("a second result of the same agent on the same commit replaces the first; one on a newer commit is kept beside it", async () => {
  const ref = { owner: "o", repo: "r", number: 1 };
  const review = (headSha, summary, at) => ({ headSha, summary, suggestions: [], submittedAt: at, agentId: "a1", provider: "p", startedAt: at });
  await saveReview(ref, review("a".repeat(40), "first", "2026-12-18T00:00:00.000Z"));
  await saveReview(ref, review("a".repeat(40), "first again", "2026-12-18T00:01:00.000Z"));
  await saveReview(ref, review("b".repeat(40), "after the push", "2026-12-18T00:02:00.000Z"));
  const kept = await readReviews(ref);
  assert.deepEqual(
    kept.map((entry) => [entry.headSha, entry.summary]),
    [
      ["b".repeat(40), "after the push"],
      ["a".repeat(40), "first again"],
    ],
  );
});
