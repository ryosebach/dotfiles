import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { storedReviewSchema, type PrRef, type StoredReview } from "../shared/contracts";

/**
 * Pre-review results, kept on the daemon machine beside Paseo's own data, one file per pull
 * request. A result outlives its workspace, so an archived pre-review can still be read.
 */
const ROOT = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "pr-review", "prereviews");
/** Results kept per pull request, newest first. */
const KEEP = 10;

// owner and repo passed prRefSchema's name check, so they are safe as path parts.
const fileOf = (ref: PrRef) => join(ROOT, ref.owner.toLowerCase(), ref.repo.toLowerCase(), `${ref.number}.json`);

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
