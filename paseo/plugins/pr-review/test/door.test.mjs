// The door the other plugins of this setup open this plugin's screens through (client/door.ts):
// where it is put, what it opens, what it refuses, and that a cleanup takes away only its own door.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DOOR, DOORS, moveVoiceFile, openDoor, registerVoiceNavigation, registerVoiceReview } from "../client/door.ts";

/** A door on `realm`, opening screens into `opened`. */
function setup(realm = {}) {
  const opened = [];
  const close = openDoor(realm, (input) => opened.push(input));
  return { realm, opened, close, door: () => realm[DOORS]?.[DOOR] };
}

test("the door is where the job board looks, and opens the pull request's screen", () => {
  const { realm, opened, door } = setup();
  assert.equal(typeof realm.__paseoPluginDoors["pr-review"].openPullRequest, "function");
  door().openPullRequest({ owner: "example", repo: "app.js", number: 34 });
  assert.deepEqual(opened, [{ screenId: "pr", params: { owner: "example", repo: "app.js", number: "34" } }]);
});

test("a pull request on an enterprise's host is told by its host too, and github.com may go unsaid", () => {
  const { opened, door } = setup();
  door().openPullRequest({ host: "acme.ghe.com", owner: "example", repo: "app.js", number: 34 });
  door().openPullRequest({ host: "github.com", owner: "example", repo: "app.js", number: 34 });
  assert.deepEqual(
    opened.map(({ params }) => params),
    [
      { host: "acme.ghe.com", owner: "example", repo: "app.js", number: "34" },
      { owner: "example", repo: "app.js", number: "34" },
    ],
  );
});

test("the doors of other plugins stay, and a holder that is no object gives way to one", () => {
  const other = { open() {} };
  const { realm } = setup({ __paseoPluginDoors: { "job-board": other } });
  assert.equal(realm.__paseoPluginDoors["job-board"], other);
  assert.equal(typeof realm.__paseoPluginDoors["pr-review"].openPullRequest, "function");
  for (const odd of ["not doors", null, 1]) {
    const { realm: replaced } = setup({ __paseoPluginDoors: odd });
    assert.equal(typeof replaced.__paseoPluginDoors["pr-review"].openPullRequest, "function", String(odd));
  }
});

test("what is not a pull request is refused, and nothing opens", () => {
  const { opened, door } = setup();
  for (const target of [
    { owner: "example", repo: "app", number: "34" },
    { owner: "example", repo: "app", number: 0 },
    { owner: "example", repo: "app", number: -3 },
    { owner: "example", repo: "app", number: 1.5 },
    { owner: "example", repo: "app", number: Number.MAX_SAFE_INTEGER + 2 },
    { owner: "exa mple", repo: "app", number: 1 },
    { owner: "example", repo: "a/b", number: 1 },
    { owner: "..", repo: "app", number: 1 },
    { owner: "example", repo: ".", number: 1 },
    { owner: "", repo: "app", number: 1 },
    { owner: "x".repeat(101), repo: "app", number: 1 },
    { owner: "example", number: 1 },
    { owner: 1, repo: "app", number: 1 },
    { host: "github.example.com", owner: "example", repo: "app", number: 1 },
    { host: "acme.ghe.com/x", owner: "example", repo: "app", number: 1 },
    { host: null, owner: "example", repo: "app", number: 1 },
    { host: "", owner: "example", repo: "app", number: 1 },
    null,
    undefined,
  ]) {
    assert.throws(() => door().openPullRequest(target), /not a pull request/, JSON.stringify(target));
  }
  assert.deepEqual(opened, []);
});

test("the plugin's screens open again with the params of their address, and no others open", () => {
  const { opened, door } = setup();
  const list = { screenId: "prs", params: {} };
  const pullRequest = { screenId: "pr", params: { owner: "example", repo: "app.js", number: "34" } };
  door().openScreen(list);
  door().openScreen(pullRequest);
  assert.deepEqual(opened, [list, pullRequest]);
  assert.throws(() => door().openScreen({ screenId: "overview", params: {} }), /no screen "overview"/);
  assert.equal(opened.length, 2);
});

test("a cleanup takes away its own door, and leaves one that took its place", () => {
  const realm = {};
  const first = setup(realm);
  // The plugin loaded again before the first cleanup ran.
  const second = setup(realm);
  first.close();
  realm.__paseoPluginDoors["pr-review"].openPullRequest({ owner: "example", repo: "app", number: 1 });
  assert.deepEqual([first.opened.length, second.opened.length], [0, 1], "the newer door stays, and is the one that opens");
  second.close();
  assert.equal(realm.__paseoPluginDoors["pr-review"], undefined);
});

test("voice reads one front review on demand and skips overlapping screens and covered lines", async (t) => {
  await import("./helpers/screens.mjs");
  const { visibleReview } = await import("../client/web.ts");
  const { door, close } = setup();
  const read = door().getVoiceContext;
  const part = (id, y, text) => ({
    getAttribute: () => id,
    getBoundingClientRect: () => ({ left: 5, right: 95, top: y, bottom: y + 10 }),
    contains: (hit) => hit === id,
    get innerText() { return text ?? assert.fail("read a hidden row"); },
  });
  const file = part("pr-file:src/a.ts", 10);
  file.querySelectorAll = () => [part("pr-line:-4", 20, "old"), part("pr-line:+5", 30, "new"), part("pr-line:6", 40), part("pr-line:7", 100)];
  const folded = part("pr-file:old.ts", -100);
  folded.querySelectorAll = () => [];
  const root = {
    getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
    contains: (hit) => hit === "screen",
    querySelectorAll: (selector) => selector.includes("pr-file") ? [folded, file] : [part("title", 0, "予定")],
  };
  globalThis.document = {
    hasFocus: () => true,
    querySelector: () => null,
    elementFromPoint: (_, y) => ["title", "", "pr-line:-4", "pr-line:+5", "covered"][Math.floor(y / 10)] ?? "screen",
  };
  t.after(() => { delete globalThis.document; });
  assert.equal(read(), null);
  let mode = "all";
  const leave = registerVoiceReview((readText, positionOnly) => visibleReview(root, "local", 91, mode, "old.ts", readText, undefined, positionOnly));
  t.after(leave);
  const identity = { kind: "pr", hostId: "local", number: 91 };
  assert.deepEqual(read(), { ...identity, path: "src/a.ts", line: 4, old: true, text: "-4 old\n+5 new" });
  const rows = file.querySelectorAll();
  file.querySelectorAll = () => rows;
  root.querySelector = () => rows[1];
  file.contains = hit => rows.includes(hit);
  assert.deepEqual(read(), { ...identity, path: "src/a.ts", pointed: true, line: 5, old: false, text: "【ここ】+5 new\n-4 old" });
  file.querySelectorAll = () => assert.fail("idle sampling scanned all lines");
  assert.deepEqual(read(() => assert.fail("read a comment"), true), {
    ...identity, path: "src/a.ts", pointed: true, line: 5, old: false,
  });
  file.querySelectorAll = () => rows;
  root.querySelector = () => rows[0];
  assert.equal(read().old, true);
  root.querySelector = () => rows[2]; // obscured
  assert.equal(read().pointed, undefined);
  root.querySelector = () => null;
  assert.equal(visibleReview(root, "local", 91, mode, "src/a.ts", undefined, 5).line, 5);
  const hidden = folded.getBoundingClientRect;
  folded.getBoundingClientRect = part("", 10).getBoundingClientRect;
  folded.contains = hit => hit === "";
  assert.deepEqual(read(), { ...identity, path: "old.ts" });
  folded.getBoundingClientRect = hidden;
  const other = registerVoiceReview(() => assert.fail("ambiguous screen"));
  assert.equal(read(), null);
  other();
  file.getAttribute = () => "pr-file:.env.local";
  assert.equal(read(), null);
  mode = "overview";
  assert.deepEqual(read(), { ...identity, text: "予定" });
  globalThis.document.querySelector = () => ({});
  assert.equal(read(), null);
  globalThis.document.querySelector = () => null;
  close();
  assert.equal(read(), null);
});

test("voice movement only reaches the unique front screen on the same host and PR", t => {
  const { door, close } = setup();
  const { navigateVoice: go } = door();
  const pr = { host: "github.com", owner: "example", repo: "app", number: 13 };
  const moves = [];
  const leave = registerVoiceNavigation({ hostId: "local", open() { moves.push("open"); return "行"; } });
  t.after(leave);
  assert.equal(go("local", "open"), "行");
  assert.equal(go("other", "open"), null);
  assert.equal(go("local", "next", pr), null);
  const stop = registerVoiceNavigation({ hostId: "local", pr, step(n) { moves.push(n); return "差分"; } });
  t.after(stop);
  assert.equal(go("local", "open"), null);
  assert.equal(go("local", "previous", pr), null);
  leave();
  for (const key of Object.keys(pr)) assert.equal(go("local", "next", { ...pr, [key]: "other" }), null);
  assert.equal(go("local", "open"), null);
  assert.equal(go("local", "approve", pr), null);
  assert.equal(go("local", "next", pr), "差分");
  assert.equal(go("local", "previous", pr), "差分");
  close();
  assert.equal(go("local", "next", pr), null);
  assert.deepEqual(moves, ["open", 1, -1]);
});

test("voice steps from overview through the filtered files and stops at both ends", () => {
  const files = [{ path: "first" }, { path: "last" }];
  const moved = [];
  const pick = path => moved.push(path);
  assert.match(moveVoiceFile([], null, 1, pick), /ありません/);
  assert.match(moveVoiceFile(files, null, -1, pick), /ありません/);
  assert.match(moveVoiceFile(files, null, 1, pick), /1 \/ 2/);
  assert.match(moveVoiceFile(files, "first", -1, pick), /ありません/);
  assert.match(moveVoiceFile(files, "first", 1, pick), /2 \/ 2/);
  assert.match(moveVoiceFile(files, "last", 1, pick), /最後/);
  assert.match(moveVoiceFile(files, "last", -1, pick), /1 \/ 2/);
  assert.deepEqual(moved, ["first", "last", "first"]);
});

test("voice tags separate AI suggestions, old reviews and published replies without exposing pending text", async () => {
  const { commentTag, suggestionTag, notePrefix } = await import("../client/voice-notes.ts");
  const location = { path: "lib/a.ts", side: "LEFT", line: 18, startLine: 15 };
  const parse = tag => JSON.parse(tag.slice(notePrefix.length));
  const ai = parse(suggestionTag({ ...location, body: "private draft" }, "重要", true, true));
  assert.deepEqual(ai, { path: "lib/a.ts", label: "AI の事前レビュー・重要 変更前 15〜18 行目 以前のコミット 対応済み" });
  assert.equal(commentTag(location, { pending: true }), undefined);
  const reply = parse(commentTag({ ...location, outdated: true, resolved: true }, { pending: false }));
  assert.match(reply.label, /投稿済みコメント 変更前 15〜18 行目 古い差分 解決済み/);
  assert.match(parse(commentTag({ ...location, line: null, wholeFile: true }, {})).label, /ファイル全体/);
});

test("the review asks for visible text only inside tagged bodies on the front screen", async t => {
  await import("./helpers/screens.mjs");
  const { visibleReview } = await import("../client/web.ts");
  const { noteTag } = await import("../client/voice-notes.ts");
  const { door, close } = setup();
  t.after(close);
  const part = (tag, text) => ({ getAttribute: () => tag, text });
  const root = {
    getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
    contains: node => node === root,
    querySelectorAll: selector => selector.includes("pr-voice-note:") ? [
      part(noteTag("AI の事前レビュー要約"), "要約"),
      part(noteTag("投稿済みコメント", "lib/a.ts"), "返信"),
      part(noteTag("投稿済みコメント", "lib/b.ts"), undefined),
      part(noteTag("投稿済みコメント", ".env"), "unexpected"),
      part("input", "unexpected"),
    ] : [],
  };
  globalThis.document = { hasFocus: () => true, querySelector: () => null, elementFromPoint: () => root };
  t.after(() => { delete globalThis.document; });
  t.after(registerVoiceReview(read => visibleReview(root, "local", 5, "overview", null, read)));
  const get = door().getVoiceContext;
  assert.equal(get().notes, undefined);
  const read = part => { assert.notEqual(part.text, "unexpected"); return part.text; };
  assert.deepEqual(get(read).notes, [
    { label: "AI の事前レビュー要約", path: undefined, text: "要約" },
    { label: "投稿済みコメント", path: "lib/a.ts", text: "返信" },
  ]);
  globalThis.document.hasFocus = () => false;
  assert.equal(get(() => assert.fail("background")), null);
});

test("a named voice jump must match the foreground repository, number and host", t => {
  const { door, close } = setup();
  t.after(close);
  const pr = { host: "github.com", owner: "sample", repo: "app", number: 4 };
  const jump = { path: "app.ts", line: 31, headSha: "a".repeat(40) };
  const go = door().navigateVoice;
  const moves = [];
  t.after(registerVoiceNavigation({ hostId: "local", pr, step: assert.fail,
    jump(value) { moves.push(value); return "移動"; } }));
  assert.equal(go("other", jump, pr), null);
  assert.equal(go("local", jump, { ...pr, repo: "other" }), null);
  assert.equal(go("local", jump, pr), "移動");
  assert.deepEqual(moves, [jump]);
});

test("voice guidance preserves the cancellation signal and stays inside one PR", t => {
  const { door, close } = setup();
  t.after(close);
  const pr = { host: "github.com", owner: "sample", repo: "app", number: 8 };
  const abort = new AbortController();
  const request = { path: "example.ts", line: 3, headSha: "a".repeat(40), guide: { end: 5, old: false, signal: abort.signal } };
  let active = false;
  const screen = { hostId: "local", pr, step: assert.fail, jump({ guide }) {
    active = true;
    guide.signal.addEventListener("abort", () => { active = false; });
    return "強調";
  } };
  t.after(registerVoiceNavigation(screen));
  const go = door().navigateVoice;
  const other = registerVoiceNavigation({ ...screen });
  assert.equal(go("local", request, pr), null);
  other();
  assert.equal(go("local", request, { ...pr, number: 9 }), null);
  assert.equal(active, false);
  assert.equal(go("local", request, pr), "強調");
  assert.equal(active, true);
  abort.abort();
  assert.equal(active, false);
});
