/**
 * Places review threads on the rows of a diff.
 *
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

export type PlaceableThread = {
  path: string;
  wholeFile: boolean;
  line: number | null;
  side: string;
  outdated: boolean;
  comments: readonly { pending: boolean; mine: boolean }[];
};

/** The key of a diff line: the side and the line number, as GitHub addresses review comments. */
export function lineKey(side: string, line: number): string {
  return `${side}:${line}`;
}

/**
 * Splits the threads of one file into those on the file as a whole, those that sit on a line of the
 * current diff, and those that do not, such as outdated threads and threads on lines the diff no
 * longer shows.
 */
export function placeThreads<Thread extends PlaceableThread>(
  threads: readonly Thread[],
  path: string,
  diffLines: ReadonlySet<string>,
): { wholeFile: Thread[]; byLine: Map<string, Thread[]>; elsewhere: Thread[] } {
  const wholeFile: Thread[] = [];
  const byLine = new Map<string, Thread[]>();
  const elsewhere: Thread[] = [];
  for (const thread of threads) {
    if (thread.path !== path) continue;
    if (thread.wholeFile) {
      wholeFile.push(thread);
      continue;
    }
    const key = thread.line === null ? null : lineKey(thread.side, thread.line);
    if (thread.outdated || key === null || !diffLines.has(key)) {
      elsewhere.push(thread);
      continue;
    }
    const placed = byLine.get(key);
    if (placed) placed.push(thread);
    else byLine.set(key, [thread]);
  }
  return { wholeFile, byLine, elsewhere };
}

/** Comments in the user's review that has not been submitted yet. */
export function pendingCount(threads: readonly PlaceableThread[]): number {
  let count = 0;
  for (const thread of threads) {
    for (const comment of thread.comments) if (comment.pending && comment.mine) count += 1;
  }
  return count;
}

/** The number of threads on each file, for the file list. */
export function threadCounts(threads: readonly PlaceableThread[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const thread of threads) counts.set(thread.path, (counts.get(thread.path) ?? 0) + 1);
  return counts;
}
