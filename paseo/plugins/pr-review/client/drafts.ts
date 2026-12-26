/**
 * Comment text the user has typed but not saved yet. It is kept while the app runs, so loading the
 * pull request again, switching files or scrolling a long diff does not lose it.
 *
 * This module imports only types and shared/hosts.ts, so that it can run outside the Paseo bundle as
 * well.
 */

import type { PrRef } from "../shared/contracts";
import { prName } from "../shared/hosts";

const drafts = new Map<string, string>();

function prefix(ref: PrRef, path: string): string {
  return `${prName(ref)}|${path}|`;
}

/** The key of a new comment on a line, where `line` is a key from `lineKey`. */
export function newCommentDraft(ref: PrRef, path: string, line: string): string {
  return prefix(ref, path) + line;
}

/** The key of an edit to an existing comment. */
export function editDraft(commentId: string): string {
  return `edit|${commentId}`;
}

/** The key of a reply to a review thread. */
export function replyDraft(threadId: string): string {
  return `reply|${threadId}`;
}

/** The key of the comment box of a pull request's conversation. */
export function prCommentDraft(ref: PrRef): string {
  return `comment|${prName(ref)}`;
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

/** Counts text put into a draft from outside its box, so an open box can be drawn again with it. */
const revisions = new Map<string, number>();

export function draftRevision(key: string): number {
  return revisions.get(key) ?? 0;
}

/** Adds text after what the draft already holds, as a new paragraph. */
export function appendToDraft(key: string, text: string): void {
  const written = drafts.get(key);
  drafts.set(key, written ? `${written}\n\n${text}` : text);
  revisions.set(key, draftRevision(key) + 1);
}

/** Lines of a file that have a new comment being written, as `lineKey` keys. */
export function draftLines(ref: PrRef, path: string): string[] {
  const start = prefix(ref, path);
  return [...drafts.keys()].filter((key) => key.startsWith(start)).map((key) => key.slice(start.length));
}
