import test from "node:test";
import assert from "node:assert/strict";
import { feedbackTarget } from "../client/feedback.ts";

const source = { ref: { owner: "sample", repo: "ui", host: "github.com", number: 7 },
  headSha: "a", files: [{ path: "view.ts", hasPatch: true }] };
const row = { kind: "pr", number: 7, pointed: true, path: "view.ts", line: 92, old: true };

test("drafting a comment preserves the side and exact row and never contacts an agent", async () => {
  const filed = [];
  const info = feedbackTarget(source, row, () => source, async target => {
    filed.push(target);
    return "行コメント欄に転記しました";
  });
  assert.match(info.line, /変更前 92 行目/);
  assert.deepEqual(filed, []);
  await info.deliver("line", "提案");
  assert.deepEqual(filed, [{ path: "view.ts", line: 92, headSha: "a", draft: { old: true, text: "提案" } }]);
  for (const frame of [null, { ...row, pointed: false }, { ...row, number: 2 }, { ...row, path: "other.ts" }]) {
    const missing = feedbackTarget(source, frame, () => source, assert.fail);
    assert.equal(missing.line, undefined);
    await assert.rejects(missing.deliver("line", "確認"));
  }
});

test("PR agent requires the same revision and availability at confirmation, and receives only edited text", async () => {
  const sent = [];
  const pr = { ...source, ask: { label: "聞く", send: async body => sent.push(body) } };
  let active = pr;
  const info = feedbackTarget(pr, row, () => active, assert.fail);
  for (const other of [undefined, { ...pr, headSha: "b" }, { ...pr, ref: { ...pr.ref, number: 8 } }, source]) {
    active = other;
    await assert.rejects(info.deliver("review", "送らない"));
  }
  assert.deepEqual(sent, []);
  active = pr;
  await info.deliver("review", "この分岐を確認して");
  assert.deepEqual(sent, ["この分岐を確認して"]);
});
