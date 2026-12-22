/**
 * The conversation of the overview: comments, reviews and line comment threads, newest first, and
 * the filters on it.
 *
 * A thread the user started in the pending review is left out: nobody else sees it yet, and the diff
 * shows it. The user's pending replies to a thread stay in it, so a reply written in the overview
 * shows where it was written, but do not move the thread up. A review that only holds line comments
 * is left out as well; its comments come with their threads.
 *
 * This module has only type imports and pure helpers so that it can run outside the Paseo bundle.
 */

import type { Thread, TimelineItem } from "../shared/contracts";
import { cleanMarkdown } from "./markdown";

export type ConversationFilter = "all" | "unresolved" | "mine";

export type ConversationEntry =
  | { kind: "item"; key: string; at: string; item: TimelineItem }
  | { kind: "thread"; key: string; at: string; thread: Thread };

export function conversation(timeline: readonly TimelineItem[], threads: readonly Thread[]): ConversationEntry[] {
  const items: ConversationEntry[] = timeline
    .filter((item) => !(item.kind === "review" && item.reviewState === "COMMENTED" && cleanMarkdown(item.body) === ""))
    .map((item) => ({ kind: "item", key: item.id, at: item.at, item }));
  const threadEntries: ConversationEntry[] = threads.flatMap((thread): ConversationEntry[] => {
    const sent = thread.comments.filter((comment) => !comment.pending);
    if (sent.length === 0) return [];
    // A thread moves up when someone replies to it.
    const at = sent.reduce((latest, comment) => (comment.createdAt > latest ? comment.createdAt : latest), "");
    return [{ kind: "thread", key: thread.id, at, thread }];
  });
  // ISO times in the same form compare as strings. The sort is stable, so equal times keep GitHub's order.
  return [...items, ...threadEntries].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

export function matches(entry: ConversationEntry, filter: ConversationFilter): boolean {
  if (filter === "all") return true;
  if (filter === "unresolved") return entry.kind === "thread" && !entry.thread.resolved;
  return entry.kind === "item" ? entry.item.mine : entry.thread.comments.some((comment) => comment.mine);
}

export function filterCounts(entries: readonly ConversationEntry[]): Record<ConversationFilter, number> {
  return {
    all: entries.length,
    unresolved: entries.filter((entry) => matches(entry, "unresolved")).length,
    mine: entries.filter((entry) => matches(entry, "mine")).length,
  };
}
