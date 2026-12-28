import assert from "node:assert/strict";
import { test } from "node:test";
import { errorText, untickText } from "../client/format.ts";

test("a failure is told in the plugin's own words, without those Paseo puts around them", () => {
  const said = "ジョブ 6 の担当のエージェントが、このワークスペースに見当たりません。";
  assert.equal(errorText(new Error(`Request failed: ${said} requestType=plugin.rpc.invoke.request code=handler_error`)), said);
  assert.equal(errorText(new Error(`${said} code=handler_error`)), said);
  assert.equal(errorText(new Error(said)), said);
  assert.equal(errorText("Timeout waiting for message (60000ms)"), "Timeout waiting for message (60000ms)");
});

test("the user is told where a job went back to, or how many did", () => {
  assert.equal(untickText({ restored: [{ id: 3, state: "needs-you" }], kept: [] }), "ジョブ 3 を判断待ちに戻しました");
  assert.equal(
    untickText({ restored: [{ id: 3, state: "to-check" }, { id: 4, state: "needs-you" }], kept: [] }),
    "2 件のジョブを元に戻しました",
  );
});

test("the user is told why a job was not put back", () => {
  assert.equal(untickText({ restored: [], kept: [{ id: 3, state: "running" }] }), "ジョブ 3 は、エージェントが作業中に変えたので、戻していません");
  assert.equal(untickText({ restored: [], kept: [{ id: 3, state: "done" }] }), "ジョブ 3 は、エージェントが完了にしたので、戻していません");
  assert.equal(untickText({ restored: [], kept: [{ id: 3, state: null }] }), "ジョブ 3 は、もうボードにないので、戻せません");
});

test("jobs put back and jobs kept are told together", () => {
  const restored = [{ id: 1, state: "to-check" }, { id: 2, state: "to-check" }];
  assert.equal(
    untickText({ restored, kept: [{ id: 5, state: "running" }] }),
    "2 件のジョブを元に戻しました。ジョブ 5 は、エージェントが作業中に変えたので、戻していません。",
  );
  assert.equal(
    untickText({ restored: restored.slice(0, 1), kept: [{ id: 5, state: "running" }, { id: 6, state: null }] }),
    "ジョブ 1 を確認待ちに戻しました。2 件は、そのあいだにエージェントが変えたので、戻していません。",
  );
});
