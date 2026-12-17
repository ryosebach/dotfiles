/**
 * Whether a pull request can be merged now, and what stands in the way, from what GitHub reports.
 * GitHub has the last word: a merge its rules refuse fails with GitHub's own message.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { Check, MergeInfo } from "../shared/contracts";

export type Readiness = {
  tone: "success" | "warning" | "danger" | "muted";
  icon: string;
  headline: string;
  /** What to do before merging, or what to know when merging anyway. */
  reasons: string[];
  canMerge: boolean;
  /** The method the merge dialog starts with. */
  method: string | null;
};

export const MERGE_METHODS: Record<string, { label: string; description: string }> = {
  MERGE: { label: "マージコミット", description: "コミットをそのまま残し、マージコミットを作ります。" },
  SQUASH: { label: "スカッシュ", description: "すべてのコミットを 1 つにまとめます。" },
  REBASE: { label: "リベース", description: "コミットをベースブランチの先に並べ直します。" },
};

/**
 * `reviewedSha` is the head commit of the diff on screen. A merge waits until the user has loaded
 * the commits GitHub would merge.
 */
export function readiness(merge: MergeInfo, checks: readonly Check[], reviewedSha: string): Readiness {
  const method =
    merge.defaultMethod !== null && merge.methods.includes(merge.defaultMethod) ? merge.defaultMethod : (merge.methods[0] ?? null);
  const no = (tone: Readiness["tone"], icon: string, headline: string, reasons: string[] = []): Readiness => ({
    tone,
    icon,
    headline,
    reasons,
    canMerge: false,
    method,
  });
  if (merge.state === "MERGED") return no("success", "GitMerge", "マージ済みです");
  if (merge.state === "CLOSED") return no("danger", "CircleX", "クローズされています");
  if (merge.isDraft) return no("muted", "PencilLine", "下書きのため、まだマージできません", ["GitHub でレビュー可能にすると、マージできるようになります。"]);
  if (merge.mergeQueue) return no("muted", "ListOrdered", "このブランチはマージキューでマージします", ["GitHub でマージキューに追加してください。"]);
  if (!merge.canWrite) return no("muted", "Lock", "このリポジトリにマージする権限がありません");
  if (method === null) return no("muted", "CircleSlash", "このリポジトリで使えるマージの方法がありません");
  if (merge.headSha !== "" && merge.headSha !== reviewedSha) {
    return no("warning", "RefreshCw", "差分を読み込んだあとに、新しいコミットが push されました", ["再取得して、最新の差分を見てからマージしてください。"]);
  }
  const failing = checks.filter((check) => check.state === "failure").length;
  const running = checks.filter((check) => check.state === "pending").length;
  switch (merge.mergeStateStatus) {
    // GitHub calls these mergeable: with passing checks, with checks that are not passing but not
    // required, and with pre-receive hooks.
    case "CLEAN":
    case "HAS_HOOKS":
      return { tone: "success", icon: "CircleCheck", headline: "マージできます", reasons: [], canMerge: true, method };
    case "UNSTABLE":
      return {
        tone: "warning",
        icon: "CircleAlert",
        headline: "マージできます",
        reasons: ["成功していない CI がありますが、必須ではありません。"],
        canMerge: true,
        method,
      };
    case "DIRTY":
      return no("danger", "TriangleAlert", "コンフリクトがあるため、マージできません", ["GitHub かローカルで、コンフリクトを解消してください。"]);
    case "BEHIND":
      return no("warning", "GitBranch", "ベースブランチより遅れているため、マージできません", ["GitHub でブランチを更新してください。"]);
    case "BLOCKED": {
      const reasons: string[] = [];
      if (merge.reviewDecision === "CHANGES_REQUESTED") reasons.push("変更が依頼されています。");
      if (merge.reviewDecision === "REVIEW_REQUIRED") reasons.push("承認が足りません。");
      if (failing > 0) reasons.push(`失敗している CI が ${failing} 件あります。`);
      if (running > 0) reasons.push(`実行中の CI が ${running} 件あります。`);
      if (reasons.length === 0) reasons.push("GitHub のルールで止められています。詳しくは GitHub で確かめてください。");
      return no("warning", "CircleSlash", "マージの条件がそろっていません", reasons);
    }
    default:
      return no("muted", "CircleDashed", "マージできるかを GitHub が確かめています");
  }
}

/** The review decision, as a row of the merge summary. */
export function decisionText(decision: string | null): string {
  switch (decision) {
    case "APPROVED":
      return "承認されています";
    case "CHANGES_REQUESTED":
      return "変更が依頼されています";
    case "REVIEW_REQUIRED":
      return "承認が必要です";
    default:
      return "必須のレビューはありません";
  }
}
