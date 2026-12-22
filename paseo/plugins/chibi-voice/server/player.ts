import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Plays WAV files on the Mac running the daemon, one after another, with afplay. Each file lives in a temporary
 * folder only while it plays.
 */

const playing = new Set<ChildProcess>();
let queue: Promise<void> = Promise.resolve();

async function playNow(wav: Buffer): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "chibi-voice-"));
  const file = join(folder, "speech.wav");
  try {
    await writeFile(file, wav);
    await new Promise<void>((resolve, reject) => {
      const child = spawn("/usr/bin/afplay", [file], { stdio: "ignore" });
      playing.add(child);
      child.once("error", (error) => {
        playing.delete(child);
        reject(error);
      });
      child.once("exit", (code, signal) => {
        playing.delete(child);
        // A signal means stopPlayback stopped it, which is not a failure.
        if (code === 0 || signal) resolve();
        else reject(new Error(`afplay exited with ${code}`));
      });
    });
  } finally {
    await unlink(file).catch(() => {});
    await rmdir(folder).catch(() => {});
  }
}

/** Plays `wav` after whatever is playing or waiting; resolves when it has played. */
export function play(wav: Buffer): Promise<void> {
  const turn = queue.then(() => playNow(wav));
  queue = turn.catch(() => {});
  return turn;
}

/** Stops what is playing, for when the plugin stops. */
export function stopPlayback(): void {
  for (const child of playing) child.kill();
  playing.clear();
}
