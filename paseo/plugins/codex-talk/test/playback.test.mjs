import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { playback } from "../client/playback.ts";

function setup({ muted = false, resume } = {}) {
  const stream = {};
  const contexts = [];
  const speaker = {
    async play() {
      assert.equal(this.srcObject, stream);
      assert.equal(this.muted, true);
      this.plays = (this.plays ?? 0) + 1;
    },
    pause() { this.paused = true; },
  };
  class Context {
    state = "running";
    playbackStats = { underrunEvents: 2 };
    destination = {};
    constructor(options) {
      assert.equal(options.latencyHint, "playback");
      contexts.push(this);
    }
    async resume() { await resume?.(); }
    async close() { this.state = "closed"; }
    createMediaStreamSource(input) {
      assert.equal(input, stream);
      return { connect: to => { this.volume = to; } };
    }
    createGain() {
      return {
        gain: { value: 1 },
        connect: to => {
          assert.equal(to, this.destination);
          assert.equal(this.volume.gain.value, 0);
        },
        disconnect: () => { this.disconnected = true; },
      };
    }
  }
  const receiver = {
    jitterBufferTarget: null,
    async getStats() {
      return new Map([
        [1, { type: "inbound-rtp", kind: "video", packetsLost: 99 }],
        [2, { type: "inbound-rtp", kind: "audio", packetsLost: 3, concealmentEvents: 4 }],
      ]);
    },
  };
  const audio = playback(Context, speaker, stream, receiver, muted, false, () => assert.fail("unexpected failure"));
  return { contexts, speaker, receiver, audio };
}

test("the remote stream feeds one audible sink across text mode and playback changes", async () => {
  const { contexts, speaker, receiver, audio } = setup({ muted: true });
  await audio.start();
  assert.equal(receiver.jitterBufferTarget, 180);
  assert.equal(contexts[0].volume.gain.value, 0);
  audio.mute(false);
  assert.equal(contexts[0].volume.gain.value, 1);
  assert.equal(speaker.muted, true);
  assert.deepEqual(await audio.info(), {
    label: "安定優先", alternate: "標準", stats: "受信ロス 3 個 · 受信補間 4 回 · 再生不足 2 回",
  });
  await audio.toggle();
  assert.equal(contexts[0].state, "closed");
  assert.equal(contexts[0].disconnected, true);
  assert.equal(speaker.muted, false);
  assert.equal(receiver.jitterBufferTarget, null);
  audio.mute(true);
  await audio.toggle();
  assert.equal(speaker.muted, true);
  assert.equal(speaker.plays, 1);
  assert.equal(contexts[1].volume.gain.value, 0);
  audio.close();
  assert.equal(speaker.srcObject, null);
  assert.equal(contexts[1].state, "closed");
});

test("unsupported audio contexts and interrupted output fall back without dropping the mic", async () => {
  for (const resume of [undefined, async () => { throw Error("blocked"); }]) {
    const { audio, speaker, contexts, receiver } = setup({ resume });
    await audio.start();
    if (!resume) {
      contexts[0].state = "suspended";
      contexts[0].onstatechange();
      await flush();
    }
    receiver.getStats = async () => { throw Error("not supported"); };
    assert.equal(speaker.muted, false);
    assert.equal(contexts[0].state, "closed");
    const info = await audio.info();
    assert.equal(info.label, "標準");
    assert.equal(info.alternate, undefined);
    assert.doesNotMatch(info.stats, /0 回/);
    audio.close();
  }
});

test("hangup during audio setup never starts a second output", async () => {
  const pending = Promise.withResolvers();
  const { audio, speaker, contexts } = setup({ resume: () => pending.promise });
  const start = audio.start();
  await flush();
  audio.close();
  pending.resolve();
  await start;
  assert.equal(speaker.muted, true);
  assert.equal(speaker.paused, true);
  assert.equal(contexts[0].state, "closed");
  assert.equal(contexts[0].volume, undefined);
});
