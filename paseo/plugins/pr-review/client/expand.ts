/**
 * Lines around the hunks of a diff: where the gaps of unchanged lines are, and which rows to draw
 * when some of them are shown, as GitHub's "expand" does.
 *
 * Unchanged lines are the same on both sides, so their text comes from the new file alone, and the
 * old line number is the new one minus the shift the changes above have made.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { DiffRow, HunkRow } from "./diff";

/** Lines shown per press of "up" or "down", as on GitHub. */
export const EXPAND_STEP = 20;

/**
 * A run of unchanged lines that the diff does not show: before the first hunk (index 0), between
 * hunks, or after the last hunk. `newTo` is null for the last gap, whose end is the end of the file.
 * `shift` is new line number minus old line number for every line of the gap.
 */
export type Gap = { index: number; newFrom: number; newTo: number | null; shift: number };

/** How many lines of a gap are shown, from its top downwards and from its bottom upwards. */
export type Expansion = { top: number; bottom: number };

/** The last unchanged line before a hunk, on each side. A count of 0 puts the start on that line. */
function lineBefore(hunk: HunkRow): { old: number; new: number } {
  return {
    old: hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1,
    new: hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1,
  };
}

export function gapsOf(rows: readonly DiffRow[]): Gap[] {
  const hunks = rows.filter((row): row is HunkRow => row.kind === "hunk");
  if (hunks.length === 0) return [];
  const gaps: Gap[] = [];
  let newFrom = 1;
  hunks.forEach((hunk, index) => {
    const before = lineBefore(hunk);
    gaps.push({ index, newFrom, newTo: before.new, shift: before.new - before.old });
    newFrom = before.new + hunk.newCount + 1;
  });
  const last = hunks[hunks.length - 1];
  const before = lineBefore(last);
  gaps.push({
    index: hunks.length,
    newFrom,
    newTo: null,
    shift: before.new + last.newCount - (before.old + last.oldCount),
  });
  return gaps;
}

/** Splits file text into lines. A final newline does not start another line. */
export function splitLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * The rows to draw: the diff with each gap's shown lines and, where lines stay hidden, an expander.
 * Without the file's lines (`lines` is null), every gap is a single expander.
 */
export function withExpansions(
  rows: readonly DiffRow[],
  expansions: ReadonlyMap<number, Expansion>,
  lines: readonly string[] | null,
): DiffRow[] {
  const gaps = gapsOf(rows);
  if (gaps.length === 0) return [...rows];
  const hunkCount = gaps.length - 1;
  const out: DiffRow[] = [];

  const emitGap = (gap: Gap) => {
    const end = gap.newTo ?? (lines ? lines.length : null);
    if (end !== null && end < gap.newFrom) return;
    const up = gap.index < hunkCount;
    const down = gap.index > 0;
    const size = end === null ? null : end - gap.newFrom + 1;
    if (lines === null || size === null || end === null) {
      out.push({ kind: "expander", gap: gap.index, hidden: size, up, down });
      return;
    }
    const shown = expansions.get(gap.index) ?? { top: 0, bottom: 0 };
    const top = Math.min(Math.max(0, shown.top), size);
    const bottom = Math.min(Math.max(0, shown.bottom), size - top);
    const line = (newLine: number): DiffRow => ({
      kind: "expanded",
      newLine,
      oldLine: newLine - gap.shift,
      text: lines[newLine - 1] ?? "",
    });
    for (let newLine = gap.newFrom; newLine < gap.newFrom + top; newLine += 1) out.push(line(newLine));
    const hidden = size - top - bottom;
    if (hidden > 0) out.push({ kind: "expander", gap: gap.index, hidden, up, down });
    for (let newLine = end - bottom + 1; newLine <= end; newLine += 1) out.push(line(newLine));
  };

  let hunkIndex = 0;
  for (const row of rows) {
    if (row.kind === "hunk") {
      emitGap(gaps[hunkIndex]);
      hunkIndex += 1;
    }
    out.push(row);
  }
  emitGap(gaps[hunkCount]);
  return out;
}

/** The next expansion of a gap after pressing "up", "down" or "all". */
export function expandGap(current: Expansion | undefined, how: "up" | "down" | "all"): Expansion {
  const shown = current ?? { top: 0, bottom: 0 };
  if (how === "all") return { top: Number.MAX_SAFE_INTEGER, bottom: 0 };
  if (how === "up") return { ...shown, bottom: shown.bottom + EXPAND_STEP };
  return { ...shown, top: shown.top + EXPAND_STEP };
}
