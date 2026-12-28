import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createController } from "../client/controller.ts";
import { call } from "../shared/call.ts";

const first = randomUUID();
const other = randomUUID();
const pr = { kind: "pr", number: 4, path: "index.ts", line: 24, text: "りんご" };
const job = { kind: "job", number: 6, text: "みかん" };

// Drive the real screen sampler and heartbeat. Only the browser and the RPC transport are fakes.
function app(t) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const a = {
    requests: [], errors: [], bars: [], reads: [], frame: pr,
    actions: () => a.requests.map(r => r.action),
    updates: () => a.requests.filter(r => r.action === "update").map(r => r.value),
    async tick(ms = 360) { t.mock.timers.tick(ms); await flush(); },
    start: (agent = first, mode) => a.calls.start(agent, "local", "相談", message => a.errors.push(message), mode),
  };
  const client = {
    async rpc(contract, data) {
      assert.equal(contract, call);
      a.requests.push(contract.input.parse(data));
      const reply = await a.handle?.(data);
      return contract.output.parse(reply ?? (data.action === "start" ? { answer: "answer" } : {}));
    },
  };
  a.calls = createController(client, {
    sessionId: randomUUID,
    readFrame(_, host) { a.reads.push(host); return a.frame && { ...a.frame }; },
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
  assert.match(a.bar.state.context, /PR 4 index\.ts 24 行目/);
  assert.match(a.bar.state.detail, /りんご/);
  a.bar.toggleMic();
  a.bar.toggleShare();
  assert.equal(a.bar.state.mic, true);
  assert.equal(a.bar.state.sharing, false);
  assert.doesNotMatch(a.bar.state.detail, /りんご/);
  const reads = a.reads.length;
  a.frame = job;
  await a.tick(5000);
  assert.equal(a.reads.length, reads);
  assert.deepEqual(a.updates(), [pr, null]);
});

test("rapid navigation skips transient frames, coalesces identical frames and clears excluded screens", async (t) => {
  const a = app(t);
  await a.start();
  a.bar.toggleShare();
  await a.tick(359);
  assert.deepEqual(a.updates(), []);
  await a.tick(1);
  await a.tick(1080);
  assert.deepEqual(a.updates(), [pr]);
  a.frame = { kind: "chat", text: "一瞬だけ" };
  await a.tick();
  assert.doesNotMatch(a.bar.state.detail, /りんご|一瞬だけ/);
  a.frame = job;
  await a.tick();
  assert.deepEqual(a.updates(), [pr]);
  await a.tick();
  assert.match(a.bar.state.detail, /みかん/);
  a.frame = null;
  await a.tick();
  await a.tick(1080);
  assert.deepEqual(a.updates(), [pr, job, null]);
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
  assert.deepEqual(a.updates(), [pr]);
  pending.resolve();
  await flush();
  assert.deepEqual(a.updates(), [pr, null]);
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
