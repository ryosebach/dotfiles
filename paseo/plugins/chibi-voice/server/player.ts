import { type ChildProcess, spawn } from "node:child_process";
import { lstatSync } from "node:fs";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Plays WAV files on the Mac running the daemon, one after another, with afplay. Each file lives in a temporary
 * folder only while it plays.
 */

const playing = new Set<ChildProcess>();
let queue: Promise<void> = Promise.resolve();
type Playback = "played" | "skipped" | "interrupted";

/** codex-talk renews this empty file every four seconds. Ignore a marker left behind by a crash. */
export function inCodexCall(): boolean {
  const home = process.env.PASEO_HOME || join(homedir(), ".paseo");
  try {
    const marker = lstatSync(join(home, "codex-talk", "in-call"), { throwIfNoEntry: false });
    if (!marker?.isFile()) return false;
    const age = Date.now() - Math.floor(marker.mtimeMs);
    return age >= 0 && age <= 20_000;
  } catch {
    return false;
  }
}

async function playNow(wav: Buffer): Promise<Playback> {
  const folder = await mkdtemp(join(tmpdir(), "chibi-voice-"));
  const file = join(folder, "speech.wav");
  try {
    await writeFile(file, wav);
    if (inCodexCall()) return "skipped";
    return await new Promise<Playback>((resolve, reject) => {
      const child = spawn("/usr/bin/afplay", [file], { stdio: "ignore" });
      playing.add(child);
      let interrupted = false;
      const timer = setInterval(() => {
        if (!interrupted && inCodexCall()) interrupted = child.kill();
      }, 200);
      child.once("error", (error) => {
        clearInterval(timer);
        playing.delete(child);
        reject(error);
      });
      child.once("exit", (code, signal) => {
        clearInterval(timer);
        playing.delete(child);
        if (interrupted) resolve("interrupted");
        else if (code === 0 || signal) resolve("played");
        else reject(new Error(`afplay exited with ${code}`));
      });
    });
  } finally {
    await unlink(file).catch(() => {});
    await rmdir(folder).catch(() => {});
  }
}

/** Queues automatic playback only. Manual playback runs on the user's device. */
export function play(wav: Buffer): Promise<Playback> {
  const turn = queue.then(() => playNow(wav));
  queue = turn.then(() => {}, () => {});
  return turn;
}

/** Stops what is playing, for when the plugin stops. */
export function stopPlayback(): void {
  for (const child of playing) child.kill();
  playing.clear();
}
