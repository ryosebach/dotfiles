/**
 * Line ranges for review comments: from a drag over the rows of a diff to the start and end that
 * GitHub's API takes, and back to the rows to highlight.
 *
 * This module imports only other import-free modules, so it can run outside the Paseo bundle too.
 */

import { commentTarget, type CommentTarget, type DiffRow } from "./diff";
import { lineKey } from "./threads";

export type CommentRange = { start: CommentTarget; end: CommentTarget };

/** The rows of the hunk that holds row `index`, without its header. */
function hunkOf(rows: readonly DiffRow[], index: number): { first: number; last: number } {
  let first = index;
  while (first > 0 && rows[first - 1].kind !== "hunk") first -= 1;
  let last = index;
  while (last < rows.length - 1 && rows[last + 1].kind !== "hunk") last += 1;
  return { first, last };
}

/**
 * The range of a drag from row `anchor` to row `current`. Like GitHub's own diff, the drag stays
 * inside the hunk it started in. A context row at the start takes the side of the end, so a range
 * that ends on a deleted line is read on the old file throughout.
 */
export function rangeBetween(rows: readonly DiffRow[], anchor: number, current: number): { range: CommentRange; from: number; to: number } | null {
  if (!rows[anchor] || rows[anchor].kind === "hunk") return null;
  const hunk = hunkOf(rows, anchor);
  const clamped = Math.min(Math.max(current, hunk.first), hunk.last);
  const low = Math.min(anchor, clamped);
  const high = Math.max(anchor, clamped);

  let to = -1;
  for (let index = high; index >= low; index -= 1) {
    if (commentTarget(rows[index])) {
      to = index;
      break;
    }
  }
  let from = -1;
  for (let index = low; index <= to; index += 1) {
    if (commentTarget(rows[index])) {
      from = index;
      break;
    }
  }
  if (from < 0 || to < 0) return null;

  const end = commentTarget(rows[to]) as CommentTarget;
  const first = rows[from];
  const start: CommentTarget =
    first.kind === "context" ? { side: end.side, line: end.side === "LEFT" ? first.oldLine : first.newLine } : (commentTarget(first) as CommentTarget);
  return { range: { start, end }, from, to };
}

export function isSingleLine(range: CommentRange): boolean {
  return range.start.side === range.end.side && range.start.line === range.end.line;
}

/** "RIGHT:12" for one line, "LEFT:10..RIGHT:12" for a range. */
export function rangeKey(range: CommentRange): string {
  const end = lineKey(range.end.side, range.end.line);
  return isSingleLine(range) ? end : `${lineKey(range.start.side, range.start.line)}..${end}`;
}

const TARGET = /^(LEFT|RIGHT):(\d+)$/;

function parseTarget(text: string): CommentTarget | null {
  const match = TARGET.exec(text);
  return match ? { side: match[1] as "LEFT" | "RIGHT", line: Number(match[2]) } : null;
}

export function parseRangeKey(key: string): CommentRange | null {
  const [first, second] = key.split("..");
  const start = parseTarget(first);
  const end = second === undefined ? start : parseTarget(second);
  return start && end ? { start, end } : null;
}

/** Whether a row shows the given line of the given side. A context row shows both sides. */
function rowShows(row: DiffRow, target: CommentTarget): boolean {
  switch (row.kind) {
    case "add":
      return target.side === "RIGHT" && row.newLine === target.line;
    case "del":
      return target.side === "LEFT" && row.oldLine === target.line;
    case "context":
      return target.side === "RIGHT" ? row.newLine === target.line : row.oldLine === target.line;
    default:
      return false;
  }
}

/** The first and last row a range covers, or null when the diff no longer shows its end. */
export function rowsOfRange(rows: readonly DiffRow[], range: CommentRange): { from: number; to: number } | null {
  const to = rows.findIndex((row) => rowShows(row, range.end));
  if (to < 0) return null;
  let from = to;
  for (let index = to; index >= 0; index -= 1) {
    if (rows[index].kind === "hunk") break;
    if (rowShows(rows[index], range.start)) {
      from = index;
      break;
    }
  }
  return { from, to };
}
