/**
 * Japanese labels, icons and tones for values that come from GitHub.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { Tone } from "./palette";

export type BadgeSpec = { tone: Tone; icon: string; label: string };

/** The combined status of the checks on the head commit. */
export function checksBadge(state: string | null): BadgeSpec | null {
  switch (state) {
    case "SUCCESS":
      return { tone: "success", icon: "CircleCheck", label: "CI 成功" };
    case "FAILURE":
    case "ERROR":
      return { tone: "danger", icon: "CircleX", label: "CI 失敗" };
    case "PENDING":
    case "EXPECTED":
      return { tone: "warning", icon: "CircleDashed", label: "CI 実行中" };
    default:
      return null;
  }
}

export const MERGED_BADGE: BadgeSpec = { tone: "merged", icon: "GitMerge", label: "マージ済み" };

/** Whether a pull request is open, a draft, merged or closed. */
export function prStateBadge(state: string, isDraft: boolean): BadgeSpec {
  if (state === "MERGED") return MERGED_BADGE;
  if (state === "CLOSED") return { tone: "danger", icon: "GitPullRequestClosed", label: "クローズ" };
  if (isDraft) return { tone: "muted", icon: "GitPullRequestDraft", label: "ドラフト" };
  return { tone: "success", icon: "GitPullRequest", label: "オープン" };
}

/** Whether an issue is open, or how it was closed. */
export function issueStateBadge(state: string, stateReason: string | null): BadgeSpec {
  if (state === "OPEN") return { tone: "success", icon: "CircleDot", label: "オープン" };
  if (stateReason === "NOT_PLANNED") return { tone: "muted", icon: "CircleSlash", label: "対応しない" };
  if (stateReason === "DUPLICATE") return { tone: "muted", icon: "Copy", label: "重複" };
  return { tone: "muted", icon: "CircleCheck", label: "完了" };
}

/** The review decision, when the repository requires reviews. */
export function reviewBadge(decision: string | null): BadgeSpec | null {
  switch (decision) {
    case "APPROVED":
      return { tone: "success", icon: "Check", label: "承認済み" };
    case "CHANGES_REQUESTED":
      return { tone: "danger", icon: "CircleAlert", label: "変更依頼あり" };
    case "REVIEW_REQUIRED":
      return { tone: "warning", icon: "Eye", label: "レビュー待ち" };
    default:
      return null;
  }
}

/** How a file changed, as GitHub's REST API names it. */
export function fileStatus(status: string): BadgeSpec {
  switch (status) {
    case "added":
      return { tone: "success", icon: "FilePlus", label: "追加" };
    case "removed":
      return { tone: "danger", icon: "FileMinus", label: "削除" };
    case "renamed":
      return { tone: "muted", icon: "ArrowRightLeft", label: "名前変更" };
    case "copied":
      return { tone: "muted", icon: "Copy", label: "コピー" };
    default:
      return { tone: "warning", icon: "FilePen", label: "変更" };
  }
}

/** On a generated file, beside how it changed. */
export const GENERATED_BADGE: BadgeSpec = { tone: "muted", icon: "FileCog", label: "生成物" };

/** "3 分前" style time, falling back to the date for anything older than a month. */
export function timeAgo(iso: string, now: number = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  const minutes = Math.floor(Math.max(0, now - time) / 60_000);
  if (minutes < 1) return "たった今";
  if (minutes < 60) return `${minutes} 分前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 時間前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 日前`;
  const date = new Date(time);
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

/** Splits a path into its directory, with a trailing slash, and its file name. */
export function splitPath(path: string): { directory: string; name: string } {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? { directory: "", name: path } : { directory: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

/** A reviewer's latest review, or REQUESTED while a review is asked for. */
export function reviewerBadge(state: string): BadgeSpec {
  switch (state) {
    case "APPROVED":
      return { tone: "success", icon: "Check", label: "承認" };
    case "CHANGES_REQUESTED":
      return { tone: "danger", icon: "CircleAlert", label: "変更を依頼" };
    case "REQUESTED":
      return { tone: "warning", icon: "CircleDashed", label: "依頼中" };
    case "DISMISSED":
      return { tone: "muted", icon: "CircleSlash", label: "取り消し" };
    default:
      return { tone: "muted", icon: "MessageSquare", label: "コメント" };
  }
}

/** What a comment or a review did, written after the author's name. */
export function timelineAction(kind: "comment" | "review", state: string | null): string {
  if (kind === "comment") return "がコメント";
  switch (state) {
    case "APPROVED":
      return "が承認";
    case "CHANGES_REQUESTED":
      return "が変更を依頼";
    case "DISMISSED":
      return "のレビュー（取り消し済み）";
    default:
      return "がレビュー";
  }
}

/** One check, as the overview lists it. */
export function checkBadge(state: string): BadgeSpec {
  switch (state) {
    case "failure":
      return { tone: "danger", icon: "CircleX", label: "失敗" };
    case "pending":
      return { tone: "warning", icon: "CircleDashed", label: "実行中" };
    case "success":
      return { tone: "success", icon: "CircleCheck", label: "成功" };
    default:
      return { tone: "muted", icon: "CircleMinus", label: "スキップ" };
  }
}

/** "失敗 1・実行中 2・成功 20" for the checks of a commit, in that order. */
export function checkSummary(checks: readonly { state: string }[]): string {
  const counts = new Map<string, number>();
  for (const check of checks) counts.set(check.state, (counts.get(check.state) ?? 0) + 1);
  return ["failure", "pending", "success", "skipped"]
    .filter((state) => counts.has(state))
    .map((state) => `${checkBadge(state).label} ${counts.get(state)}`)
    .join("・");
}

/** How much a pre-review suggestion matters, as the agent rated it. */
export function severityBadge(severity: string): BadgeSpec {
  switch (severity) {
    case "must":
      return { tone: "danger", icon: "CircleAlert", label: "要修正" };
    case "should":
      return { tone: "warning", icon: "TriangleAlert", label: "改善" };
    case "question":
      return { tone: "muted", icon: "CircleHelp", label: "質問" };
    default:
      return { tone: "muted", icon: "Minus", label: "細かい点" };
  }
}
