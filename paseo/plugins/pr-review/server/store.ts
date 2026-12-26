import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { autoTrySchema, type AutoTry } from "../shared/auto";
import { storedReviewSchema, type PrRef, type StoredReview } from "../shared/contracts";
import { GITHUB_HOST, prKey } from "../shared/hosts";

/** The plugin's data, on the daemon machine beside Paseo's own. */
const DATA = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "pr-review");

/**
 * Pre-review results, one file per pull request. A result outlives its workspace, so an archived
 * pre-review can still be read.
 */
const ROOT = join(DATA, "prereviews");
/** Results kept per pull request, newest first. */
const KEEP = 10;

// All three passed prRefSchema's checks, so they are safe as path parts. An owner has no dot in its
// name, so no owner on github.com shares a folder with a host.
const fileOf = ({ host, owner, repo, number }: PrRef) =>
  join(ROOT, ...(host === GITHUB_HOST ? [] : [host]), owner.toLowerCase(), repo.toLowerCase(), `${number}.json`);

export async function readReviews(ref: PrRef): Promise<StoredReview[]> {
  try {
    const parsed = z.array(storedReviewSchema).safeParse(JSON.parse(await readFile(fileOf(ref), "utf8")));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

const writes = new Map<string, Promise<void>>();

/**
 * Adds a result. A second result of the same agent on the same commit replaces its first; one on a
 * newer commit, from an agent that went on, is kept beside it. Writes to one file go one at a time.
 */
export function saveReview(ref: PrRef, review: StoredReview): Promise<void> {
  const file = fileOf(ref);
  const previous = writes.get(file) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      const kept = (await readReviews(ref)).filter((entry) => entry.agentId !== review.agentId || entry.headSha !== review.headSha);
      const reviews = [review, ...kept].sort((a, b) => (a.submittedAt < b.submittedAt ? 1 : -1)).slice(0, KEEP);
      await mkdir(dirname(file), { recursive: true });
      // Written whole and renamed, so a reader never sees half a file.
      const temporary = `${file}.${process.pid}.tmp`;
      await writeFile(temporary, `${JSON.stringify(reviews, null, 2)}\n`);
      await rename(temporary, file);
    });
  writes.set(file, next);
  void next.finally(() => {
    if (writes.get(file) === next) writes.delete(file);
  });
  return next;
}

/**
 * Why a pre-review was cleaned up: every pull request it covers merged, or closed (some may have
 * merged), nobody used it for the idle limit, or the user pressed 片付ける.
 */
export type CleanupReason = "merged" | "closed" | "idle" | "manual";

export type CleanupRecord = {
  at: string;
  reason: CleanupReason;
  /** Left out in the cleanups of before pull requests had one: they were on github.com. */
  host?: string;
  owner: string;
  repo: string;
  /** The pull requests the run covered: one, or the layers of a stack. */
  numbers: number[];
  startedAt: string;
  /** When the run was last used: started, asked something, or handed a review back. */
  lastUsedAt: string;
  /** Days from lastUsedAt to the cleanup, to one decimal. */
  idleDays: number;
  /** The idle limit at the time. */
  idleLimitDays: number;
};

/**
 * Every cleanup, one JSON line each, so whether the idle limit fits can be judged from use: how
 * long runs sat before they went, and why.
 */
const CLEANUPS = join(DATA, "cleanups.jsonl");

export async function recordCleanup(record: CleanupRecord): Promise<void> {
  await mkdir(DATA, { recursive: true });
  await appendFile(CLEANUPS, `${JSON.stringify(record)}\n`);
}

/** The cleanups recorded so far, oldest first. */
export async function readCleanups(): Promise<CleanupRecord[]> {
  try {
    return (await readFile(CLEANUPS, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CleanupRecord);
  } catch {
    return [];
  }
}

/**
 * Every start tried without the user, in JSON lines: one before it, and one with how it went, which
 * takes the first one's place.
 */
const AUTO_TRIES = join(DATA, "auto-starts.jsonl");

export async function recordAutoTry(entry: AutoTry): Promise<void> {
  await mkdir(DATA, { recursive: true });
  await appendFile(AUTO_TRIES, `${JSON.stringify(entry)}\n`);
}

/**
 * The tries so far, oldest first. No file means none; a file that cannot be read is an error, not
 * an empty record, by which the day's limit would not hold and starts could come again.
 */
export async function readAutoTries(): Promise<AutoTry[]> {
  const text = await readFile(AUTO_TRIES, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const tries = new Map<string, AutoTry>();
  for (const line of text.split("\n").filter(Boolean)) {
    const entry = autoTrySchema.parse(JSON.parse(line));
    tries.set(`${entry.at} ${prKey(entry)}`, entry);
  }
  return [...tries.values()];
}
