import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** A GitHub owner or repository name. Anything else is refused before it reaches `gh`. */
const githubName = z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100);

export const prRefSchema = z.object({
  owner: githubName,
  repo: githubName,
  number: z.number().int().positive(),
});
export type PrRef = z.infer<typeof prRefSchema>;

/**
 * One pull request in a list. Enum-like values from GitHub stay plain strings, so a value GitHub
 * adds later does not make the whole list fail validation.
 */
export const prSummarySchema = z.object({
  owner: z.string(),
  repo: z.string(),
  number: z.number().int(),
  title: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  isDraft: z.boolean(),
  updatedAt: z.string(),
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or null when the repository requires no review. */
  reviewDecision: z.string().nullable(),
  /** SUCCESS, FAILURE, ERROR, PENDING or EXPECTED for the head commit, or null without checks. */
  checks: z.string().nullable(),
  additions: z.number().int(),
  deletions: z.number().int(),
  changedFiles: z.number().int(),
});
export type PrSummary = z.infer<typeof prSummarySchema>;

export const prListSchema = z.object({
  /** Open pull requests that ask the user for a review. */
  reviewRequested: z.array(prSummarySchema),
  /** Open pull requests the user has reviewed and is no longer asked to review. */
  reviewedByMe: z.array(prSummarySchema),
  /** Open pull requests the user opened. */
  mine: z.array(prSummarySchema),
  fetchedAt: z.string(),
});
export type PrList = z.infer<typeof prListSchema>;

export const listPrsRpc = defineRpc({
  name: "prs.list",
  input: z.object({ refresh: z.boolean().optional() }),
  output: prListSchema,
});

export const prFileSchema = z.object({
  path: z.string(),
  /** The old path of a renamed or copied file. */
  previousPath: z.string().nullable(),
  /** added, removed, modified, renamed, copied, changed or unchanged. */
  status: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
  /** VIEWED, UNVIEWED or DISMISSED (viewed, then changed again), as on GitHub. */
  viewedState: z.string().nullable(),
  /** False for binary files and for diffs too large for GitHub to return. */
  hasPatch: z.boolean(),
  /** The file in the "Files changed" tab of the pull request on GitHub. */
  githubUrl: z.string(),
});
export type PrFile = z.infer<typeof prFileSchema>;

export const prDetailSchema = z.object({
  title: z.string(),
  url: z.string(),
  author: z.string().nullable(),
  /** OPEN, CLOSED or MERGED. */
  state: z.string(),
  isDraft: z.boolean(),
  baseRef: z.string(),
  headRef: z.string(),
  headSha: z.string(),
  files: z.array(prFileSchema),
  /** GitHub lists at most 3000 files of a pull request. */
  filesTruncated: z.boolean(),
});
export type PrDetail = z.infer<typeof prDetailSchema>;

export const prDetailRpc = defineRpc({
  name: "pr.detail",
  input: prRefSchema.extend({ refresh: z.boolean().optional() }),
  output: prDetailSchema,
});

/** The diff of one file at the given head commit. `stale` asks the client to load the detail again. */
export const filePatchRpc = defineRpc({
  name: "pr.patch",
  input: prRefSchema.extend({ headSha: z.string().regex(/^[0-9a-f]{40,64}$/), path: z.string().min(1) }),
  output: z.object({ patch: z.string().nullable(), stale: z.boolean() }),
});

/** The daemon refuses a write with this message when new commits arrived since the user loaded the diff. */
export const HEAD_MOVED_MESSAGE =
  "PR に新しいコミットが push されました。再取得して、最新の差分を見てから操作してください。";

const headShaSchema = z.string().regex(/^[0-9a-f]{40,64}$/);
const commentBodySchema = z.string().trim().min(1).max(65_536);

export const threadCommentSchema = z.object({
  id: z.string(),
  body: z.string(),
  author: z.string().nullable(),
  createdAt: z.string(),
  /** In the user's review that has not been submitted yet. Only the user can see it. */
  pending: z.boolean(),
  mine: z.boolean(),
});
export type ThreadComment = z.infer<typeof threadCommentSchema>;

export const threadSchema = z.object({
  id: z.string(),
  path: z.string(),
  /** The last commented line. Null when the lines are no longer in the diff. */
  line: z.number().int().nullable(),
  /** LEFT (the old file) or RIGHT (the new file). */
  side: z.string(),
  /** The first line of a multi-line comment, or null for a single line. */
  startLine: z.number().int().nullable(),
  startSide: z.string().nullable(),
  outdated: z.boolean(),
  resolved: z.boolean(),
  comments: z.array(threadCommentSchema),
});
export type Thread = z.infer<typeof threadSchema>;

/** Review threads of a pull request, including the comments of the user's review not yet submitted. */
export const prThreadsRpc = defineRpc({
  name: "pr.threads",
  input: prRefSchema,
  output: z.object({ threads: z.array(threadSchema), truncated: z.boolean() }),
});

/**
 * Writes carry the head commit the user was looking at. The daemon refuses the write when new
 * commits arrived since, so nothing is marked viewed or commented on a diff the user has not seen.
 */
const writeSchema = prRefSchema.extend({ headSha: headShaSchema });

export const setViewedRpc = defineRpc({
  name: "pr.viewed",
  input: writeSchema.extend({ path: z.string().min(1), viewed: z.boolean() }),
  output: z.object({}),
});

/** Adds a line comment to the user's pending review, starting one when there is none. */
export const addCommentRpc = defineRpc({
  name: "pr.comment.add",
  input: writeSchema.extend({
    path: z.string().min(1),
    line: z.number().int().positive(),
    side: z.enum(["LEFT", "RIGHT"]),
    /** The first line of a multi-line comment. Leave both out for a single line. */
    startLine: z.number().int().positive().optional(),
    startSide: z.enum(["LEFT", "RIGHT"]).optional(),
    body: commentBodySchema,
  }),
  output: z.object({}),
});

export const editCommentRpc = defineRpc({
  name: "pr.comment.edit",
  input: prRefSchema.extend({ commentId: z.string().min(1), body: commentBodySchema }),
  output: z.object({}),
});

export const deleteCommentRpc = defineRpc({
  name: "pr.comment.delete",
  input: prRefSchema.extend({ commentId: z.string().min(1) }),
  output: z.object({}),
});

export const REVIEW_EVENTS = ["COMMENT", "APPROVE", "REQUEST_CHANGES"] as const;
export type ReviewEvent = (typeof REVIEW_EVENTS)[number];

/** Publishes the pending review, or a review without line comments when there is none. */
export const submitReviewRpc = defineRpc({
  name: "pr.review.submit",
  input: writeSchema.extend({
    event: z.enum(REVIEW_EVENTS),
    body: z.string().max(65_536),
    /** The pending comments the user saw in the dialog. A different count on GitHub stops the submit. */
    expectedComments: z.number().int().min(0),
  }),
  output: z.object({ url: z.string().nullable() }),
});

/**
 * The whole new file at the head commit, for showing the unchanged lines around the hunks. `text`
 * is null when the file is missing at that commit or binary; `tooLarge` marks files left unloaded.
 */
export const fileTextRpc = defineRpc({
  name: "pr.file.text",
  input: prRefSchema.extend({ headSha: headShaSchema, path: z.string().min(1) }),
  output: z.object({ text: z.string().nullable(), tooLarge: z.boolean() }),
});

/** One check on the head commit, such as a CI job. */
export const checkSchema = z.object({
  name: z.string(),
  /** failure, pending, success, or skipped (also for neutral and cancelled runs). */
  state: z.string(),
  url: z.string().nullable(),
});
export type Check = z.infer<typeof checkSchema>;

export const reviewerSchema = z.object({
  /** A user's login, or a team's name. */
  name: z.string(),
  team: z.boolean(),
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED, or REQUESTED while a review is asked for. */
  state: z.string(),
});
export type Reviewer = z.infer<typeof reviewerSchema>;

/** A comment on the conversation, or a submitted review. Line comments show in the diff instead. */
export const timelineItemSchema = z.object({
  id: z.string(),
  kind: z.enum(["comment", "review"]),
  author: z.string().nullable(),
  bot: z.boolean(),
  at: z.string(),
  body: z.string(),
  url: z.string(),
  /** APPROVED, CHANGES_REQUESTED, COMMENTED or DISMISSED for a review, null for a comment. */
  reviewState: z.string().nullable(),
  /** How many line comments a review has. */
  lineComments: z.number().int(),
  /** Hidden on GitHub, as spam, off topic, outdated, resolved or a duplicate. */
  hidden: z.boolean(),
  /** Written by the user. */
  mine: z.boolean(),
});
export type TimelineItem = z.infer<typeof timelineItemSchema>;

/** Something that happened to the branch or the reviewers, for the summary of recent activity. */
export const activityEventSchema = z.object({
  /** commit, force-push, review-request or ready (marked ready for review). */
  kind: z.string(),
  at: z.string(),
  actor: z.string().nullable(),
  /** The commit's first line, or who was asked to review. */
  detail: z.string(),
});
export type ActivityEvent = z.infer<typeof activityEventSchema>;

/** What decides whether the pull request can be merged, and how. */
export const mergeInfoSchema = z.object({
  /** OPEN, CLOSED or MERGED. */
  state: z.string(),
  isDraft: z.boolean(),
  /** CLEAN, UNSTABLE, HAS_HOOKS, BLOCKED, BEHIND, DIRTY or UNKNOWN, as GitHub works it out. */
  mergeStateStatus: z.string(),
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or null when no review is required. */
  reviewDecision: z.string().nullable(),
  /** The head commit GitHub has now, which can be newer than the diff on screen. */
  headSha: z.string(),
  /** The base branch merges through a merge queue, which this plugin does not use. */
  mergeQueue: z.boolean(),
  /** MERGE, SQUASH and REBASE, as the repository allows them. */
  methods: z.array(z.string()),
  defaultMethod: z.string().nullable(),
  /** The user may push to the repository, which merging needs. */
  canWrite: z.boolean(),
  deleteBranchOnMerge: z.boolean(),
  /** The first line GitHub gives the merge commit, by method. Rebasing makes no merge commit. */
  headlines: z.record(z.string(), z.string()),
});
export type MergeInfo = z.infer<typeof mergeInfoSchema>;

/** What GitHub shows on the conversation page of a pull request, apart from the title. */
export const prOverviewSchema = z.object({
  body: z.string(),
  createdAt: z.string(),
  /** MERGEABLE, CONFLICTING, or UNKNOWN while GitHub works it out. */
  mergeable: z.string().nullable(),
  commits: z.number().int(),
  additions: z.number().int(),
  deletions: z.number().int(),
  changedFiles: z.number().int(),
  labels: z.array(z.object({ name: z.string(), color: z.string() })),
  reviewers: z.array(reviewerSchema),
  /** Failures first, then running checks. */
  checks: z.array(checkSchema),
  checksTruncated: z.boolean(),
  /** The newest comments and reviews, oldest first. The user's own pending review is left out. */
  timeline: z.array(timelineItemSchema),
  /** Older comments and reviews, which only GitHub shows. */
  olderOmitted: z.number().int(),
  merge: mergeInfoSchema,
  /** The login of the user, as GitHub knows it. */
  viewer: z.string().nullable(),
  /** The user's latest submitted review, and the commit it was made on. */
  viewerReview: z.object({ at: z.string(), sha: z.string().nullable() }).nullable(),
  /** Pushes, review requests and the like, oldest first; the newest 50. */
  activity: z.array(activityEventSchema),
  /** Older pushes and requests that were not read. */
  activityOmitted: z.number().int(),
});
export type PrOverview = z.infer<typeof prOverviewSchema>;

export const prOverviewRpc = defineRpc({
  name: "pr.overview",
  input: prRefSchema,
  output: prOverviewSchema,
});

export const MERGE_METHOD_VALUES = ["MERGE", "SQUASH", "REBASE"] as const;
export type MergeMethod = (typeof MERGE_METHOD_VALUES)[number];

/**
 * Merges the pull request when its head is still the commit the user looked at. GitHub's rules
 * decide the rest; a merge they refuse fails with GitHub's message.
 */
export const mergePrRpc = defineRpc({
  name: "pr.merge",
  input: prRefSchema.extend({ headSha: headShaSchema, method: z.enum(MERGE_METHOD_VALUES) }),
  output: z.object({}),
});
