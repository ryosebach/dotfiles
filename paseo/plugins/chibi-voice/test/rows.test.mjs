// Held rows: a row from read_aloud waits for its agent's turn to end, so that it comes after the agent's reply
// instead of being folded under the turn's summary.
import assert from "node:assert/strict";
import { test } from "node:test";
import { holdSpeechRow, postSpeechRow, releaseAllHeldRows, releaseHeldRows } from "../server/rows.ts";

/** A Paseo whose timeline appends are recorded, each taking `delayMs`. */
function fakePaseo({ delayMs = 0 } = {}) {
  const appended = [];
  return {
    appended,
    agents: {
      ref: (agentId) => ({
        timeline: {
          append: async (item) => {
            if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
            appended.push({ agentId, ...item });
            return { seq: appended.length, epoch: "e" };
          },
        },
      }),
    },
  };
}

const played = { state: "played", note: "この Mac で自動で再生しました（テスト）" };
const waiting = { state: "waiting", note: "音声入力が終わったら、この Mac で自動で再生します" };

test("a held row is appended once, when its agent's turn ends", async () => {
  const paseo = fakePaseo();
  const id = holdSpeechRow(paseo, "a1", "こんにちは。", played);
  assert.equal(paseo.appended.length, 0);
  await releaseHeldRows(paseo, "a1");
  assert.deepEqual(paseo.appended, [
    { agentId: "a1", type: "plugin", id, kind: "speech", version: 1, data: { text: "こんにちは。", autoplay: played } },
  ]);
  await releaseHeldRows(paseo, "a1");
  assert.equal(paseo.appended.length, 1);
});

test("another agent's turn ending leaves the row held", async () => {
  const paseo = fakePaseo();
  holdSpeechRow(paseo, "a1", "一つ目。");
  await releaseHeldRows(paseo, "a2");
  assert.equal(paseo.appended.length, 0);
  await releaseHeldRows(paseo, "a1");
  assert.equal(paseo.appended.length, 1);
});

test("rows held in one turn are appended in the order they were held", async () => {
  const paseo = fakePaseo();
  const first = holdSpeechRow(paseo, "a1", "一つ目。");
  const second = holdSpeechRow(paseo, "a1", "二つ目。");
  await releaseHeldRows(paseo, "a1");
  assert.deepEqual(paseo.appended.map((item) => item.id), [first, second]);
});

test("a change to a held row changes what is appended, and appends nothing yet", async () => {
  const paseo = fakePaseo();
  const id = holdSpeechRow(paseo, "a1", "こんにちは。", waiting);
  await postSpeechRow(paseo, "a1", "こんにちは。", played, id);
  assert.equal(paseo.appended.length, 0);
  await releaseHeldRows(paseo, "a1");
  assert.equal(paseo.appended.length, 1);
  assert.deepEqual(paseo.appended[0].data.autoplay, played);
});

test("a change after the turn ended replaces the appended row", async () => {
  const paseo = fakePaseo();
  const id = holdSpeechRow(paseo, "a1", "こんにちは。", waiting);
  await releaseHeldRows(paseo, "a1");
  await postSpeechRow(paseo, "a1", "こんにちは。", played, id);
  assert.deepEqual(paseo.appended.map((item) => item.id), [id, id]);
  assert.deepEqual(paseo.appended[1].data.autoplay, played);
});

test("a change made while the row is being appended is appended too", async () => {
  const paseo = fakePaseo({ delayMs: 20 });
  const id = holdSpeechRow(paseo, "a1", "こんにちは。", waiting);
  const releasing = releaseHeldRows(paseo, "a1");
  await postSpeechRow(paseo, "a1", "こんにちは。", played, id);
  await releasing;
  assert.equal(paseo.appended.length, 2);
  assert.deepEqual(paseo.appended.at(-1).data.autoplay, played);
});

test("a row whose turn does not end is appended after the limit", async () => {
  const paseo = fakePaseo();
  holdSpeechRow(paseo, "a1", "こんにちは。", undefined, undefined, 20);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(paseo.appended.length, 1);
  await releaseHeldRows(paseo, "a1");
  assert.equal(paseo.appended.length, 1);
});

test("every held row is appended when the plugin stops", async () => {
  const paseo = fakePaseo();
  holdSpeechRow(paseo, "a1", "一つ目。");
  holdSpeechRow(paseo, "a2", "二つ目。");
  await releaseAllHeldRows();
  assert.deepEqual(paseo.appended.map((item) => item.agentId), ["a1", "a2"]);
});

test("a row posted without holding is appended at once", async () => {
  const paseo = fakePaseo();
  const id = await postSpeechRow(paseo, "a1", "すぐに出す。");
  assert.deepEqual(paseo.appended.map((item) => item.id), [id]);
});
