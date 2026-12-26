// The lines a pre-review agent may comment on, and how pr_review_submit checks the lines and ranges
// it is handed against the diff GitHub serves (here, the fake gh).
import assert from "node:assert/strict";
import { test } from "node:test";
import { commentableLines, prereviewTools } from "../server/prereview.ts";
import { readReviews } from "../server/store.ts";
import { servePullRequest, unexpectedGhCalls } from "./helpers/github.mjs";

/** Two hunks of src/app.ts: new lines 1-5 and 21-24. */
const PATCH = [
  "@@ -1,4 +1,5 @@",
  " const one = 1;",
  "-const two = 2;",
  "+const two = 3;",
  "+const three = 4;",
  " const four = 4;",
  " const five = 5;",
  "@@ -20,3 +21,4 @@ export function tail() {",
  " const twenty = 20;",
  "+const extra = 21;",
  " const twentyOne = 21;",
  " const twentyTwo = 22;",
  "\\ No newline at end of file",
].join("\n");

test("commentableLines: each line of each hunk, by side, with the hunk it is in", () => {
  assert.deepEqual(
    [...commentableLines(PATCH)],
    [
      ["RIGHT:1", 0],
      ["LEFT:2", 0],
      ["RIGHT:2", 0],
      ["RIGHT:3", 0],
      ["RIGHT:4", 0],
      ["RIGHT:5", 0],
      ["RIGHT:21", 1],
      ["RIGHT:22", 1],
      ["RIGHT:23", 1],
      ["RIGHT:24", 1],
    ],
  );
});

const submit = prereviewTools.find((tool) => tool.name === "pr_review_submit");
const HEAD = "1".repeat(40);
let nextNumber = 100;

/**
 * A pull request with the patch above and a binary file, at `headSha` on GitHub. Each test serves
 * one of its own, so no file list the daemon cached for another test is used.
 */
function servePatch(headSha = HEAD) {
  const ref = { host: "github.com", owner: "example", repo: "app", number: nextNumber++ };
  servePullRequest({
    ...ref,
    title: "Tune the numbers",
    body: "",
    author: "dev",
    url: `https://github.com/example/app/pull/${ref.number}`,
    baseRef: "main",
    headRef: "numbers",
    headSha,
    files: [
      { filename: "src/app.ts", status: "modified", additions: 3, deletions: 1, patch: PATCH },
      { filename: "assets/logo.png", status: "added", additions: 0, deletions: 0 },
    ],
  });
  return ref;
}

/** The agent of a pre-review of `ref` at `headSha`, in its workspace, as the daemon hands them to a tool. */
function agentOf(ref, headSha = HEAD) {
  const metadata = {
    "pr-review.pr": { ...ref, headSha, agentId: "agent-1", provider: "claude/claude-sonnet-5-5", startedAt: "2026-12-18T01:00:00.000Z", kind: "review" },
  };
  const writes = [];
  const workspace = {
    metadata,
    refresh: async () => {},
    setMetadata: async (patch) => {
      writes.push(patch);
      Object.assign(metadata, patch);
    },
  };
  const context = {
    agent: { id: "agent-1", workspaceId: "wks_1", provider: "claude/claude-haiku-5-5", metadata: {} },
    paseo: { workspaces: { ref: () => workspace } },
    notifications: {},
    signal: new AbortController().signal,
  };
  return { context, metadata, writes };
}

/** As the daemon calls a tool: the input parsed by the tool's schema first. */
const handOver = (context, input) => submit.execute(submit.input.parse(input), context);

const problemsOf = (result) => result.text.split("\n").slice(1);

test("pr_review_submit takes single lines on both sides and ranges within one hunk, and keeps them", async () => {
  const ref = servePatch();
  const { context, metadata } = agentOf(ref);
  const result = await handOver(context, {
    summary: "数を調整している。",
    suggestions: [
      { path: "src/app.ts", line: 4, startLine: 2, severity: "should", body: "前のまとまりの範囲" },
      { path: "src/app.ts", line: 24, startLine: 21, severity: "nit", body: "後ろのまとまりの範囲" },
      { path: "src/app.ts", line: 2, side: "LEFT", severity: "question", body: "消した行" },
    ],
  });
  assert.deepEqual(result, { text: "ユーザーに渡しました（案 3 件）。" });
  const handed = metadata["pr-review.result"];
  assert.equal(handed.headSha, HEAD);
  assert.deepEqual(
    handed.suggestions.map(({ line, side, startLine }) => [side, startLine, line]),
    [
      ["RIGHT", 2, 4],
      ["RIGHT", 21, 24],
      ["LEFT", null, 2],
    ],
  );
  const kept = await readReviews(ref);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].agentId, "agent-1");
  assert.equal(kept[0].provider, "claude/claude-sonnet-5-5", "the run's provider");
  assert.equal(kept[0].startedAt, "2026-12-18T01:00:00.000Z", "the run's start");
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("pr_review_submit refuses a range across hunks, and the whole submission with it", async () => {
  const ref = servePatch();
  const { context, writes } = agentOf(ref);
  const result = await handOver(context, {
    summary: "数を調整している。",
    suggestions: [
      { path: "src/app.ts", line: 3, severity: "must", body: "正しい行" },
      { path: "src/app.ts", line: 22, startLine: 3, severity: "should", body: "まとまりをまたぐ範囲" },
      { path: "src/app.ts", line: 4, startLine: 4, severity: "nit", body: "始まりと終わりが同じ" },
      { path: "src/app.ts", line: 10, severity: "nit", body: "まとまりの間の行" },
      { path: "src/app.ts", line: 5, side: "LEFT", severity: "nit", body: "古いファイルにない行" },
      { path: "assets/logo.png", line: 1, severity: "nit", body: "バイナリ" },
      { path: "src/other.ts", line: 1, severity: "nit", body: "PR にないファイル" },
    ],
  });
  assert.equal(result.isError, true);
  assert.deepEqual(problemsOf(result), [
    "2: src/app.ts の範囲 3-22 が正しくありません。",
    "3: src/app.ts の範囲 4-4 が正しくありません。",
    "4: src/app.ts の RIGHT 10 行目は差分に含まれていません。",
    "5: src/app.ts の LEFT 5 行目は差分に含まれていません。",
    "6: assets/logo.png の差分はありません。",
    "7: src/other.ts の差分はありません。",
  ]);
  assert.deepEqual(writes, [], "nothing handed to the user");
  assert.deepEqual(await readReviews(ref), [], "nothing kept");
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("pr_review_submit refuses once the pull request has a newer head than the agent reviews", async () => {
  const ref = servePatch("2".repeat(40));
  const { context, writes } = agentOf(ref, HEAD);
  const result = await handOver(context, { summary: "古い", suggestions: [{ path: "src/app.ts", line: 3, severity: "must", body: "古いコミットの行" }] });
  assert.equal(result.isError, true);
  assert.match(result.text, /新しいコミットが push されました/);
  assert.deepEqual(writes, []);
  assert.deepEqual(await readReviews(ref), []);
  assert.deepEqual(unexpectedGhCalls(), []);
});
