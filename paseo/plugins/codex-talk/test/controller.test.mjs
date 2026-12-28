import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createController } from "../client/controller.ts";
import { call } from "../shared/call.ts";

const first = randomUUID();
const other = randomUUID();
const pr = { kind: "pr", number: 4, path: "index.ts", line: 24, text: "りんご" };
const place = { kind: "pr", number: pr.number };
const job = { kind: "job", number: 6, text: "みかん" };

// Drive the real screen sampler and heartbeat. Only the browser and the RPC transport are fakes.
function app(t) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const a = {
    tabs: [], links: [], requests: [], errors: [], bars: [], reads: [], frame: pr,
    actions: () => a.requests.map(r => r.action),
    updates: () => a.requests.filter(r => r.action === "update").map(r => r.value),
    async tick(ms = 360) { t.mock.timers.tick(ms); await flush(); },
    start: (agent = first, mode = "voice") => a.calls.start(agent, "local", "相談", message => a.errors.push(message), mode, "workspace", async link => a.links.push(link)),
  };
  const client = {
    workspaceLayout(id) { return { open: tab => a.tabs.push({ id, tab }) }; },
    async rpc(contract, data) {
      assert.equal(contract, call);
      a.requests.push(contract.input.parse(data));
      const reply = await a.handle?.(data);
      return contract.output.parse(reply ?? (data.action === "start" ? { answer: "answer" } : {}));
    },
  };
  a.calls = createController(client, {
    sessionId: randomUUID,
    picturePage: () => a.page ?? "home",
    capturePicture: (_, host, kind) => {
      assert.equal(host, "local");
      a.shots = (a.shots ?? 0) + 1;
      return { page: "home", kind, data: "/9j/AAAA" };
    },
    nativePreview: (_, signal, capture) => capture(),
    readFrame(_, host, waiting, source) {
      a.reads.push(host);
      if (a.reason) waiting?.(a.reason);
      if (a.source) source?.(a.source);
      return a.frame && { ...a.frame };
    },
    mountBar(actions) {
      const bar = { ...actions, removed: 0, update(state) { this.state = state; }, remove() { this.removed++; } };
      a.bars.push(bar);
      return a.bar = bar;
    },
    async connectAudio(opts) {
      a.audio = opts;
      if (a.denied) throw new Error("マイクを使えません");
      assert.equal(await opts.exchange("offer"), "answer");
      opts.signal.throwIfAborted();
      opts.onMic(true);
      opts.onReady();
      return { mute: muted => opts.onMic(!muted), reply: mode => a.output = mode };
    },
  });
  t.after(a.calls.stop);
  return a;
}

test("only the selected chat owns the call, including while connecting; a new call resets sharing", async (t) => {
  const a = app(t);
  const seen = [];
  const unsubscribe = a.calls.subscribe(() => seen.push(a.calls.snapshot()));
  const start = a.start();
  assert.equal(a.bar.state.phase, "接続中");
  a.bar.toggleShare();
  await a.start(other);
  await start;
  await a.start(other);
  assert.equal(a.bars.length, 1);
  assert.equal(a.bar.state.phase, "通話中");
  assert.equal(a.bar.state.sharing, false);
  await a.tick(4000);
  assert.deepEqual(a.reads, []);
  assert.deepEqual(a.actions(), ["start", "check"]);
  a.bar.toggleShare();
  await a.tick();
  a.calls.stop();
  assert.deepEqual(seen, [first, undefined]);
  assert.ok(a.requests.every(r => r.agentId === first && r.session === a.requests[0].session));
  unsubscribe();
  await a.start(other);
  assert.equal(a.calls.snapshot(), other);
  assert.notEqual(a.requests.at(-1).session, a.requests[0].session);
  assert.equal(a.bar.state.sharing, false);
  assert.deepEqual(seen, [first, undefined]);
});

test("the mic and sharing switch independently, with the actual shared excerpt in the bar", async (t) => {
  const a = app(t);
  await a.start();
  a.bar.toggleMic();
  a.bar.toggleShare();
  await a.tick();
  assert.equal(a.bar.state.mic, false);
  assert.equal(a.bar.state.sharing, true);
  assert.match(a.bar.state.context, /PR 4$/);
  assert.doesNotMatch(a.bar.state.detail, /りんご/);
  a.bar.toggleMic();
  a.bar.toggleShare();
  assert.equal(a.bar.state.mic, true);
  assert.equal(a.bar.state.sharing, false);
  assert.doesNotMatch(a.bar.state.detail, /りんご/);
  const reads = a.reads.length;
  a.frame = job;
  await a.tick(5000);
  assert.equal(a.reads.length, reads);
  assert.deepEqual(a.updates(), [place, null]);
});

test("rapid navigation skips transient frames, coalesces identical frames and clears excluded screens", async (t) => {
  const a = app(t);
  await a.start();
  a.bar.toggleShare();
  await a.tick(359);
  assert.deepEqual(a.updates(), []);
  await a.tick(1);
  await a.tick(1080);
  assert.deepEqual(a.updates(), [place]);
  a.frame = { kind: "chat", text: "一瞬だけ" };
  await a.tick();
  assert.doesNotMatch(a.bar.state.detail, /りんご|一瞬だけ/);
  a.frame = job;
  await a.tick();
  assert.deepEqual(a.updates(), [place]);
  await a.tick();
  assert.match(a.bar.state.detail, /みかん/);
  a.frame = null;
  await a.tick();
  await a.tick(1080);
  assert.deepEqual(a.updates(), [place, job, null]);
  assert.doesNotMatch(a.bar.state.detail, /みかん/);
  assert.equal(a.bar.state.sharing, true);
  assert.equal(a.calls.snapshot(), first);
  assert.ok(a.reads.every(host => host === "local"));
  assert.ok(a.requests.every(r => r.agentId === first && r.session === a.requests[0].session));
});

test("re-enabling sharing just before the old tick still waits for a stable frame", async (t) => {
  const a = app(t);
  await a.start();
  a.bar.toggleShare();
  await a.tick(100);
  a.bar.toggleShare();
  await a.tick(259);
  a.bar.toggleShare();
  await a.tick(1);
  assert.deepEqual(a.updates(), []);
  a.frame = job;
  await a.tick(359);
  await a.tick();
  assert.deepEqual(a.updates(), [job]);
});

test("switching off while an update is in flight clears it after delivery without restoring the bar", async (t) => {
  const a = app(t);
  const pending = Promise.withResolvers();
  a.handle = r => r.value ? pending.promise : undefined;
  await a.start();
  a.bar.toggleShare();
  await a.tick();
  a.bar.toggleShare();
  await a.tick(2000);
  assert.deepEqual(a.updates(), [place]);
  pending.resolve();
  await flush();
  assert.deepEqual(a.updates(), [place, null]);
  assert.equal(a.bar.state.sharing, false);
  assert.doesNotMatch(a.bar.state.detail, /りんご/);
});

test("losing the acknowledgement after switching off must clear the memo or end the call", async (t) => {
  const a = app(t);
  const pending = Promise.withResolvers();
  a.handle = r => r.value ? pending.promise : undefined;
  await a.start();
  a.bar.toggleShare();
  await a.tick();
  a.bar.toggleShare();
  pending.reject(new Error("応答なし"));
  await flush();
  await a.tick();
  assert.ok(a.audio.signal.aborted || a.updates().at(-1) === null);
});

test("a late start reply can only stop its own session, never a subsequent call", async (t) => {
  const a = app(t);
  const pending = Promise.withResolvers();
  a.handle = r => r.agentId === first && r.action === "start" ? pending.promise : undefined;
  const start = a.start();
  const old = a.audio;
  a.bar.stop();
  assert.ok(old.signal.aborted);
  assert.equal(a.bar.removed, 1);
  assert.deepEqual(a.actions(), ["start", "stop"]);
  await a.start(other);
  pending.resolve({ answer: "answer" });
  await start;
  old.onDisconnect("古い通話");
  assert.equal(a.calls.snapshot(), other);
  assert.equal(a.bar.removed, 0);
  assert.ok(a.requests.filter(r => r.action === "stop").every(r => r.session === a.requests[0].session));
  assert.deepEqual(a.errors, []);
});

test("a denied microphone leaves no pending call or stop request", async (t) => {
  const a = app(t);
  a.denied = true;
  await a.start();
  assert.deepEqual(a.requests, []);
  assert.equal(a.calls.snapshot(), undefined);
  assert.equal(a.bar.removed, 1);
  assert.deepEqual(a.errors, ["マイクを使えません"]);
});

test("a pending connection check never overlaps another and cannot interrupt a later call", async (t) => {
  const a = app(t);
  const pending = Promise.withResolvers();
  a.handle = r => r.action === "check" ? pending.promise : undefined;
  await a.start();
  await a.tick(4000);
  await a.tick(8000);
  assert.deepEqual(a.actions(), ["start", "check"]);
  a.bar.stop();
  await a.start(other);
  pending.reject(new Error("前の通話で切断"));
  await flush();
  assert.equal(a.calls.snapshot(), other);
  assert.equal(a.bar.removed, 0);
  assert.deepEqual(a.errors, []);
});

for (const cause of ["disconnect", "check", "update"]) {
  test(cause + " failure releases the bar, mic, screen reader and heartbeat exactly once", async (t) => {
    const a = app(t);
    a.handle = r => { if (r.action === cause) throw new Error("通信失敗"); };
    await a.start();
    a.bar.toggleShare();
    await a.tick();
    if (cause === "disconnect") a.audio.onDisconnect("音声切断");
    if (cause === "check") await a.tick(4000);
    assert.equal(a.calls.snapshot(), undefined);
    assert.ok(a.audio.signal.aborted);
    const reads = a.reads.length, count = a.requests.length;
    a.audio.onDisconnect("重複");
    a.calls.stop();
    await a.tick(12000);
    assert.equal(a.bar.removed, 1);
    assert.equal(a.requests.length, count);
    assert.equal(a.reads.length, reads);
    assert.equal(a.actions().filter(action => action === "stop").length, 1);
    assert.equal(a.errors.length, 1);
  });
}

test("the other key or bar changes only the output, the matching key stops", async t => {
  const a = app(t);
  await a.start(first, "text");
  assert.equal(a.audio.replyMode, "text");
  assert.equal(a.bar.state.mode, "text");
  a.bar.toggleShare();
  a.bar.toggleMic();
  await a.tick();
  a.audio.onReply("いちじく");
  assert.equal(a.bar.state.reply, "いちじく");
  a.bar.toggleReply();
  assert.equal(a.output, "voice");
  assert.equal(a.bar.state.mic, false);
  a.calls.shortcut("text");
  assert.equal(a.output, "text");
  assert.equal(a.bar.state.sharing, true);
  assert.equal(a.bar.state.reply, "いちじく");
  a.audio.onReply("みかん");
  assert.equal(a.bar.state.reply, "みかん");
  a.calls.shortcut("text");
  assert.equal(a.calls.snapshot(), undefined);
  assert.deepEqual(a.actions(), ["start", "update", "stop"]);
  await a.start();
  assert.equal(a.bar.state.reply, "");
  assert.equal(a.bar.state.mode, "voice");
});

test("the voice controls move only while live and leave sharing, the reply mode and call owner alone", async t => {
  const a = app(t);
  const location = { pathname: "/h/local/plugin/pr-review/surface/pr", search: "?param.owner=x&param.repo=y&param.number=9" };
  const document = { hasFocus: () => true, querySelectorAll: () => [] };
  const steps = [];
  const review = { navigateVoice: (_, action) => { steps.push(action); return "ファイル 2 / 3"; } };
  Object.assign(globalThis, { document, location, __paseoPluginDoors: { "pr-review": review } });
  t.after(() => { delete globalThis.location; delete globalThis.document; delete globalThis.__paseoPluginDoors; });
  await a.start(first, "text");
  await a.audio.onUtterance("次のファイルへ");
  assert.equal(a.bar.state.notice, "ファイル 2 / 3");
  assert.equal(a.bar.state.mode, "text");
  assert.equal(a.bar.state.sharing, false);
  assert.equal(a.calls.snapshot(), first);
  a.bar.toggleMic();
  await a.audio.onUtterance("前のファイルへ");
  a.bar.toggleMic();
  await a.audio.onUtterance("元のチャットに戻って");
  assert.deepEqual(a.links, ["paseo://h/local/workspace/workspace"]);
  assert.deepEqual(a.tabs, [{ id: "workspace", tab: { panelId: "paseo/agent", params: { agentId: first } } }]);
  assert.deepEqual(a.actions(), ["start"]);
  assert.deepEqual(a.reads, []);
  review.navigateVoice = () => { throw Error("unavailable"); };
  await a.audio.onUtterance("次のファイルへ");
  assert.match(a.bar.state.notice, /開けません/);
  assert.equal(a.calls.snapshot(), first);
  a.calls.stop();
  await a.audio.onUtterance("元のチャットに戻って");
  assert.equal(a.tabs.length, 1);
  assert.deepEqual(steps, ["next"]);
});

test("a spoken request previews locally; only a second explicit command shares one still", async t => {
  const a = app(t);
  await a.start();
  const say = a.audio.onUtterance;
  await say("画面全体を見て");
  assert.equal(a.shots, undefined);
  a.bar.toggleShare();
  for (const words of ["この画面を見てほしくない", "「この画像を見て」と書いて", "画像を送って"]) await say(words);
  assert.equal(a.shots, undefined);
  await say("この画面を見て。");
  assert.equal(a.bar.state.still.preview.kind, "window");
  await say("キャンセル");
  assert.equal(a.bar.state.still.preview, undefined);
  assert.deepEqual(a.actions(), ["start"]);
  await say("このイラストを見て");
  assert.equal(a.bar.state.still.preview.kind, "image");
  const reading = { model: "image-1", elapsedMs: 1280 };
  a.handle = data => data.action === "picture" ? { description: "橙色の地に黒い文字", reading } : {};
  await say("画像を送って");
  await say("画像を送って");
  await a.tick();
  await a.tick();
  assert.equal(a.actions().filter(x => x === "picture").length, 1);
  assert.deepEqual(a.updates().at(-1), { kind: "picture", text: "橙色の地に黒い文字" });
  assert.deepEqual(a.bar.state.still.reading, reading);
  a.bar.cancelPicture();
  await a.tick();
  await a.tick();
  assert.deepEqual(a.updates().at(-1), place);
});

test("a native retake goes back to preview; navigation, muting or sharing off invalidate it", async t => {
  const a = app(t);
  await a.start();
  a.bar.toggleShare();
  a.handle = data => data.action === "capture" ? { image: "/9j/BBBB" } : {};
  await a.audio.onUtterance("画面全体を見て");
  await a.bar.retake();
  assert.equal(a.bar.state.still.preview.data, "/9j/BBBB");
  assert.deepEqual(a.actions(), ["start", "capture"]);
  a.page = "other";
  await a.bar.sendPicture();
  assert.equal(a.bar.state.still.preview, undefined);
  a.page = "home";
  for (const toggle of [a.bar.toggleMic, a.bar.toggleShare]) {
    await a.audio.onUtterance("この画像を見て");
    assert.ok(a.bar.state.still.preview);
    toggle();
    assert.equal(a.bar.state.still.preview, undefined);
    toggle();
    await a.bar.sendPicture();
  }
  assert.ok(!a.actions().includes("picture"));
});

test("sharing off aborts a read; its late result cannot replace the live text", async t => {
  const a = app(t);
  await a.start();
  a.bar.toggleShare();
  const pending = Promise.withResolvers();
  a.handle = data => data.action === "picture" ? pending.promise : {};
  await a.audio.onUtterance("この画面を見て");
  const sending = a.bar.sendPicture();
  a.bar.toggleShare();
  assert.ok(a.actions().includes("cancelPicture"));
  a.bar.toggleShare();
  pending.resolve({ description: "古い説明" });
  await sending;
  await a.tick();
  await a.tick();
  assert.equal(a.bar.state.still.pinned, false);
  assert.deepEqual(a.updates(), [place]);
});

test("a preview times out and a late confirmation sends no image", async t => {
  const a = app(t);
  await a.start();
  a.bar.toggleShare();
  await a.audio.onUtterance("画面全体を見て");
  assert.ok(a.bar.state.still.preview);
  await a.tick(30001);
  assert.equal(a.bar.state.still.preview, undefined);
  await a.audio.onUtterance("画像を送って");
  assert.ok(!a.actions().includes("picture"));
});

test("text starts only on connection and continues across mute, without any image", async t => {
  const a = app(t);
  a.handle = data => data.action === "start" ? { answer: "answer", shareText: true } : {};
  const start = a.start();
  assert.deepEqual(a.reads, []);
  await start;
  assert.equal(a.bar.state.sharing, true);
  a.bar.toggleMic();
  await a.audio.onUtterance("この画像を見て");
  await a.tick();
  assert.deepEqual(a.updates(), [place]);
  assert.equal(a.shots, undefined);
  a.bar.toggleMic();
  assert.equal(a.bar.state.mic, true);
  a.bar.toggleShare();
  await a.tick();
  assert.deepEqual(a.updates(), [place, null]);
});

test("an explicit repeat sends only the previous image, overrides once, and forgets on sharing off", async t => {
  const a = app(t);
  await a.start();
  a.bar.toggleShare();
  a.handle = data => data.action === "picture" ? { description: "文字" } : {};
  const say = a.audio.onUtterance;
  const photos = () => a.requests.filter(x => x.action === "picture");
  await say("さっきの画像をもう一回");
  assert.equal(photos().length, 0);
  await say("この画面を見て");
  await a.bar.sendPicture();
  await say("さっきの画像をアストラでもう一回送ってほしくない");
  assert.equal(photos().length, 1);
  await say("さっきの画像を Astra でもう一回。");
  await flush();
  await say("同じ画像をもう一度見て");
  await flush();
  assert.equal(a.shots, 1);
  assert.deepEqual(photos().map(x => x.override), [undefined, "astra", undefined]);
  assert.ok(photos().every(x => x.data === photos()[0].data));
  a.bar.toggleShare();
  a.bar.toggleShare();
  await say("さっきの画像をアストラでもう一回");
  assert.equal(photos().length, 3);
});

test("a temporary call follows the PR list into a diff and explains skipped samples locally", async t => {
  const a = app(t);
  a.handle = data => data.action === "start" ? { answer: "answer", shareText: true } : undefined;
  a.frame = { kind: "prs" };
  await a.start("pr-review");
  await a.tick();
  assert.equal(a.bar.state.context, "PR 一覧");
  a.frame = null;
  a.reason = "前面の PR を確認できません";
  await a.tick();
  assert.equal(a.bar.state.context, a.reason);
  a.reason = "安全チェックで PR の共有を一時停止中";
  await a.tick();
  assert.equal(a.bar.state.context, a.reason);
  a.reason = "";
  a.frame = pr;
  await a.tick(720);
  assert.match(a.bar.state.context, /PR 4$/);
  assert.deepEqual(a.updates(), [{ kind: "prs" }, null, place]);
  assert.ok(a.requests.every(r => r.agentId === "pr-review"));
});

test("PR background delivery follows the switch and never posts a late patch after sharing stops", async t => {
  const a = app(t);
  const pending = Promise.withResolvers();
  let loads = 0;
  a.source = {
    ref: { host: "github.com", owner: "sample", repo: "project", number: pr.number },
    headSha: "a".repeat(40), files: [{ path: "index.ts", hasPatch: true }], truncated: false,
    load() { loads++; return pending.promise; },
  };
  await a.start("pr-review");
  await a.tick(720);
  assert.equal(loads, 0);
  a.bar.toggleShare();
  await a.tick();
  assert.equal(loads, 1);
  a.bar.toggleShare();
  pending.resolve({ patch: "+late", stale: false });
  await flush();
  assert.ok(!a.actions().includes("review"));
  a.bar.toggleShare();
  await a.tick();
  assert.match(a.bar.state.context, /PR 差分 1\/1/);
  a.frame = { ...pr, line: 33 };
  await a.tick(720);
  assert.equal(a.actions().filter(action => action === "review").length, 1);
  assert.equal(a.updates().at(-1).line, undefined);
  await a.audio.onUtterance("今ここを見て");
  await flush();
  assert.equal(a.updates().at(-1).line, 33);
});

function reviewApp(t) {
  const a = app(t);
  const location = { pathname: "/h/local/plugin/pr-review/surface/pr", search: "?param.owner=x&param.repo=y&param.number=4" };
  const document = { hasFocus: () => true, querySelectorAll: () => [] };
  const moves = [];
  const review = { navigateVoice(_, action) { moves.push(action); return "index.ts 24 行目"; } };
  Object.assign(globalThis, { document, location, __paseoPluginDoors: { "pr-review": review } });
  t.after(() => { delete globalThis.location; delete globalThis.document; delete globalThis.__paseoPluginDoors; });
  const source = a.source = {
    ref: { host: "github.com", owner: "x", repo: "y", number: 4 },
    headSha: "a".repeat(40), files: [{ path: "index.ts", hasPatch: true }], truncated: false,
    async load() { return { patch: "@@ -0,0 +24,2 @@\n+a\n+b", stale: false }; },
  };
  return { a, source, moves };
}

test("PR cursor movement during playback stays local until a pointing utterance or button press", async t => {
  const { a } = reviewApp(t);
  await a.start("pr-review");
  a.bar.toggleShare();
  await a.tick();
  assert.equal(a.bar.state.canShareHere, true);
  for (let line = 1; line <= 16; line++) {
    a.frame = { ...pr, line, pointed: true, text: "メモ" + line };
    a.audio.onReply("ここは" + line, false, true);
    await a.tick(1080);
  }
  for (const text of ["ありがとう", "ここまでありがとう", "ここを送らないで", "ここは共有しないで", "カーソルを動かすと音が途切れる", "PR全体を説明して"]) {
    await a.audio.onUtterance(text);
  }
  await flush();
  assert.deepEqual(a.updates(), [{ ...place, review: 1 }]);
  assert.equal(a.actions().filter(action => action === "review").length, 1);
  assert.doesNotMatch(a.bar.state.detail, /メモ/);
  a.frame = { ...pr, line: 17, pointed: true, text: "指摘の本文" };
  await a.audio.onUtterance("今、ここを見て。");
  await flush();
  assert.deepEqual(a.updates().at(-1), { ...a.frame, review: 1 });
  assert.match(a.bar.state.detail, /指定箇所 1/);
  assert.match(a.bar.state.detail, /最後に送った位置 .*17 行目\n指摘の本文/);
  a.frame = pr;
  await a.tick(1440);
  assert.equal(a.updates().length, 2);
  await a.audio.onUtterance("このコメントの意味は？");
  await flush();
  a.bar.shareHere();
  await flush();
  assert.equal(a.updates().length, 4);
  assert.equal(a.updates().at(-1).line, 24);
  a.bar.toggleShare();
  await flush();
  assert.doesNotMatch(a.bar.state.detail, /りんご|指摘/);
  assert.equal(a.updates().at(-1), null);
});

test("on-demand PR snapshots respect the active revision, failed safety checks and queued cancellation", async t => {
  const { a, source } = reviewApp(t);
  await a.start("pr-review");
  a.bar.toggleShare();
  await a.tick();
  a.source = { ...source, headSha: "b".repeat(40) };
  a.bar.shareHere();
  a.source = source;
  a.frame = null;
  a.reason = "PR 共有停止";
  a.bar.shareHere();
  assert.match(a.bar.state.notice, /共有停止/);
  a.frame = pr;
  a.reason = "";
  a.bar.shareHere();
  a.bar.toggleShare();
  a.bar.shareHere();
  await flush();
  assert.deepEqual(a.updates(), [{ ...place, review: 1 }, null]);
});

test("only a requested explanation follows the current streamed reply; stop, mute, sharing off and navigation cancel", async t => {
  const { a, source, moves } = reviewApp(t);
  await a.start("pr-review");
  a.bar.toggleShare();
  await a.tick();
  const ask = () => a.audio.onUtterance("ここを解説して");
  const answer = "index.tsの24〜25行目";
  a.audio.onReply(answer, false, true);
  assert.equal(moves.length, 0);
  await ask();
  assert.equal(moves.length, 1); // No reply yet.
  a.audio.onReply("index.tsの25行目", false, false);
  a.audio.onReply("ジョブ一覧を開いて", false, true);
  assert.equal(moves.length, 1);
  a.audio.onReply(answer, false, true);
  await a.audio.onUtterance("  ");
  a.audio.onReply(answer + "の定数です。", true, true);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].line, 24);
  assert.equal(moves[0].guide.signal.aborted, false);
  a.bar.stopGuide();
  assert.equal(moves[0].guide.signal.aborted, true);
  assert.equal(a.bar.state.guide, undefined);
  a.audio.onReply("index.tsの25行目", true, true);
  assert.equal(moves.length, 1);
  await ask();
  a.audio.onReply(answer, true);
  await a.tick(30000);
  assert.ok(moves.at(-1).guide.signal.aborted);
  await ask();
  a.audio.onReply(answer);
  a.bar.toggleMic();
  assert.ok(moves.at(-1).guide.signal.aborted);
  a.bar.toggleMic();
  await ask();
  a.source = { ...source, headSha: "b".repeat(40) };
  a.audio.onReply("index.tsの25行目");
  assert.equal(moves.length, 4);
  assert.ok(moves.at(-1).guide.signal.aborted);
  a.source = source;
  await ask();
  a.audio.onReply(answer);
  a.bar.toggleShare();
  assert.equal(moves.length, 5);
  assert.ok(moves.at(-1).guide.signal.aborted);
  assert.equal(a.bar.state.phase, "通話中");
});

test("a guide requested before the first stable sample waits for delivery; changing PR or cancelling discards it", async t => {
  const { a, moves } = reviewApp(t);
  let pending = Promise.withResolvers();
  a.source.load = () => pending.promise;
  const patch = { patch: "@@ -23 +23,2 @@\n line\n+added", stale: false };
  await a.start("pr-review");
  a.bar.toggleShare();
  await a.audio.onUtterance("移動しながら喋って");
  assert.match(a.bar.state.guide, /準備/);
  await a.tick();
  assert.equal(moves.length, 0);
  a.bar.stopGuide();
  pending.resolve(patch);
  await flush();
  assert.equal(moves.length, 0);
  assert.equal(a.bar.state.canGuide, true);
  a.bar.toggleShare();
  await flush();
  pending = Promise.withResolvers();
  a.bar.toggleShare();
  await a.audio.onUtterance("解説して");
  await a.tick();
  a.source = { ...a.source, headSha: "f".repeat(40) };
  await a.tick();
  pending.resolve(patch);
  await a.tick();
  assert.equal(moves.length, 0);
  assert.equal(a.bar.state.guide, undefined);
  a.bar.toggleShare();
  await flush();
  a.bar.toggleShare();
  await a.audio.onUtterance("コードを見せながら教えて");
  await a.tick();
  assert.deepEqual(moves.map(m => m.line), [24]);
});

test("button follows across replies, moves to the next change and clears the mark even without a spoken citation", async t => {
  const { a, source, moves } = reviewApp(t);
  source.files.push({ path: "other.ts", hasPatch: true });
  await a.start("pr-review");
  a.bar.startGuide();
  assert.equal(moves.length, 0);
  a.bar.toggleShare();
  await a.tick();
  a.bar.startGuide();
  assert.equal(moves[0].path, "index.ts");
  await a.audio.onUtterance("何が変わった？");
  a.audio.onReply("差分を見ていきましょう", true);
  await a.tick(13000);
  assert.ok(!moves[0].guide.signal.aborted);
  a.bar.nextGuide();
  assert.equal(moves[1].path, "other.ts");
  await a.audio.onUtterance("自動移動を止めて");
  assert.ok(moves[1].guide.signal.aborted);
  assert.equal(a.bar.state.guide, undefined);
  a.bar.startGuide();
  await a.audio.onUtterance("次の箇所へ");
  assert.equal(moves.at(-1).path, "other.ts");
});

test("temporary feedback is editable and never sent by a transcript or an assistant turn", async t => {
  const a = app(t);
  await a.start("pr-review");
  await a.audio.onUtterance("行の色をもっと濃くしたい");
  a.audio.onReply("改善点を残して", true);
  assert.equal(a.bar.state.feedback, undefined);
  await a.audio.onUtterance("改善点を残して");
  const pending = a.bar.state.feedback;
  assert.equal(pending.text, "行の色をもっと濃くしたい");
  await a.audio.onUtterance("チャットに送って");
  assert.deepEqual(a.actions(), ["start"]);
  const target = randomUUID();
  await pending.submit("chat", "色を見直して", target);
  assert.equal(a.requests.at(-1).target, target);
  assert.equal(a.requests.at(-1).body, "色を見直して");
  a.bar.closeFeedback();
  assert.equal(a.bar.state.feedback, undefined);
  await assert.rejects(pending.submit("chat", "追加", target));
  a.calls.stop();
  await a.start();
  a.bar.openFeedback();
  assert.equal(a.bar.state.feedback, undefined);
});

test("automated narration across distant rows sends no extra screen context or PR patches", async t => {
  const { a, moves, source } = reviewApp(t);
  source.load = async () => ({ patch: "@@ -0,0 +1,2 @@\n+a\n+b\n@@ -1198,0 +1199,2 @@\n+x\n+y", stale: false });
  await a.start("pr-review");
  assert.equal(a.audio.reviewCall, true);
  a.bar.toggleShare();
  await a.tick();
  await a.audio.onUtterance("この差分全体を順番に解説して");
  let reply = "";
  for (const point of [1, 2, 1, 2]) {
    reply += !reply ? "まず、インデックスでは初期設定を変えます。"
      : "次に、" + (point === 1 ? 1 : 1199) + "行目では、この行を見てください。";
    a.audio.onReply(reply, false, true);
    a.frame = { ...pr, pointed: true, line: moves.at(-1).line };
    await a.tick(2160);
  }
  assert.deepEqual(moves.map(m => m.line), [1, 1199, 1, 1199]);
  assert.deepEqual(a.actions(), ["start", "update", "review", "check", "check"]);
  assert.match(a.bar.state.detail, /画面 1 · PR 差分 1 · 指定箇所 0 · 解除 0/);
  await a.audio.onUtterance("今ここを見て");
  await flush();
  assert.equal(a.updates().at(-1).line, 1199);
  assert.match(a.bar.state.detail, /指定箇所 1/);
});

test("a natural tour introduction can lead an ephemeral review without turn.done from the user; stopping blocks late cues", async t => {
  const { a, moves, source } = reviewApp(t);
  source.load = async () => ({ patch: "@@ -0,0 +1,2 @@\n+a\n+b\n@@ -1198,0 +1199,2 @@\n+x\n+y", stale: false });
  await a.start("pr-review");
  a.bar.toggleShare();
  await a.tick();
  a.audio.onReply("ポイント4、範囲外です。", false, true);
  a.audio.onReply("まず、インデックスでは", false, false);
  a.audio.onReply("まず、インデックスの1行", false, true);
  assert.equal(moves.length, 0);
  a.audio.onReply("まず、インデックスでは画面を準備します。", false, true);
  a.audio.onReply("まず、インデックスでは画面を準備します。次に、1199行目では長さを確認します。", true, true);
  assert.deepEqual(moves.map(m => [m.line, m.guide.end]), [[1, 2], [1199, 1199]]);
  await flush();
  assert.doesNotMatch(a.bar.state.guide, /ポイント/);
  a.bar.previousGuide();
  assert.equal(moves.at(-1).line, 1);
  a.bar.stopGuide();
  a.audio.onReply("続いてインデックスの1199行目では", true, true);
  assert.equal(moves.length, 3);
  await a.audio.onUtterance("もう一度解説して");
  assert.equal(moves.length, 4);
  a.calls.stop();
  await a.start();
  a.bar.toggleShare();
  await a.tick();
  a.audio.onReply("まず、インデックスの1199行目では", true, true);
  assert.equal(moves.length, 4);
});

test("a partial PR exclusion changes the call bar without changing the shared bytes", async t => {
  const a = app(t);
  await a.start("pr-review");
  a.bar.toggleShare();
  await a.tick();
  a.reason = "コメント1件を除外（認証情報の疑い）";
  await a.tick();
  assert.match(a.bar.state.context, /コメント1件を除外.*PR 4/);
  assert.ok(a.bar.state.detail.includes(a.reason));
  assert.deepEqual(a.updates(), [place]);
  a.reason = "";
  await a.tick();
  assert.doesNotMatch(a.bar.state.context, /除外/);
  assert.deepEqual(a.updates(), [place]);
});
