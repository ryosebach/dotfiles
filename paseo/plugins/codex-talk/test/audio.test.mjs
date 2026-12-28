import assert from "node:assert/strict";
import { setImmediate as nextTick } from "node:timers/promises";
import { test } from "node:test";
import { connectAudio, mountBar, supported } from "../client/web.ts";

function fire(target, type) {
  target.dispatchEvent(new Event(type));
}

class Element extends EventTarget {
  children = [];
  attributes = {};
  setAttribute(key, value) { this.attributes[key] = value; }
  append(...nodes) { this.children.push(...nodes); }
  remove() { this.removed = true; }
  set innerHTML(_) { assert.fail("Markup must never be evaluated"); }
}

// A separate browser per test. No system audio devices, network or Paseo daemon.
function browser(t) {
  const page = new EventTarget();
  const mic = Object.assign(new EventTarget(), {
    enabled: true, muted: false, readyState: "live", stops: 0,
    stop() { this.stops++; this.readyState = "ended"; },
  });
  const stream = { getTracks: () => [mic], getAudioTracks: () => [mic] };
  const mediaDevices = { getUserMedia: async () => stream };
  const channel = new EventTarget();
  const remote = new EventTarget();
  const speaker = Object.assign(new EventTarget(), {
    play: async () => {},
    pause() { this.paused = true; },
  });
  const peer = Object.assign(new EventTarget(), {
    iceGatheringState: "complete",
    connectionState: "new",
    createDataChannel(label) { assert.equal(label, "oai-events"); return channel; },
    addTrack(track) { this.sent = track; },
    async createOffer() { return { sdp: "local" }; },
    async setLocalDescription(offer) { this.localDescription = offer; },
    async setRemoteDescription(answer) {
      this.answer = answer;
      this.ontrack({ track: remote, receiver: this.receiver });
      this.connectionState = "connected";
      fire(this, "connectionstatechange");
    },
    close() { this.connectionState = "closed"; fire(this, "connectionstatechange"); },
  });
  const body = new Element();
  const globals = {
    navigator: { platform: "MacIntel", maxTouchPoints: 0, mediaDevices },
    document: { body, createElement: () => new Element() },
    addEventListener: page.addEventListener.bind(page),
    Audio: function () { return speaker; },
    RTCPeerConnection: function () { return peer; },
    MediaStream: function (tracks) { this.tracks = tracks; },
  };
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]);
  }
  const owner = new AbortController();
  t.after(() => owner.abort());
  const events = [];
  function start(overrides = {}) {
    return connectAudio({
      signal: owner.signal,
      replyMode: "voice", onReply() {},
      onReady: () => events.push("ready"),
      onDisconnect: () => events.push("lost"),
      onMic: (on) => events.push(on),
      exchange: async (offer) => { assert.equal(offer, "local"); return "remote"; },
      ...overrides,
    });
  }
  function open() { channel.readyState = "open"; fire(channel, "open"); }
  function released() {
    assert.equal(peer.connectionState, "closed");
    assert.equal(mic.stops, 1);
    assert.equal(speaker.srcObject, null);
    assert.equal(speaker.paused, true);
  }
  return { page, mediaDevices, stream, mic, body, speaker, peer, channel, remote, owner, events, start, open, released };
}

test("review calls request playout headroom only when supported and preserve playback on rejection", async t => {
  const b = browser(t);
  const receiver = { jitterBufferTarget: null };
  b.peer.receiver = receiver;
  const call = b.start({ reviewCall: true });
  await nextTick();
  b.open();
  await call;
  assert.equal(receiver.jitterBufferTarget, 100);
  const locked = { set jitterBufferTarget(value) { throw Error("unsupported"); } };
  b.peer.ontrack({ track: b.remote, receiver: locked });
  b.peer.ontrack({ track: b.remote });
  assert.equal(b.speaker.srcObject.tracks[0], b.remote);
  assert.equal(b.mic.enabled, true);
  assert.equal(b.peer.connectionState, "connected");
});

test("opens the mic after playback and data are ready; muting never silences the reply", async (t) => {
  const b = browser(t);
  b.peer.receiver = { jitterBufferTarget: null };
  const playing = Promise.withResolvers();
  b.speaker.play = () => playing.promise;
  const call = b.start();
  await nextTick();
  assert.equal(b.peer.sent, b.mic);
  assert.equal(b.peer.receiver.jitterBufferTarget, null);
  assert.deepEqual(b.peer.answer, { type: "answer", sdp: "remote" });
  b.open();
  assert.equal(b.mic.enabled, false);
  assert.deepEqual(b.events, []);
  playing.resolve();
  const controls = await call;
  b.open();
  fire(b.page, "popstate");
  assert.deepEqual(b.events, [true, "ready"]);
  controls.mute(true);
  assert.equal(b.peer.sent.enabled, false);
  assert.equal(b.speaker.srcObject.tracks[0], b.remote);
  assert.ok(!b.speaker.paused);
  controls.mute(false);
  assert.equal(b.mic.enabled, true);
  b.mic.muted = true;
  fire(b.mic, "mute");
  assert.deepEqual(b.events.slice(-3), [false, true, false]);
  b.owner.abort();
  fire(b.channel, "close");
  controls.mute(false);
  b.released();
  assert.equal(b.events.at(-1), false);
});

test("cancelling during the permission prompt releases a late microphone and never sends an offer", async (t) => {
  const b = browser(t);
  const permission = Promise.withResolvers();
  b.mediaDevices.getUserMedia = () => permission.promise;
  let offered = false;
  const call = b.start({ exchange: () => { offered = true; } });
  b.owner.abort();
  await assert.rejects(call, { name: "AbortError" });
  permission.resolve(b.stream);
  await nextTick();
  b.released();
  assert.equal(offered, false);
  assert.deepEqual(b.events, []);
});

test("a denied microphone closes the peer without starting a call", async (t) => {
  const b = browser(t);
  b.mediaDevices.getUserMedia = async () => { throw new Error("denied"); };
  await assert.rejects(b.start(), /マイク/);
  assert.equal(b.peer.connectionState, "closed");
  assert.deepEqual(b.events, []);
});

test("an already cancelled call does not ask for permission", async (t) => {
  const b = browser(t);
  let asked = false;
  b.mediaDevices.getUserMedia = async () => { asked = true; return b.stream; };
  b.owner.abort();
  await assert.rejects(b.start(), { name: "AbortError" });
  assert.equal(asked, false);
});

test("pagehide during ICE gathering never starts a remote session", async (t) => {
  const b = browser(t);
  b.peer.iceGatheringState = "gathering";
  let offered = false;
  const call = b.start({ exchange: () => { offered = true; } });
  await nextTick();
  fire(b.page, "pagehide");
  await assert.rejects(call, /画面/);
  assert.equal(offered, false);
  b.released();
});

test("server errors survive negotiation cleanup", async (t) => {
  const b = browser(t);
  await assert.rejects(b.start({ exchange: async () => { throw new Error("再接続してください"); } }), /再接続/);
  b.released();
});

test("cancelling a delayed exchange ignores the answer", async (t) => {
  const b = browser(t);
  const answer = Promise.withResolvers();
  const call = b.start({ exchange: () => answer.promise });
  await nextTick();
  b.owner.abort();
  await assert.rejects(call, { name: "AbortError" });
  answer.resolve("too late");
  await nextTick();
  b.released();
  assert.equal(b.peer.answer, undefined);
});

test("a failing ready callback never leaves the microphone enabled", async (t) => {
  const b = browser(t);
  const call = b.start({ onReady: () => { throw new Error("rendering failed"); } });
  await nextTick();
  b.open();
  await assert.rejects(call, /通話/);
  b.released();
});

test("a stale playback failure cannot end the replacement track", async t => {
  const b = browser(t);
  const pending = Promise.withResolvers();
  b.speaker.play = () => pending.promise;
  const call = b.start();
  await nextTick();
  b.speaker.play = async () => {};
  const track = new EventTarget();
  b.peer.ontrack({ track });
  b.open();
  await call;
  pending.reject(Error("superseded"));
  fire(b.remote, "ended");
  await nextTick();
  assert.equal(b.peer.connectionState, "connected");
  assert.equal(b.speaker.srcObject.tracks[0], track);
  fire(track, "ended");
  b.released();
});

test("a stuck connection times out and stops recording", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const b = browser(t);
  const call = b.start();
  await nextTick();
  t.mock.timers.tick(45_000);
  await assert.rejects(call, /接続/);
  b.released();
});

test("failed output playback stops the mic and prevents readiness", async (t) => {
  const b = browser(t);
  b.speaker.play = async () => { throw new Error("blocked"); };
  await assert.rejects(b.start(), /再生/);
  b.open();
  b.released();
  assert.deepEqual(b.events, []);
});

for (const [target, event] of [["channel", "close"], ["page", "pagehide"], ["mic", "ended"], ["remote", "ended"], ["peer", "connectionstatechange"]]) {
  test(target + " " + event + " closes the call only once", async (t) => {
    const b = browser(t);
    const call = b.start();
    await nextTick();
    b.open();
    await call;
    if (target === "peer") b.peer.connectionState = "failed";
    fire(b[target], event);
    fire(b.channel, "error");
    b.released();
    assert.deepEqual(b.events, [true, "ready", "lost"]);
  });
}

test("the persistent bar uses plain text, independent controls, and no listeners after removal", (t) => {
  const b = browser(t);
  assert.equal(supported(), true);
  const clicked = [];
  const bar = mountBar({
    stop: () => clicked.push("stop"),
    toggleMic: () => clicked.push("mic"),
    startGuide: () => clicked.push("start"),
    shareHere: () => clicked.push("here"),
    nextGuide: () => clicked.push("next"),
    stopGuide: () => clicked.push("guide"),
    toggleReply: () => clicked.push("reply"),
    toggleShare: () => clicked.push("share"),
  });
  const state = { title: "<title>", phase: "接続中", mic: false, sharing: true, context: "PR 1", detail: "<image>&" };
  bar.update(state);
  const [root] = b.body.children;
  const [, row, reply, panel] = root.children;
  const [summary, mode, mic, share, stop] = row.children;
  assert.equal(root.attributes["data-codex-talk"], "");
  assert.equal(mic.attributes["aria-pressed"], "true");
  assert.equal(mic.attributes["aria-label"], "ミュートを解除");
  bar.update({ ...state, mic: true });
  assert.equal(mic.attributes["aria-pressed"], "false");
  assert.equal(mic.attributes["aria-label"], "マイクをミュート");
  assert.equal(share.attributes["aria-pressed"], "true");
  assert.equal(panel.hidden, true);
  fire(summary, "click");
  assert.equal(panel.hidden, false);
  assert.equal(panel.children[0].textContent, "<title>\n<image>&");
  assert.equal(reply.hidden, true);
  fire(mode, "click");
  bar.update({ ...state, mode: "text", reply: "<em>テスト</em>" });
  assert.equal(mode.textContent, "返答 文字");
  assert.equal(reply.hidden, false);
  assert.equal(reply.textContent, "<em>テスト</em>");
  bar.update({ ...state, mode: "voice" });
  assert.equal(reply.hidden, true);
  assert.equal(reply.textContent, "");
  bar.update({ ...state, still: { pinned: true, reading: { model: "image-1", elapsedMs: 1280 } } });
  assert.match(root.children.at(-1).children[1].textContent, /image-1 · 1.3 秒/);
  const guidance = root.children.at(-2);
  bar.update({ ...state, canGuide: true });
  assert.equal(guidance.children[1].hidden, false);
  assert.equal(guidance.children[2].hidden, true);
  const here = guidance.children.at(-1);
  assert.equal(here.hidden, true);
  bar.update({ ...state, canShareHere: true });
  assert.equal(here.hidden, false);
  fire(here, "click");
  bar.update({ ...state, canGuide: true });
  fire(guidance.children[1], "click");
  bar.update({ ...state, guide: "client.ts 8 行目" });
  assert.equal(guidance.children[1].hidden, true);
  assert.equal(guidance.hidden, false);
  assert.match(guidance.children[0].textContent, /client.ts 8 行目/);
  fire(guidance.children[3], "click");
  fire(guidance.children[4], "click");
  bar.update(state);
  assert.equal(guidance.hidden, true);
  fire(share, "click");
  fire(mic, "click");
  fire(stop, "click");
  bar.remove();
  fire(stop, "click");
  assert.deepEqual(clicked, ["reply", "here", "start", "next", "guide", "share", "mic", "stop"]);
  assert.ok(root.removed);
});

test("output measurements stay local to the open details and switching does not restart the call", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const b = browser(t);
  let count = 0;
  let standard = false;
  const bar = mountBar({
    async diagnostics() {
      count++;
      return { label: standard ? "標準" : "安定優先", alternate: standard ? "安定優先" : "標準", stats: "受信補間 4 回" };
    },
    async togglePlayback() { standard = !standard; },
  });
  const [, row, , panel] = b.body.children[0].children;
  const [, summary, , toggle] = panel.children;
  assert.equal(count, 0);
  fire(row.children[0], "click");
  await nextTick();
  assert.match(summary.textContent, /安定優先.*受信補間 4 回/);
  assert.equal(toggle.hidden, false);
  fire(toggle, "click");
  await nextTick();
  assert.match(summary.textContent, /標準/);
  t.mock.timers.tick(2000);
  await nextTick();
  assert.equal(count, 3);
  fire(row.children[0], "click");
  t.mock.timers.tick(4000);
  assert.equal(count, 3);
  fire(row.children[0], "click");
  bar.remove();
  await nextTick();
  t.mock.timers.tick(4000);
  assert.equal(count, 4);
});

test("no controls or audio on mobile browsers or without a microphone API", async (t) => {
  const b = browser(t);
  navigator.maxTouchPoints = 5;
  assert.equal(supported(), false);
  mountBar({}).remove();
  assert.equal(b.body.children.length, 0);
  navigator.maxTouchPoints = 0;
  delete b.mediaDevices.getUserMedia;
  assert.equal(supported(), false);
  await assert.rejects(b.start(), /使えません/);
});

test("silent from the very first sample and able to return to voice on the same peer", async t => {
  const b = browser(t);
  const transcripts = [];
  let beganMuted;
  b.speaker.play = async () => { beganMuted = b.speaker.muted; };
  const call = b.start({ replyMode: "text", onReply: text => transcripts.push(text) });
  await nextTick();
  b.open();
  const audio = await call;
  assert.equal(beganMuted, true);
  function message(data) { b.channel.dispatchEvent(new MessageEvent("message", { data })); }
  function turn(role, transcript) { message(JSON.stringify({ type: "turn.done", turn: { role, transcript } })); }
  for (const data of ["{", null, {}, "null", new ArrayBuffer(2), '{"type":"turn.done"}']) message(data);
  turn("user", "共有した画面メモ");
  turn("system", "内部情報");
  turn("assistant", " ");
  turn("assistant", " こんにちは。");
  assert.deepEqual(transcripts, ["こんにちは。"]);
  audio.mute(true);
  audio.reply("voice");
  assert.equal(b.speaker.muted, false);
  assert.equal(b.mic.enabled, false);
  assert.equal(b.peer.connectionState, "connected");
  audio.reply("text");
  audio.mute(false);
  assert.equal(b.speaker.muted, true);
  assert.equal(b.mic.enabled, true);
  b.owner.abort();
  turn("assistant", "終了後");
  assert.deepEqual(transcripts, ["こんにちは。"]);
});

test("live Japanese text uses only the current assistant turn, then its final transcript", async t => {
  const b = browser(t);
  const messages = [];
  const call = b.start({ replyMode: "text", onReply: text => messages.push(text) });
  await nextTick();
  b.open();
  await call;
  function receive(event) {
    b.channel.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
  receive({ type: "turn.delta", delta: "除外" });
  receive({ type: "turn.created", turn: { role: "assistant", id: "a", transcript: "陽" } });
  receive({ type: "turn.created", turn: { role: "user", id: "b", transcript: "マイク" } });
  receive({ type: "turn.delta", turn_id: "b", delta: "非表示" });
  receive({ type: "turn.delta", turn_id: "a", delta: "ざし" });
  receive({ type: "turn.done", turn: { role: "assistant", id: "old", transcript: "以前の応答" } });
  receive({ type: "turn.done", turn: { role: "assistant", id: "a", transcript: "陽射し。" } });
  receive({ type: "turn.delta", turn_id: "a", delta: "遅延" });
  assert.deepEqual(messages, ["陽", "陽ざし", "陽射し。"]);
});

test("navigation hears a finalized user transcript once and only while live", async t => {
  const b = browser(t);
  const heard = [];
  const call = b.start({ onUtterance: text => heard.push(text) });
  const send = (id, role = "user", type = "turn.done", transcript = "次のファイルへ") =>
    b.channel.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type, turn: { id, role, transcript } }) }));
  await nextTick();
  send("early");
  b.open();
  const audio = await call;
  send("early");
  send("1", "assistant");
  send("2", "user", "turn.created");
  send("2", "user", "turn.delta");
  send("");
  assert.deepEqual(heard, []);
  send("2");
  send("2");
  audio.mute(true);
  send("3");
  audio.mute(false);
  send("3");
  b.mic.muted = true;
  send("4");
  b.mic.muted = false;
  b.owner.abort();
  send("5");
  assert.deepEqual(heard, ["次のファイルへ"]);
});
