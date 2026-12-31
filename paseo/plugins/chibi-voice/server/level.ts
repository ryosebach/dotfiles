/**
 * Brings every clip to the same loudness. chibi-tts's voices differ by up to 8 dB as they come out of the model, so
 * without this the volume would have to be set again for each voice.
 */

/** The RMS that a clip's speech is brought to: -16 dBFS. Any higher, and the peaks of many clips would not fit. */
const LEVEL = 10 ** (-16 / 20);
/** The highest sample to allow, as in chibi-runtime: one above 1.0 would clip in a 16-bit file. */
const PEAK = 0.99;
const FRAME_SECONDS = 0.05;
/** A frame with less than this share of the clip's mean power (10 dB below it) is a pause. */
const PAUSE = 0.1;

function mean(values: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

/** The RMS of the speech in a clip. Its pauses are left out, or a short text would count as a quiet one. */
function speechLevel(audio: Float32Array, sampleRate: number): number {
  const size = Math.round(sampleRate * FRAME_SECONDS);
  const powers: number[] = [];
  for (let at = 0; at < audio.length; at += size) powers.push(mean(audio.subarray(at, at + size).map((sample) => sample ** 2)));
  const pause = mean(powers) * PAUSE;
  return Math.sqrt(mean(powers.filter((power) => power >= pause)));
}

/** The clip with its speech at LEVEL, or as close to it as its peaks allow. */
export function leveled(audio: Float32Array, sampleRate: number): Float32Array {
  const level = speechLevel(audio, sampleRate);
  // Nothing to measure in an empty or a silent clip.
  if (!level) return audio;
  const peak = audio.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0);
  const gain = Math.min(LEVEL / level, PEAK / peak);
  return audio.map((sample) => sample * gain);
}
