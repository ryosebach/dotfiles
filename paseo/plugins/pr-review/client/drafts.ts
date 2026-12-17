/**
 * Comment text the user has typed but not saved yet. It is kept while the app runs, so loading the
 * pull request again, switching files or scrolling a long diff does not lose it.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { PrRef } from "../shared/contracts";

const drafts = new Map<string, string>();

function prefix(ref: PrRef, path: string): string {
  return `${ref.owner}/${ref.repo}#${ref.number}|${path}|`;
}

/** The key of a new comment on a line, where `line` is a key from `lineKey`. */
export function newCommentDraft(ref: PrRef, path: string, line: string): string {
  return prefix(ref, path) + line;
}

/** The key of an edit to an existing comment. */
export function editDraft(commentId: string): string {
  return `edit|${commentId}`;
}

export function readDraft(key: string): string | undefined {
  return drafts.get(key);
}

export function writeDraft(key: string, text: string): void {
  if (text === "") drafts.delete(key);
  else drafts.set(key, text);
}

export function dropDraft(key: string): void {
  drafts.delete(key);
}

/** Lines of a file that have a new comment being written, as `lineKey` keys. */
export function draftLines(ref: PrRef, path: string): string[] {
  const start = prefix(ref, path);
  return [...drafts.keys()].filter((key) => key.startsWith(start)).map((key) => key.slice(start.length));
}
