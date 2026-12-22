/**
 * GitHub's suggested changes: a block in a line comment that the pull request's author can commit,
 * putting the block's lines in place of the lines the comment is on. Only lines of the new file can
 * be replaced, so a comment on the old file's lines takes no suggestion.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { DiffRow } from "./diff";
import type { CommentRange } from "./selection";

/**
 * The lines a suggestion on `range` starts from: the new file's, as they read now. Null where no
 * suggestion can go: a range on the old file, or one whose lines are not all in the rows.
 */
export function suggestedLinesOf(rows: readonly DiffRow[], range: CommentRange): string[] | null {
  if (range.start.side !== "RIGHT" || range.end.side !== "RIGHT" || range.start.line > range.end.line) return null;
  const lines: string[] = [];
  for (const row of rows) {
    if ((row.kind === "add" || row.kind === "context") && row.newLine >= range.start.line && row.newLine <= range.end.line) lines.push(row.text);
  }
  return lines.length === range.end.line - range.start.line + 1 ? lines : null;
}

/** A suggested change of `lines`, fenced with more backticks than any run of them in the lines. */
export function suggestionBlock(lines: readonly string[]): string {
  const longest = Math.max(2, ...lines.flatMap((line) => (line.match(/`+/g) ?? []).map((run) => run.length)));
  const fence = "`".repeat(longest + 1);
  return [`${fence}suggestion`, ...lines, fence].join("\n");
}

/**
 * `text` with `block` put in at `at`, on lines of its own, and where the caret goes after it: at the
 * end of the block's last line of code, ready to be changed.
 */
export function insertBlock(text: string, at: number, block: string): { text: string; caret: number } {
  const position = Math.max(0, Math.min(at, text.length));
  const before = text.slice(0, position);
  const after = text.slice(position);
  const lead = before === "" || before.endsWith("\n") ? "" : "\n";
  const trail = after === "" || after.startsWith("\n") ? "" : "\n";
  return { text: `${before}${lead}${block}${trail}${after}`, caret: before.length + lead.length + block.lastIndexOf("\n") };
}

/** One line of a suggested change as shown: kept, taken out, or put in. */
export type ChangeLine = { kind: "same" | "del" | "add"; text: string };

/**
 * The lines a suggested change takes out and puts in, against the lines it replaces: the longest
 * run of lines both keep stays as it is, the rest is taken out and put in.
 */
export function changeLinesOf(base: readonly string[], lines: readonly string[]): ChangeLine[] {
  // kept[i][j]: how many lines base[i..] and lines[j..] keep in common.
  const kept = Array.from({ length: base.length + 1 }, () => new Array<number>(lines.length + 1).fill(0));
  for (let i = base.length - 1; i >= 0; i -= 1) {
    for (let j = lines.length - 1; j >= 0; j -= 1) {
      kept[i][j] = base[i] === lines[j] ? kept[i + 1][j + 1] + 1 : Math.max(kept[i + 1][j], kept[i][j + 1]);
    }
  }
  const out: ChangeLine[] = [];
  let i = 0;
  let j = 0;
  while (i < base.length || j < lines.length) {
    if (i < base.length && j < lines.length && base[i] === lines[j]) {
      out.push({ kind: "same", text: base[i] });
      i += 1;
      j += 1;
    } else if (j < lines.length && (i === base.length || kept[i][j + 1] >= kept[i + 1][j])) {
      out.push({ kind: "add", text: lines[j] });
      j += 1;
    } else {
      out.push({ kind: "del", text: base[i] });
      i += 1;
    }
  }
  // Taken out before put in, as a diff reads: within each run of changes, deletions first.
  const ordered: ChangeLine[] = [];
  let run: ChangeLine[] = [];
  const flush = () => {
    ordered.push(...run.filter((line) => line.kind === "del"), ...run.filter((line) => line.kind === "add"));
    run = [];
  };
  for (const line of out) {
    if (line.kind === "same") {
      flush();
      ordered.push(line);
    } else run.push(line);
  }
  flush();
  return ordered;
}
