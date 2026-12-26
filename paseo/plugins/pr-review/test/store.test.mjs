// The store keeps one result per agent and commit, in PASEO_HOME, which setup.mjs points at a temporary folder.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readReviews, saveReview } from "../server/store.ts";

const review = (headSha, summary, at) => ({ headSha, summary, suggestions: [], submittedAt: at, agentId: "a1", provider: "p", startedAt: at });

test("a second result of the same agent on the same commit replaces the first; one on a newer commit is kept beside it", async () => {
  const ref = { host: "github.com", owner: "o", repo: "r", number: 1 };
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

test("the results of github.com stay where they were, and an enterprise's host has a folder of its own", async () => {
  const there = { host: "github.com", owner: "Example", repo: "App", number: 7 };
  const here = { ...there, host: "acme.ghe.com" };
  await saveReview(there, review("a".repeat(40), "there", "2026-12-18T00:00:00.000Z"));
  await saveReview(here, review("b".repeat(40), "here", "2026-12-18T00:00:00.000Z"));
  for (const path of [["example", "app", "7.json"], ["acme.ghe.com", "example", "app", "7.json"]]) {
    assert.ok(existsSync(join(process.env.PASEO_HOME, "plugin-data", "pr-review", "prereviews", ...path)), path.join("/"));
  }
  assert.deepEqual((await readReviews(there)).map(({ summary }) => summary), ["there"]);
  assert.deepEqual((await readReviews(here)).map(({ summary }) => summary), ["here"]);
});
