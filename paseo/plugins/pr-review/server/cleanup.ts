import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { PREREVIEW_IDLE_DAYS } from "../shared/contracts";
import { prState } from "./github";
import { archiveRun, prereviewRuns, runRefs, runUse, type Due, type Found } from "./prereview";

type Paseo = PluginHandlerContext["paseo"];

/**
 * Pre-reviews are hidden, so nothing reminds the user to clean them up. They go on their own: once
 * every pull request a run covers is merged or closed, or once nobody has used it for
 * PREREVIEW_IDLE_DAYS. The 片付ける button still cleans one up at once.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** The plugin's own requests start a sweep, at most this often. */
const SWEEP_EVERY_MS = 15 * 60 * 1000;

let lastSweepAt = 0;
let sweeping: Promise<unknown> | null = null;

/**
 * Starts a sweep in the background, unless one is running or ran lately; `now` skips the wait, as
 * after a merge. The caller never waits for it, and a sweep that fails only gets logged. Plugin
 * code gets Paseo's API within a request, so sweeps ride on the plugin's own requests.
 */
export function sweepSoon(paseo: Paseo, { now = false }: { now?: boolean } = {}): void {
  if (sweeping || (!now && Date.now() - lastSweepAt < SWEEP_EVERY_MS)) return;
  lastSweepAt = Date.now();
  sweeping = sweepPrereviews(paseo)
    .catch((error: unknown) => console.error("[pr-review] Could not clean up pre-reviews", error))
    .finally(() => {
      sweeping = null;
    });
}

/** A run that went in a sweep: its workspace, the pull requests it covered, and why it went. */
export type Swept = { workspaceId: string; numbers: number[] } & Due;

/**
 * Cleans up every pre-review that is done with, and returns what went. A run whose agent is working
 * stays, and so does one whose pull requests GitHub cannot tell about, until it is idle. Each run is
 * judged again as it goes, in the queue of its pull requests. A run that fails to go stays for the
 * next sweep and holds up no other.
 */
export async function sweepPrereviews(paseo: Paseo): Promise<Swept[]> {
  const swept: Swept[] = [];
  for (const found of await prereviewRuns(paseo)) {
    try {
      const ended = await endedOnGitHub(found);
      if (!(await dueNow(paseo, found, ended))) continue;
      const due = await archiveRun(paseo, found, (current) => dueNow(paseo, current, ended));
      if (due) {
        swept.push({ workspaceId: found.workspaceId, numbers: runRefs(found).map((ref) => ref.number), ...due });
        console.log(`[pr-review] Cleaned up a pre-review (${due.reason}).`);
      }
    } catch (error) {
      console.error("[pr-review] Could not clean up a pre-review", error);
    }
  }
  return swept;
}

/**
 * Why the run should go now, judged on the run as it is; null while it stays. A run whose agent
 * cannot be read is not judged idle, as its last message is not known.
 */
async function dueNow(paseo: Paseo, found: Found, ended: Due["reason"] | null): Promise<Due | null> {
  const { busy, known, lastUsedAt } = await runUse(paseo, found);
  if (busy) return null;
  if (ended) return { reason: ended, lastUsedAt };
  if (!known) return null;
  return Date.now() - Date.parse(lastUsedAt) >= PREREVIEW_IDLE_DAYS * DAY_MS ? { reason: "idle", lastUsedAt } : null;
}

/**
 * "merged" when every pull request the run covers is merged, "closed" when each is merged or
 * closed and some are closed. Null while one is open, and when GitHub cannot say for one: only
 * what GitHub says ends a run.
 */
async function endedOnGitHub(found: Found): Promise<"merged" | "closed" | null> {
  let allMerged = true;
  for (const ref of runRefs(found)) {
    const state = await prState(ref).catch(() => null);
    if (state !== "MERGED" && state !== "CLOSED") return null;
    if (state === "CLOSED") allMerged = false;
  }
  return allMerged ? "merged" : "closed";
}
