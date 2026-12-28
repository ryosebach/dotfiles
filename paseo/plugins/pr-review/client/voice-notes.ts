import type { Suggestion, Thread, ThreadComment } from "../shared/contracts";

// Tag only the rendered body. No draft, raw Markdown or hidden comment goes in the tag.
export const notePrefix = "pr-voice-note:";
export const noteTag = (label: string, path?: string) => notePrefix + JSON.stringify({ label, path });

function place(item: Suggestion | Thread) {
  if (item.line === null) return "wholeFile" in item && item.wholeFile ? "ファイル全体" : "位置不明";
  const side = item.side === "LEFT" ? "変更前" : "変更後";
  const start = item.startLine && item.startLine !== item.line ? `${item.startLine}〜` : "";
  return `${side} ${start}${item.line} 行目`;
}

export function suggestionTag(item: Suggestion, severity: string, stale = false, handled = false) {
  return noteTag(`AI の事前レビュー・${severity} ${place(item)}${stale ? " 以前のコミット" : ""}${handled ? " 対応済み" : ""}`, item.path);
}

export function commentTag(thread: Thread, comment: ThreadComment) {
  if (comment.pending) return undefined;
  return noteTag(`投稿済みコメント ${place(thread)}${thread.outdated ? " 古い差分" : ""}${thread.resolved ? " 解決済み" : ""}`, thread.path);
}
