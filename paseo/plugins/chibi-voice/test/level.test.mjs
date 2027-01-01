// Loudness: whatever the voice, a clip's speech comes out at the same level, and its peaks never clip.
import assert from "node:assert/strict";
import { test } from "node:test";
import { leveled } from "../server/level.ts";

const RATE = 24_000;

/** A steady tone, standing in for speech. Its RMS is `amplitude` divided by the square root of 2. */
function tone(amplitude, seconds = 1) {
  return Float32Array.from({ length: RATE * seconds }, (_, i) => amplitude * Math.sin((2 * Math.PI * 200 * i) / RATE));
}

function joined(...clips) {
  const all = new Float32Array(clips.reduce((sum, clip) => sum + clip.length, 0));
  let at = 0;
  for (const clip of clips) {
    all.set(clip, at);
    at += clip.length;
  }
  return all;
}

const silence = (seconds) => new Float32Array(RATE * seconds);
const peak = (audio) => audio.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0);
const dbfs = (audio) => 10 * Math.log10(audio.reduce((sum, sample) => sum + sample ** 2, 0) / audio.length);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.1, `${actual} is not ${expected}`);

test("a quiet clip and a loud one come out equally loud", () => {
  near(dbfs(leveled(tone(0.05), RATE)), -16);
  near(dbfs(leveled(tone(0.9), RATE)), -16);
});

test("silence around the speech does not make it louder", () => {
  const alone = leveled(tone(0.1), RATE);
  const spaced = leveled(joined(silence(1), tone(0.1), silence(2)), RATE);
  near(peak(spaced), peak(alone));
});

test("a clip with a sharp peak stays below the level rather than clip", () => {
  const audio = tone(0.05);
  audio[RATE / 2] = -0.6;
  const loudest = peak(leveled(audio, RATE));
  assert.ok(loudest > 0.98 && loudest <= 0.99 + 1e-6, `${loudest}`);
});

test("silence and an empty clip are left as they are", () => {
  assert.deepEqual(leveled(silence(1), RATE), silence(1));
  assert.deepEqual(leveled(new Float32Array(0), RATE), new Float32Array(0));
});
