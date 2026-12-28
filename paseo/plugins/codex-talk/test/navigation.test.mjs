import assert from "node:assert/strict";
import test from "node:test";
import { command, singlePullRequest, navigate } from "../client/navigation.ts";
import { trackChat } from "../client/web.ts";

test("only standalone requests, including Japanese punctuation and ASR spellings", () => {
  for (const phrase of ["この PR を開いて。", "この、ＰＲ開いてください！", "そのプルリクを開いて", "このピーアールを開いて"]) {
    assert.equal(command(phrase), "open");
  }
  assert.equal(command("PR 一覧を開いて"), "list");
  assert.equal(command("次のファイルへ"), "next");
  assert.equal(command("次のファイルに進んで。"), "next");
  assert.equal(command("前のファイルを開いて"), "previous");
  assert.equal(command("元のチャットに戻って"), "chat");
  for (const text of ["次のファイルへ？", "「次のファイルへ」", "このPRを開いていい？", "このPRを開いてからマージして",
    "元のチャットに戻ってほしくない", "画面メモ 次のファイルへ", "PRを承認して", "次のファイルへ。前のファイルへ。"]) {
    assert.equal(command(text), undefined);
  }
});

const url = "https://github.com/example/project/pull/71";
const pr = { host: "github.com", owner: "example", repo: "project", number: 71 };
test("unique PR identity ignores anchors and rejects credentials, ports and ambiguity", () => {
  assert.deepEqual(singlePullRequest([url + "#discussion", url + "/files", "https://github.com/"]), pr);
  assert.equal(singlePullRequest([url, url + "2"]), undefined);
  for (const link of [url.replace("https", "http"), url.replace("//", "//x@"), url.replace(".com", ".com:81"),
    url + "x", "javascript:alert(1)", url.replace("71", "0"), url + "9".repeat(25)]) {
    assert.equal(singlePullRequest([link]), undefined);
  }
});

function setup(t) {
  const origin = { host: "mac", workspaceId: "voice space", agentId: "talk" };
  const effects = [];
  const element = { getBoundingClientRect: () => ({ left: 1, top: 1, width: 5, height: 5, bottom: 6 }) };
  const location = { pathname: "/h/mac/plugin/pr-review/surface/prs", search: "" };
  const document = { hasFocus: () => true, querySelectorAll: () => [] };
  const door = {
    navigateVoice: (...args) => { effects.push(args); return "移動"; },
    openPullRequest: target => effects.push(target),
    openScreen: target => effects.push(target),
  };
  const layout = { panes: [{ id: "main", activeTabId: "a", kind: "main" }], focusedPaneId: "main", focusedTabId: "a",
    tabs: [{ id: "a", paneId: "main", panelId: "paseo/agent", params: { agentId: "other" } }] };
  const client = { workspaceLayout: id => ({ open: input => effects.push([id, input]), get: () => layout }) };
  Object.assign(globalThis, { location, document, innerWidth: 800, innerHeight: 600, __paseoPluginDoors: { "pr-review": door } });
  t.after(() => { for (const name of ["location", "document", "innerWidth", "innerHeight", "__paseoPluginDoors"]) delete globalThis[name]; });
  const go = action => navigate(action, origin, client, async link => effects.push(link));
  return { go, location, document, effects, element, layout, door, origin };
}

test("only act on the current surface, returning to the origin even across workspaces", async t => {
  const { go, location, effects } = setup(t);
  await go("next");
  await go("open");
  location.pathname = "/h/mac/plugin/pr-review/surface/pr";
  await go("open");
  await go("next");
  location.search = "?param.repo=project&param.owner=example&param.number=71";
  await go("previous");
  await go("chat");
  const chat = ["voice space", { panelId: "paseo/agent", params: { agentId: "talk" } }];
  const path = "paseo://h/mac/workspace/voice%20space";
  location.pathname = "/h/mac/workspace/other";
  await go("chat");
  location.pathname = "/h/mac/workspace/voice%20space";
  await go("chat");
  await go("list");
  assert.deepEqual(effects, [["mac", "open"], ["mac", "previous", pr], chat, path, chat, path, chat, { screenId: "prs", params: {} }]);
});

test("covered, hidden, wrong host and settings screens stay put", async t => {
  const { go, location, document, effects, element } = setup(t);
  document.hidden = true;
  await go("open");
  document.hidden = false;
  document.querySelectorAll = () => [element];
  await go("chat");
  document.querySelectorAll = () => [];
  location.pathname = "/h/else/workspace/a";
  await go("chat");
  location.pathname = "/settings";
  await go("list");
  assert.deepEqual(effects, []);
});

test("only links hit-testable inside the focused chat count, with no transcript reads", async t => {
  const { go, document, effects, location, layout, element } = setup(t);
  location.pathname = "/h/mac/workspace/other";
  const link = { ...element, contains: node => node === link, getAttribute: () => url };
  const covered = { ...link, contains: () => false, getAttribute: () => url + "0" };
  const root = { ...element, querySelectorAll: () => [link, covered] };
  t.after(trackChat("other", { closest: () => root }));
  document.elementFromPoint = () => null;
  await go("open");
  document.elementFromPoint = () => link;
  await go("open");
  layout.focusedTabId = "else";
  await go("open");
  assert.deepEqual(effects, [pr]);
});

test("only explicit job navigation commands are recognized", () => {
  for (const [phrase, job] of [
    ["ジョブモードにして", "overview"], ["ジョブ 一覧を開いて。", "overview"], ["ジョブボード開いて", "board"],
    ["このジョブを開いて", "current"], ["一番上のジョブ開いてみて", "first"],
    ["ジョブ４０６を開いて！", 406], ["406番のジョブを開いて", 406], ["ジョブの406を開いて", 406],
    ["次のジョブへ", "next"], ["前のジョブに戻って", "previous"], ["ジョブを閉じて", "close"],
  ]) assert.deepEqual(command(phrase), { job });
  for (const text of ["ジョブを完了にして", "ジョブに返信して", "ジョブを開いていい？", "ジョブ0を開いて",
    "ジョブ9999999999999999999を開いて", "ジョブを閉じてから戻って", "ジョブを開かないで", "画面メモ このジョブを開いて"]) {
    assert.equal(command(text), undefined);
  }
});

test("job commands keep the visible workspace and dialog as the boundary", async t => {
  const { effects, document, go, location, element } = setup(t);
  const board = globalThis.__paseoPluginDoors["job-board"] = {
    openBoard: id => effects.push(["board", id]),
    openScreen: input => effects.push(input),
    navigateVoice: (...args) => { effects.push(args); return "ok"; },
  };
  await go({ job: "overview" });
  location.pathname = "/h/mac/workspace/other";
  await go({ job: 7 });
  await go({ job: "next" });
  document.querySelectorAll = s => s.includes("dialog") ? [element] : [];
  await go({ job: "next" });
  await go({ job: 99 });
  await go("list");
  location.pathname = "/h/mac/plugin/job-board/surface/overview";
  await go({ job: "previous" });
  await go({ job: "close" });
  board.navigateVoice = () => null;
  await go("chat");
  assert.deepEqual(effects, [{ screenId: "overview", params: {} }, ["board", "other"], ["mac", "other", 7],
    ["mac", "other", "next"], ["mac", null, "previous"], ["mac", null, "close"]]);
});

test("no deferred job open after leaving the workspace or ending the call", async t => {
  const { effects, go, location } = setup(t);
  location.pathname = "/h/mac/workspace/other";
  globalThis.__paseoPluginDoors["job-board"] = {
    openBoard: () => {},
    navigateVoice: () => { effects.push(1); location.pathname = "/settings"; return null; },
  };
  await go({ job: 2 });
  assert.deepEqual(effects, [1]);
  location.pathname = "/h/mac/workspace/other";
  await navigate({ job: 2 }, { host: "mac" }, {}, async () => {}, AbortSignal.abort());
  assert.deepEqual(effects, [1]);
});

test("a temporary call has no chat to navigate to", async t => {
  const { go, origin, effects } = setup(t);
  origin.agentId = "pr-review";
  assert.match(await go("chat"), /一時通話/);
  assert.deepEqual(effects, []);
});
