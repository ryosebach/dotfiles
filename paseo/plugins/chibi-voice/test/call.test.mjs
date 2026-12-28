import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";

// Replace only the Mac audio checks, speech engine and afplay. Exercise the actual queue and chat rows.
const stubs = registerHooks({
  resolve(name, { parentURL, ...rest }, next) {
    let source;
    if (parentURL?.endsWith("/server/player.ts") && name === "node:child_process") {
      source = "export const spawn = () => globalThis.fakeAudio.spawn()";
    }
    if (parentURL?.endsWith("/server/readout.ts")) {
      if (name === "./conditions") source = 'export const decide = async () => ({ play: true, waitForMic: false, output: "test" })';
      if (name === "./voice") source = "export function warmUp() {} export const synthesize = () => globalThis.fakeAudio.synthesize()";
    }
    if (source) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
    return next(name, { parentURL, ...rest });
  },
});
const { postReadout } = await import("../server/readout.ts");
const { inCodexCall, play } = await import("../server/player.ts");
stubs.deregister();

let marker;
beforeEach((t) => {
  const previous = process.env.PASEO_HOME;
  const home = mkdtempSync(join(tmpdir(), "chibi-test-"));
  process.env.PASEO_HOME = home;
  mkdirSync(join(home, "codex-talk"));
  marker = join(home, "codex-talk", "in-call");
  globalThis.fakeAudio = {
    spawn: t.mock.fn(() => { throw Error("unexpected automatic playback"); }),
    synthesize: t.mock.fn(() => ({ wav: Buffer.alloc(0) })),
  };
  t.after(() => {
    delete globalThis.fakeAudio;
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });
});

test("a missing or expired call marker does not block automatic playback", (t) => {
  const now = 1_800_000_000_000;
  t.mock.method(Date, "now", () => now);
  assert.equal(inCodexCall(), false);
  writeFileSync(marker, "");
  const setAge = (seconds) => utimesSync(marker, now / 1000, now / 1000 - seconds);
  setAge(20);
  assert.equal(inCodexCall(), true);
  setAge(21);
  assert.equal(inCodexCall(), false);
  setAge(0);
  assert.equal(inCodexCall(), true);
  unlinkSync(marker);
  assert.equal(inCodexCall(), false);
});

test("a call skips synthesis but still posts the text for manual playback", async () => {
  writeFileSync(marker, "");
  const rows = [];
  const paseo = { agents: { ref: () => ({ timeline: { append: (row) => rows.push(row) } }) } };
  const result = await postReadout(paseo, "a", "こんにちは", { autoplay: "bluetooth" });
  assert.equal(result.autoplay.state, "skipped");
  assert.match(rows[0].data.autoplay.note, /Codex/);
  assert.equal(rows[0].data.text, "こんにちは");
  await postReadout(paseo, "a", "手動", { autoplay: "off" });
  assert.deepEqual(rows[1].data, { text: "手動" });
  assert.equal(fakeAudio.synthesize.mock.callCount(), 0);
  assert.equal(fakeAudio.spawn.mock.callCount(), 0);
});

test("a call starting during the initial post prevents synthesis and updates the same row", async () => {
  const rows = [];
  const append = (row) => {
    rows.push(row);
    writeFileSync(marker, "");
  };
  const paseo = { agents: { ref: () => ({ timeline: { append } }) } };
  await postReadout(paseo, "a", "こんにちは", { autoplay: "bluetooth" });
  assert.deepEqual(rows.map((row) => row.data.autoplay.state), ["played", "skipped"]);
  assert.equal(rows[0].id, rows[1].id);
  assert.equal(fakeAudio.synthesize.mock.callCount(), 0);
});

test("a new call interrupts afplay, drops queued speech and lets later rows play", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const started = Promise.withResolvers();
  const child = new EventEmitter();
  child.kill = t.mock.fn(() => {
    queueMicrotask(() => child.emit("exit", null, "SIGTERM"));
    return true;
  });
  fakeAudio.spawn = t.mock.fn(() => {
    started.resolve();
    return child;
  });
  const first = play(Buffer.alloc(0));
  const queued = play(Buffer.alloc(0));
  await started.promise;
  writeFileSync(marker, "");
  t.mock.timers.tick(500);
  assert.equal(await first, "interrupted");
  assert.equal(await queued, "skipped");
  assert.equal(child.kill.mock.callCount(), 1);
  assert.equal(fakeAudio.spawn.mock.callCount(), 1);
  unlinkSync(marker);
  fakeAudio.spawn = () => {
    queueMicrotask(() => child.emit("exit", 0, null));
    return child;
  };
  assert.equal(await play(Buffer.alloc(0)), "played");
});
