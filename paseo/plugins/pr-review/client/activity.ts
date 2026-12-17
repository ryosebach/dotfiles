/**
 * The summary of recent activity on the overview: what changed since the user's latest review, in
 * counts, and the newest events in a few lines. It counts what GitHub reports; it reads nothing.
 *
 * This module has only type imports and pure helpers so that it can run outside the Paseo bundle.
 */

import type { PrOverview, Thread } from "../shared/contracts";
import { splitPath } from "./labels";
import { cleanMarkdown } from "./markdown";

/** Without a review of the user's own, the summary covers this many days. */
export const FALLBACK_DAYS = 7;
const LATEST_COUNT = 5;

export type ActivityLine = { key: string; at: string; icon: string; text: string };

export type ActivitySummary = {
  /** From the user's latest review, or from a fixed number of days ago without one. */
  since: { kind: "review" | "window"; at: string };
  /** The head moved after the user's latest review. Null without a review. */
  changedSinceReview: boolean | null;
  /** The newest push, normal or forced. */
  lastPushAt: string | null;
  /** By other people, after `since`. */
  counts: { comments: number; reviews: number; requests: number };
  /** Older events were not read, so the counts can be short. */
  capped: boolean;
  latest: ActivityLine[];
};

type Kind = "commit" | "force-push" | "review-request" | "ready" | "comment" | "approved" | "changes-requested" | "reviewed" | "line-comment";

type Event = {
  key: string;
  at: string;
  kind: Kind;
  who: string;
  /** Who was asked to review, or the file of a line comment. */
  detail: string;
  mine: boolean;
};

const ICONS: Record<Kind, string> = {
  commit: "GitCommitHorizontal",
  "force-push": "GitCommitHorizontal",
  "review-request": "UserPlus",
  ready: "Eye",
  comment: "MessageSquare",
  approved: "Check",
  "changes-requested": "CircleAlert",
  reviewed: "MessageSquare",
  "line-comment": "MessageSquare",
};

const COUNTED: Partial<Record<Kind, keyof ActivitySummary["counts"]>> = {
  comment: "comments",
  "line-comment": "comments",
  approved: "reviews",
  "changes-requested": "reviews",
  reviewed: "reviews",
  "review-request": "requests",
};

const nameOf = (login: string | null) => login ?? "不明なユーザー";

/** Several names, as "a、b ほか 2 人". */
function names(list: string[]): string {
  const unique = [...new Set(list.filter(Boolean))];
  if (unique.length === 0) return "";
  return unique.length <= 2 ? unique.join("、") : `${unique.slice(0, 2).join("、")} ほか ${unique.length - 2} 人`;
}

/** One line for one event or for a run of the same kind of event by the same person. */
function lineText(kind: Kind, who: string, details: string[]): string {
  const count = details.length;
  const times = count > 1 ? `（${count} 件）` : "";
  switch (kind) {
    case "commit":
      return count > 1 ? `${who} がコミットを ${count} 件 push` : `${who} がコミットを push`;
    case "force-push":
      return `${who} が force push${count > 1 ? `（${count} 回）` : ""}`;
    case "review-request":
      return `${who} が ${names(details) || "レビュアー"} にレビューを依頼`;
    case "ready":
      return `${who} がレビュー可能にした`;
    case "comment":
      return `${who} がコメント${times}`;
    case "approved":
      return `${who} が承認`;
    case "changes-requested":
      return `${who} が変更を依頼`;
    case "reviewed":
      return `${who} がレビュー${times}`;
    case "line-comment": {
      const files = [...new Set(details)];
      return `${who} が ${files.length === 1 ? files[0] : `${files.length} ファイル`} に行コメント${times}`;
    }
  }
}

export function summarizeActivity(overview: PrOverview, threads: readonly Thread[], now: number): ActivitySummary {
  const viewer = overview.viewer;
  const since = overview.viewerReview
    ? { kind: "review" as const, at: overview.viewerReview.at }
    : { kind: "window" as const, at: new Date(now - FALLBACK_DAYS * 86_400_000).toISOString() };
  const events: Event[] = [];

  overview.activity.forEach((event, index) => {
    const kind: Kind | null =
      event.kind === "commit" || event.kind === "force-push" || event.kind === "review-request" || event.kind === "ready" ? event.kind : null;
    if (!kind) return;
    events.push({
      key: `activity:${index}`,
      at: event.at,
      kind,
      who: nameOf(event.actor),
      detail: kind === "review-request" ? event.detail : "",
      mine: viewer !== null && event.actor === viewer,
    });
  });

  for (const item of overview.timeline) {
    let kind: Kind;
    if (item.kind === "comment") kind = "comment";
    else if (item.reviewState === "APPROVED") kind = "approved";
    else if (item.reviewState === "CHANGES_REQUESTED") kind = "changes-requested";
    // A review with no text holds line comments, which come with their threads.
    else if (cleanMarkdown(item.body) === "") continue;
    else kind = "reviewed";
    events.push({ key: item.id, at: item.at, kind, who: nameOf(item.author), detail: "", mine: item.mine });
  }

  for (const thread of threads) {
    const file = splitPath(thread.path).name;
    for (const comment of thread.comments) {
      if (comment.pending) continue;
      events.push({ key: comment.id, at: comment.createdAt, kind: "line-comment", who: nameOf(comment.author), detail: file, mine: comment.mine });
    }
  }

  const counts = { comments: 0, reviews: 0, requests: 0 };
  for (const event of events) {
    const counted = COUNTED[event.kind];
    if (counted && !event.mine && event.at > since.at) counts[counted] += 1;
  }

  const pushes = overview.activity.filter((event) => event.kind === "commit" || event.kind === "force-push");
  const lastPushAt = pushes.reduce<string | null>((latest, event) => (latest === null || event.at > latest ? event.at : latest), null);
  const viewerSha = overview.viewerReview?.sha ?? null;
  const changedSinceReview = overview.viewerReview === null || viewerSha === null ? null : viewerSha !== overview.merge.headSha;

  // When older events were not read, some of them may still be newer than `since`.
  const oldestActivity = overview.activity[0]?.at ?? null;
  const oldestTimeline = overview.timeline[0]?.at ?? null;
  const capped =
    (overview.activityOmitted > 0 && oldestActivity !== null && oldestActivity > since.at) ||
    (overview.olderOmitted > 0 && oldestTimeline !== null && oldestTimeline > since.at);

  return { since, changedSinceReview, lastPushAt, counts, capped, latest: latestLines(events) };
}

/** The newest events, newest first. A run of the same kind of event by the same person makes one line. */
function latestLines(events: Event[]): ActivityLine[] {
  const sorted = [...events].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const runs: { first: Event; details: string[] }[] = [];
  for (const event of sorted) {
    const last = runs[runs.length - 1];
    if (last && last.first.kind === event.kind && last.first.who === event.who) {
      last.details.push(event.detail);
      continue;
    }
    if (runs.length === LATEST_COUNT) break;
    runs.push({ first: event, details: [event.detail] });
  }
  return runs.map(({ first, details }) => ({
    key: first.key,
    at: first.at,
    icon: ICONS[first.kind],
    text: lineText(first.kind, first.who, details),
  }));
}
