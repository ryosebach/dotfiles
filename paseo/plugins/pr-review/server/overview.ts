import type { ActivityEvent, Check, MergeInfo, PrOverview, PrRef, Reviewer, TimelineItem } from "../shared/contracts";
import { imageSourcesOf } from "../shared/images";
import { graphql } from "./gh";

/** Comments and reviews are read from the newest; GitHub shows the older ones. */
const TIMELINE_LIMIT = 100;
const CHECK_LIMIT = 100;
const ACTIVITY_LIMIT = 50;

const OVERVIEW_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $repo) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod viewerPermission deleteBranchOnMerge
    pullRequest(number: $number) {
      body bodyHTML createdAt mergeable additions deletions changedFiles
      state isDraft mergeStateStatus reviewDecision headRefOid isMergeQueueEnabled
      mergeHeadline: viewerMergeHeadlineText(mergeType: MERGE)
      squashHeadline: viewerMergeHeadlineText(mergeType: SQUASH)
      viewerLatestReview { submittedAt commit { oid } }
      author { login }
      labels(first: 20) { nodes { name color } }
      reviewRequests(first: 30) {
        nodes { requestedReviewer { __typename ... on User { login } ... on Team { name } ... on Mannequin { login } ... on Bot { login } } }
      }
      latestReviews(first: 50) { nodes { author { login } state } }
      commits(last: 1) {
        totalCount
        nodes { commit { statusCheckRollup { contexts(first: ${CHECK_LIMIT}) {
          totalCount
          nodes {
            __typename
            ... on CheckRun { name status conclusion detailsUrl }
            ... on StatusContext { context state targetUrl }
          }
        } } } }
      }
      timelineItems(last: ${TIMELINE_LIMIT}, itemTypes: [ISSUE_COMMENT, PULL_REQUEST_REVIEW]) {
        filteredCount
        nodes {
          __typename
          ... on IssueComment { id url createdAt body bodyHTML isMinimized viewerDidAuthor author { __typename login } }
          ... on PullRequestReview { id url state submittedAt createdAt body bodyHTML viewerDidAuthor commit { oid } author { __typename login } comments { totalCount } }
        }
      }
      activity: timelineItems(last: ${ACTIVITY_LIMIT}, itemTypes: [PULL_REQUEST_COMMIT, HEAD_REF_FORCE_PUSHED_EVENT, REVIEW_REQUESTED_EVENT, READY_FOR_REVIEW_EVENT]) {
        filteredCount
        nodes {
          __typename
          ... on PullRequestCommit { commit { committedDate messageHeadline author { name user { login } } } }
          ... on HeadRefForcePushedEvent { createdAt actor { login } }
          ... on ReviewRequestedEvent { createdAt actor { login } requestedReviewer { __typename ... on User { login } ... on Team { name } ... on Mannequin { login } ... on Bot { login } } }
          ... on ReadyForReviewEvent { createdAt actor { login } }
        }
      }
    }
  }
}`;

type RawActor = { __typename?: string; login?: string } | null | undefined;

export type RawCheck = {
  __typename?: string;
  name?: string;
  status?: string;
  conclusion?: string | null;
  detailsUrl?: string | null;
  context?: string;
  state?: string;
  targetUrl?: string | null;
};

type RawTimelineItem = {
  __typename?: string;
  id?: string;
  url?: string;
  createdAt?: string;
  submittedAt?: string | null;
  body?: string;
  bodyHTML?: string;
  isMinimized?: boolean;
  viewerDidAuthor?: boolean;
  state?: string;
  commit?: { oid?: string } | null;
  author?: RawActor;
  comments?: { totalCount?: number };
};

export type RawActivity = {
  __typename?: string;
  createdAt?: string;
  actor?: RawActor;
  commit?: { committedDate?: string; messageHeadline?: string; author?: { name?: string | null; user?: RawActor } | null };
  requestedReviewer?: (RawActor & { name?: string }) | null;
};

export type RawRepository = {
  mergeCommitAllowed?: boolean;
  squashMergeAllowed?: boolean;
  rebaseMergeAllowed?: boolean;
  viewerDefaultMergeMethod?: string | null;
  viewerPermission?: string | null;
  deleteBranchOnMerge?: boolean;
};

export type RawOverview = {
  body?: string;
  bodyHTML?: string;
  createdAt?: string;
  mergeable?: string | null;
  state?: string;
  isDraft?: boolean;
  mergeStateStatus?: string;
  reviewDecision?: string | null;
  headRefOid?: string;
  isMergeQueueEnabled?: boolean;
  mergeHeadline?: string | null;
  squashHeadline?: string | null;
  viewerLatestReview?: { submittedAt?: string | null; commit?: { oid?: string } | null } | null;
  activity?: { filteredCount?: number; nodes?: (RawActivity | null)[] };
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  author?: RawActor;
  labels?: { nodes?: ({ name?: string; color?: string } | null)[] };
  reviewRequests?: { nodes?: ({ requestedReviewer?: (RawActor & { name?: string }) | null } | null)[] };
  latestReviews?: { nodes?: ({ author?: RawActor; state?: string } | null)[] };
  commits?: {
    totalCount?: number;
    nodes?: ({ commit?: { statusCheckRollup?: { contexts?: { totalCount?: number; nodes?: (RawCheck | null)[] } } | null } } | null)[];
  };
  timelineItems?: { filteredCount?: number; nodes?: (RawTimelineItem | null)[] };
};

export async function prOverview(ref: PrRef): Promise<PrOverview> {
  const data = await graphql<{ viewer?: { login?: string }; repository: (RawRepository & { pullRequest: RawOverview | null }) | null }>(ref.host, OVERVIEW_QUERY, {
    owner: ref.owner,
    repo: ref.repo,
    number: ref.number,
  });
  const pr = data.repository?.pullRequest;
  if (!data.repository || !pr) throw new Error("PR が見つかりません。");
  return toOverview(pr, data.repository, data.viewer?.login ?? null);
}

export function toOverview(pr: RawOverview, repo: RawRepository = {}, viewer: string | null = null): PrOverview {
  const contexts = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
  const checks = sortChecks((contexts?.nodes ?? []).filter((node): node is RawCheck => node !== null).map(toCheck));
  const fetched = pr.timelineItems?.nodes ?? [];
  return {
    body: pr.body ?? "",
    bodyImages: imageSourcesOf(pr.body ?? "", pr.bodyHTML ?? ""),
    createdAt: pr.createdAt ?? "",
    mergeable: pr.mergeable ?? null,
    commits: pr.commits?.totalCount ?? 0,
    additions: pr.additions ?? 0,
    deletions: pr.deletions ?? 0,
    changedFiles: pr.changedFiles ?? 0,
    labels: (pr.labels?.nodes ?? []).flatMap((label) => (label?.name ? [{ name: label.name, color: label.color ?? "" }] : [])),
    reviewers: reviewersOf(pr),
    checks,
    checksTruncated: (contexts?.totalCount ?? 0) > checks.length,
    timeline: fetched.flatMap((node) => {
      const item = node ? toTimelineItem(node) : null;
      return item ? [item] : [];
    }),
    olderOmitted: Math.max(0, (pr.timelineItems?.filteredCount ?? 0) - fetched.length),
    merge: mergeInfo(pr, repo),
    viewer,
    viewerReview: viewerReviewOf(pr, fetched),
    activity: (pr.activity?.nodes ?? []).flatMap((node) => {
      const event = node ? toActivity(node) : null;
      return event ? [event] : [];
    }),
    activityOmitted: Math.max(0, (pr.activity?.filteredCount ?? 0) - (pr.activity?.nodes?.length ?? 0)),
  };
}

/**
 * The user's newest submitted review. The timeline is read first: while the user drafts a review,
 * GitHub's latest review of the user can be the pending one, which has no time yet.
 */
export function viewerReviewOf(pr: RawOverview, timeline: readonly (RawTimelineItem | null)[]): PrOverview["viewerReview"] {
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const item = timeline[index];
    if (item?.__typename === "PullRequestReview" && item.viewerDidAuthor && item.state !== "PENDING" && item.submittedAt) {
      return { at: item.submittedAt, sha: item.commit?.oid ?? null };
    }
  }
  const latest = pr.viewerLatestReview;
  return latest?.submittedAt ? { at: latest.submittedAt, sha: latest.commit?.oid ?? null } : null;
}

const WRITE_PERMISSIONS = new Set(["ADMIN", "MAINTAIN", "WRITE"]);

export function mergeInfo(pr: RawOverview, repo: RawRepository): MergeInfo {
  const methods = [
    repo.mergeCommitAllowed ? "MERGE" : null,
    repo.squashMergeAllowed ? "SQUASH" : null,
    repo.rebaseMergeAllowed ? "REBASE" : null,
  ].filter((method): method is string => method !== null);
  return {
    state: pr.state ?? "OPEN",
    isDraft: pr.isDraft ?? false,
    mergeStateStatus: pr.mergeStateStatus ?? "UNKNOWN",
    reviewDecision: pr.reviewDecision ?? null,
    headSha: pr.headRefOid ?? "",
    mergeQueue: pr.isMergeQueueEnabled === true,
    methods,
    defaultMethod: repo.viewerDefaultMergeMethod ?? null,
    canWrite: WRITE_PERMISSIONS.has(repo.viewerPermission ?? ""),
    deleteBranchOnMerge: repo.deleteBranchOnMerge === true,
    headlines: {
      ...(pr.mergeHeadline ? { MERGE: pr.mergeHeadline } : {}),
      ...(pr.squashHeadline ? { SQUASH: pr.squashHeadline } : {}),
    },
  };
}

/** A push, a force push, a review request or a draft marked ready; anything else is left out. */
export function toActivity(raw: RawActivity): ActivityEvent | null {
  switch (raw.__typename) {
    case "PullRequestCommit": {
      const commit = raw.commit;
      if (!commit?.committedDate) return null;
      return {
        kind: "commit",
        at: commit.committedDate,
        actor: commit.author?.user?.login ?? commit.author?.name ?? null,
        detail: commit.messageHeadline ?? "",
      };
    }
    case "HeadRefForcePushedEvent":
      return raw.createdAt ? { kind: "force-push", at: raw.createdAt, actor: raw.actor?.login ?? null, detail: "" } : null;
    case "ReviewRequestedEvent": {
      const reviewer = raw.requestedReviewer;
      const name = reviewer?.__typename === "Team" ? reviewer.name : reviewer?.login;
      return raw.createdAt ? { kind: "review-request", at: raw.createdAt, actor: raw.actor?.login ?? null, detail: name ?? "" } : null;
    }
    case "ReadyForReviewEvent":
      return raw.createdAt ? { kind: "ready", at: raw.createdAt, actor: raw.actor?.login ?? null, detail: "" } : null;
    default:
      return null;
  }
}

/** A check run of GitHub Actions or another app, or a commit status, in four states. */
export function toCheck(raw: RawCheck): Check {
  if (raw.__typename === "StatusContext") {
    const state = raw.state === "SUCCESS" ? "success" : raw.state === "FAILURE" || raw.state === "ERROR" ? "failure" : "pending";
    return { name: raw.context ?? "", state, url: raw.targetUrl ?? null };
  }
  let state: string;
  if (raw.status !== "COMPLETED") state = "pending";
  else if (raw.conclusion === "SUCCESS") state = "success";
  else if (raw.conclusion === "SKIPPED" || raw.conclusion === "NEUTRAL" || raw.conclusion === "CANCELLED" || raw.conclusion === "STALE") {
    state = "skipped";
  } else state = "failure";
  return { name: raw.name ?? "", state, url: raw.detailsUrl ?? null };
}

const CHECK_ORDER: Record<string, number> = { failure: 0, pending: 1, success: 2, skipped: 3 };

export function sortChecks(checks: Check[]): Check[] {
  return [...checks].sort((a, b) => (CHECK_ORDER[a.state] ?? 4) - (CHECK_ORDER[b.state] ?? 4) || a.name.localeCompare(b.name));
}

const REVIEWER_ORDER: Record<string, number> = { CHANGES_REQUESTED: 0, APPROVED: 1, REQUESTED: 2, COMMENTED: 3, DISMISSED: 4 };

/**
 * Who reviewed, with their latest review, and who is asked to. Someone asked again shows as asked.
 * The author is left out, since replies of the author on line comments count as reviews.
 */
export function reviewersOf(pr: RawOverview): Reviewer[] {
  const author = pr.author?.login;
  const byName = new Map<string, Reviewer>();
  for (const review of pr.latestReviews?.nodes ?? []) {
    const name = review?.author?.login;
    if (!name || name === author || !review.state || review.state === "PENDING") continue;
    byName.set(name, { name, team: false, state: review.state });
  }
  for (const request of pr.reviewRequests?.nodes ?? []) {
    const reviewer = request?.requestedReviewer;
    if (!reviewer) continue;
    const team = reviewer.__typename === "Team";
    const name = team ? reviewer.name : reviewer.login;
    if (name) byName.set(name, { name, team, state: "REQUESTED" });
  }
  return [...byName.values()].sort((a, b) => (REVIEWER_ORDER[a.state] ?? 5) - (REVIEWER_ORDER[b.state] ?? 5) || a.name.localeCompare(b.name));
}

/** The user's own pending review comes back too; it is not on the conversation yet. */
export function toTimelineItem(raw: RawTimelineItem): TimelineItem | null {
  if (!raw.id || !raw.url) return null;
  const common = {
    id: raw.id,
    author: raw.author?.login ?? null,
    bot: raw.author?.__typename === "Bot",
    body: raw.body ?? "",
    images: imageSourcesOf(raw.body ?? "", raw.bodyHTML ?? ""),
    url: raw.url,
    mine: raw.viewerDidAuthor === true,
  };
  if (raw.__typename === "IssueComment") {
    return { ...common, kind: "comment", at: raw.createdAt ?? "", reviewState: null, lineComments: 0, hidden: raw.isMinimized === true };
  }
  if (raw.__typename === "PullRequestReview" && raw.state && raw.state !== "PENDING") {
    return {
      ...common,
      kind: "review",
      at: raw.submittedAt ?? raw.createdAt ?? "",
      reviewState: raw.state,
      lineComments: raw.comments?.totalCount ?? 0,
      hidden: false,
    };
  }
  return null;
}
