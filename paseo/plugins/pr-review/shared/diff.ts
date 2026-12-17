/**
 * Turns the unified diff of one file, as GitHub returns it in `patch`, into rows to draw, and tells
 * which line of which side a row is, as GitHub's review comments address it.
 *
 * Shared by the app, which draws the rows, and the daemon, which checks the lines an agent points at.
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

/** A hunk header, "@@ -oldStart,oldCount +newStart,newCount @@". A missing count means 1. */
export type HunkRow = { kind: "hunk"; text: string; oldStart: number; oldCount: number; newStart: number; newCount: number };

export type DiffRow =
  | HunkRow
  | { kind: "context"; oldLine: number; newLine: number; text: string }
  | { kind: "add"; newLine: number; text: string }
  | { kind: "del"; oldLine: number; text: string }
  /** "\ No newline at end of file" */
  | { kind: "note"; text: string }
  /** A line outside the diff, shown by expanding around a hunk. GitHub takes no comment on it. */
  | { kind: "expanded"; oldLine: number; newLine: number; text: string }
  /**
   * The control that shows hidden lines of a gap. `hidden` is null after the last hunk until the
   * file is loaded. `up` reveals the lines just above the next hunk, `down` those just below the
   * previous one.
   */
  | { kind: "expander"; gap: number; hidden: number | null; up: boolean; down: boolean };

/** Where a review comment on a row goes: the new file (RIGHT) or the old one (LEFT), and the line. */
export type CommentTarget = { side: "LEFT" | "RIGHT"; line: number };

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parsePatch(patch: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  const lines = patch.split("\n");
  // A patch that ends with a newline leaves an empty last element that is not a line of the diff.
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    const header = HUNK_HEADER.exec(line);
    if (header) {
      const oldStart = Number(header[1]);
      const newStart = Number(header[3]);
      oldLine = oldStart;
      newLine = newStart;
      inHunk = true;
      rows.push({
        kind: "hunk",
        text: line,
        oldStart,
        oldCount: header[2] === undefined ? 1 : Number(header[2]),
        newStart,
        newCount: header[4] === undefined ? 1 : Number(header[4]),
      });
      continue;
    }
    // Anything before the first hunk header, such as a "diff --git" preamble, is not drawn.
    if (!inHunk) continue;
    const marker = line.charAt(0);
    const text = line.slice(1);
    if (marker === "+") rows.push({ kind: "add", newLine: newLine++, text });
    else if (marker === "-") rows.push({ kind: "del", oldLine: oldLine++, text });
    else if (marker === "\\") rows.push({ kind: "note", text: line });
    // A context line starts with a space. An empty line here is a context line that lost it.
    else rows.push({ kind: "context", oldLine: oldLine++, newLine: newLine++, text });
  }
  return rows;
}

/** The line a review comment on this row would address, or null for rows outside the file's lines. */
export function commentTarget(row: DiffRow): CommentTarget | null {
  switch (row.kind) {
    case "add":
    case "context":
      return { side: "RIGHT", line: row.newLine };
    case "del":
      return { side: "LEFT", line: row.oldLine };
    default:
      return null;
  }
}
