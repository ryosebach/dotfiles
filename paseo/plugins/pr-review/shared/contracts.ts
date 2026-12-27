import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { GITHUB_HOST, isGitHubHost } from "./hosts";
import { MAX_STACK_LAYERS } from "./stack-run";

/** A GitHub owner or repository name. Anything else is refused before it reaches `gh`. */
const githubName = z.string().regex(/^[A-Za-z0-9_.-]+$/).max(100);

/** The GitHub host of a pull request (shared/hosts.ts). One kept or asked for without a host is on github.com. */
const githubHost = z.string().refine(isGitHubHost).default(GITHUB_HOST);

export const prRefSchema = z.object({
  host: githubHost,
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
  host: z.string(),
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
  /** The GitHub stack the pull request is part of, and where in it, or null. */
  stack: z
    .object({
      id: z.string(),
      number: z.number().int(),
      size: z.number().int(),
      /** As GitHub numbers it; the lowest sits on the stack's base branch. */
      position: z.number().int(),
    })
    .nullable(),
});
export type PrSummary = z.infer<typeof prSummarySchema>;

export const prListSchema = z.object({
  /** Open pull requests that ask the user for a review. */
  reviewRequested: z.array(prSummarySchema),
  /** Open pull requests the user has reviewed and is no longer asked to review. */
  reviewedByMe: z.array(prSummarySchema),
  /** Open pull requests the user opened. */
  mine: z.array(prSummarySchema),
  /** Hosts whose pull requests could not be read, and why. The lists go without them. */
  unreachable: z.array(z.object({ host: z.string(), reason: z.string() })),
  /** How many pull requests are left out because their repository has moved to an enterprise's host. */
  movedAway: z.number().int(),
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
  /** A lock file, or code that a tool writes (server/generated.ts). Its diff waits until the user asks, and a pre-review agent gets none. */
  generated: z.boolean(),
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

/**
 * The bytes of an image of a GitHub text, read by the daemon from GitHub's address of it (one of
 * `images`) and kept a while, so it still shows once the address's signature has run out.
 */
export const imageBytesRpc = defineRpc({
  name: "pr.image",
  input: z.object({ url: z.string().max(4096) }),
  output: z.instanceof(Uint8Array),
});

/** What a card shows of a pull request a link points at. Enum-like values stay plain strings, as in the list. */
const prPreviewSchema = z.object({
  kind: z.literal("pr"),
  title: z.string(),
  url: z.string(),
  /** OPEN, MERGED or CLOSED. */
  state: z.string(),
  isDraft: z.boolean(),
  author: z.string().nullable(),
  updatedAt: z.string(),
  additions: z.number().int(),
  deletions: z.number().int(),
  changedFiles: z.number().int(),
  /** APPROVED, CHANGES_REQUESTED, REVIEW_REQUIRED, or null when the repository requires no review. */
  reviewDecision: z.string().nullable(),
  /** SUCCESS, FAILURE, ERROR, PENDING or EXPECTED for the head commit, or null without checks. */
  checks: z.string().nullable(),
});

/** What a card shows of an issue a link points at. */
const issuePreviewSchema = z.object({
  kind: z.literal("issue"),
  title: z.string(),
  url: z.string(),
  /** OPEN or CLOSED. */
  state: z.string(),
  /** Why it was closed, such as COMPLETED, NOT_PLANNED or DUPLICATE; null when GitHub does not say. */
  stateReason: z.string().nullable(),
  author: z.string().nullable(),
  updatedAt: z.string(),
  comments: z.number().int(),
  labels: z.array(z.string()),
});

/**
 * A pull request or an issue, by the number a link points at. Paseo links a `#123` in a reply to
 * the issue page, which GitHub also serves for a pull request, so the number decides which it is.
 */
export const linkPreviewSchema = z.discriminatedUnion("kind", [prPreviewSchema, issuePreviewSchema]);
export type LinkPreview = z.infer<typeof linkPreviewSchema>;

export const linkPreviewRpc = defineRpc({
  name: "pr.link.preview",
  input: prRefSchema,
  output: linkPreviewSchema,
});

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
  /**
   * GitHub's addresses of the body's images, by the address the body gives each: signed ones of
   * uploads, valid for five minutes, and GitHub's proxy for the rest. See shared/images.ts.
   */
  images: z.record(z.string(), z.string()).default({}),
  author: z.string().nullable(),
  /** GitHub's address of the author's avatar: on avatars.githubusercontent.com, or on an enterprise's own host. */
  avatarUrl: z.string().nullable().default(null),
  createdAt: z.string(),
  /** In the user's review that has not been submitted yet. Only the user can see it. */
  pending: z.boolean(),
  mine: z.boolean(),
});
export type ThreadComment = z.infer<typeof threadCommentSchema>;

export const threadSchema = z.object({
  id: z.string(),
  path: z.string(),
  /** Whether it is on the file as a whole, and so on no line. */
  wholeFile: z.boolean().default(false),
  /** The last commented line. Null when the lines are no longer in the diff. */
  line: z.number().int().nullable(),
  /** LEFT (the old file) or RIGHT (the new file). */
  side: z.string(),
  /** The first line of a multi-line comment, or null for a single line. */
  startLine: z.number().int().nullable(),
  startSide: z.string().nullable(),
  outdated: z.boolean(),
  resolved: z.boolean(),
  /** Whether GitHub lets the user mark the thread resolved, or unresolved again. */
  canResolve: z.boolean().default(false),
  canUnresolve: z.boolean().default(false),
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

/**
 * A reply to a review thread. `review` adds it to the user's pending review; `now` publishes it at
 * once, and is refused while the user has a pending review.
 */
export const replyRpc = defineRpc({
  name: "pr.comment.reply",
  input: writeSchema.extend({
    threadId: z.string().min(1),
    body: commentBodySchema,
    mode: z.enum(["review", "now"]),
  }),
  output: z.object({ pending: z.boolean() }),
});

/**
 * Marks a review thread resolved, or unresolved again, as GitHub's "Resolve conversation" does.
 * Everyone sees it at once. It is about the conversation, not the lines of a commit, so it carries
 * no head commit. Gives the thread's state after.
 */
export const resolveThreadRpc = defineRpc({
  name: "pr.thread.resolve",
  input: prRefSchema.extend({ threadId: z.string().min(1), resolved: z.boolean() }),
  output: z.object({ resolved: z.boolean() }),
});

/** A comment on the pull request's conversation, published at once. */
export const postCommentRpc = defineRpc({
  name: "pr.comment.post",
  input: prRefSchema.extend({ body: commentBodySchema }),
  output: z.object({ url: z.string().nullable() }),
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
  /**
   * GitHub's addresses of the body's images, by the address the body gives each: signed ones of
   * uploads, valid for five minutes, and GitHub's proxy for the rest. See shared/images.ts.
   */
  images: z.record(z.string(), z.string()).default({}),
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
  /** GitHub's addresses of the description's images, as `images` of a comment. */
  bodyImages: z.record(z.string(), z.string()).default({}),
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

/** Labels and metadata keys of the pre-review, an agent that drafts review comments for the user. */
export const PRE_REVIEW = {
  /** Agent label that marks a pre-review agent, so the daemon hands it this plugin's tools. */
  label: "pr-review.role",
  role: "prereview",
  /** Workspace and agent metadata: the pull request under review. */
  pr: "pr-review.pr",
  /** Workspace metadata: what the agent handed back. */
  result: "pr-review.result",
} as const;

/** Workspace metadata of a stack pre-review: what the agent handed back for one of its layers. */
export const stackResultKey = (number: number) => `${PRE_REVIEW.result}#${number}`;

/**
 * A pre-review stays until every pull request it covers is merged or closed, or until it has gone
 * unused this many days, whichever comes first; the user can also clean it up before. Set to 14 on
 * 2026-12-18, to be looked at again from the cleanup log.
 */
export const PREREVIEW_IDLE_DAYS = 14;

export const SEVERITIES = ["must", "should", "nit", "question"] as const;

export const prIdentitySchema = z.object({
  host: githubHost,
  owner: githubName,
  repo: githubName,
  number: z.number().int().positive(),
  headSha: headShaSchema,
});
export type PrIdentity = z.infer<typeof prIdentitySchema>;

/** A layer of a stack pre-review: one pull request, pinned at the head commit the run started on. */
export const stackLayerSchema = z.object({
  number: z.number().int().positive(),
  headSha: headShaSchema,
  /** As GitHub numbers it in the stack. */
  position: z.number().int(),
  title: z.string(),
});
export type StackLayer = z.infer<typeof stackLayerSchema>;

/** A review comment the agent proposes. Nothing is sent until the user adopts it. */
export const suggestionSchema = z.object({
  path: z.string().min(1).max(1000),
  /** The last line, as GitHub addresses line comments. */
  line: z.number().int().positive(),
  side: z.enum(["LEFT", "RIGHT"]),
  /** The first line of a range on the same side, or null for one line. */
  startLine: z.number().int().positive().nullable(),
  severity: z.enum(SEVERITIES),
  body: z.string().min(1).max(4000),
});
export type Suggestion = z.infer<typeof suggestionSchema>;

export const prereviewResultSchema = z.object({
  /** The head commit the suggestions point into. */
  headSha: headShaSchema,
  summary: z.string().max(4000),
  suggestions: z.array(suggestionSchema).max(100),
  submittedAt: z.string(),
});
export type PrereviewResult = z.infer<typeof prereviewResultSchema>;

/**
 * A Claude model as Paseo names it for a pre-review: the provider and the model's id, such as
 * `claude/claude-opus-5-6`. Which models a pre-review runs on is Paseo's list of the day
 * (shared/models.ts); the daemon checks a request against it.
 */
export const PREREVIEW_PROVIDER = /^claude\/claude-[a-z]+-\d+(?:-\d+)*$/;

const prereviewProviderSchema = z.string().regex(PREREVIEW_PROVIDER);

/**
 * How hard a pre-review agent thinks: the ids of Paseo's thinking options, with Paseo's labels.
 * Choosing none leaves the provider's default. Options that change how the agent works rather than
 * how hard it thinks, such as Codex's ultra (which hands parts of the task to other agents) and
 * persistent, are not offered.
 */
export const PREREVIEW_EFFORTS = [
  { id: "off", label: "Off" },
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra High" },
  { id: "max", label: "Max" },
] as const;
export type PrereviewEffort = (typeof PREREVIEW_EFFORTS)[number]["id"];

export const prereviewEffortSchema = z.enum(PREREVIEW_EFFORTS.map((effort) => effort.id) as [PrereviewEffort, ...PrereviewEffort[]]);

/** A model a pre-review can run on: its provider and id, its name, and the efforts it takes, in order. */
export const prereviewModelSchema = z.object({
  provider: prereviewProviderSchema,
  label: z.string(),
  efforts: z.array(prereviewEffortSchema),
});
export type PrereviewModel = z.infer<typeof prereviewModelSchema>;

/** The models a pre-review can run on now, the default first. */
export const prereviewModelsRpc = defineRpc({
  name: "prereview.models",
  input: z.object({}),
  output: z.object({ models: z.array(prereviewModelSchema) }),
});

export const effortLabel = (effort: string) => PREREVIEW_EFFORTS.find((option) => option.id === effort)?.label ?? effort;

export const prereviewRunSchema = z.object({
  workspaceId: z.string(),
  /** review: started to draft a review. ask: started by a question about some lines. */
  kind: z.string(),
  agentId: z.string().nullable(),
  /**
   * initializing, idle, running, error or closed, as Paseo reports the agent: closed is an agent Paseo
   * put to rest an hour after its last use, which a message opens again. archived for an archived
   * agent; null when it is gone.
   */
  agentStatus: z.string().nullable(),
  /** The head commit the run reviews. */
  headSha: z.string(),
  provider: z.string().nullable(),
  /** The thinking option the agent started with, or null for the provider's default. */
  effort: z.string().nullable().default(null),
  startedAt: z.string(),
  result: prereviewResultSchema.nullable(),
  /**
   * One agent reviews several layers of a stack: the layers, bottom first, whether each has its
   * review handed back, and the one checked out. `headSha` and `result` are this pull request's.
   * Absent for a pre-review of one pull request.
   */
  stack: z
    .object({
      layers: z.array(stackLayerSchema.extend({ reviewed: z.boolean() })),
      checkedOut: z.number().int(),
    })
    .optional(),
});
export type PrereviewRun = z.infer<typeof prereviewRunSchema>;

/** A pre-review result kept by the plugin, so it stays readable after its workspace is archived. */
export const storedReviewSchema = prereviewResultSchema.extend({
  agentId: z.string(),
  provider: z.string(),
  /** Null for the provider's default, and for results kept before the effort could be chosen. */
  effort: z.string().nullable().default(null),
  startedAt: z.string(),
});
export type StoredReview = z.infer<typeof storedReviewSchema>;

export const prereviewStatusSchema = z.object({
  /** Paseo knows a local clone of the repository, which a pre-review checks the pull request out of. */
  cloned: z.boolean(),
  /** The pre-review whose workspace still exists, if any. */
  run: prereviewRunSchema.nullable(),
  /** Results handed back so far, newest first, including the current run's. */
  history: z.array(storedReviewSchema),
});
export type PrereviewStatus = z.infer<typeof prereviewStatusSchema>;

export const prereviewStatusRpc = defineRpc({
  name: "pr.prereview.status",
  input: prRefSchema,
  output: prereviewStatusSchema,
});

/**
 * Checks the pull request out into a new worktree and starts an agent that drafts review comments.
 * The daemon checks the effort against the model; none leaves the provider's default.
 */
export const prereviewStartRpc = defineRpc({
  name: "pr.prereview.start",
  input: prRefSchema.extend({ headSha: headShaSchema, provider: prereviewProviderSchema, effort: prereviewEffortSchema.optional() }),
  output: z.object({ workspaceId: z.string(), agentId: z.string() }),
});

/**
 * Sends a question to the pull request's pre-review agent, behind any turn it is running. Without
 * one, starts it, with the question as its first message; only then do the model and effort count.
 */
export const prereviewAskRpc = defineRpc({
  name: "pr.prereview.ask",
  input: prRefSchema.extend({
    headSha: headShaSchema,
    provider: prereviewProviderSchema,
    effort: prereviewEffortSchema.optional(),
    text: z.string().trim().min(1).max(20_000),
  }),
  output: z.object({ agentId: z.string(), started: z.boolean() }),
});

/**
 * Checks out the top of the layers of the pull request's stack that one pre-review covers, and
 * starts one agent that reviews each of them. `numbers` are the layers the user was shown, bottom
 * first; the daemon works them out again and refuses when they differ. The effort is checked
 * against the model as for one pull request.
 */
export const prereviewStackStartRpc = defineRpc({
  name: "pr.prereview.stack.start",
  input: prRefSchema.extend({
    headSha: headShaSchema,
    provider: prereviewProviderSchema,
    effort: prereviewEffortSchema.optional(),
    numbers: z.array(z.number().int().positive()).min(2).max(MAX_STACK_LAYERS),
  }),
  output: z.object({ workspaceId: z.string(), agentId: z.string(), numbers: z.array(z.number().int()) }),
});

/**
 * Archives the pre-review workspace, which removes its worktree and stops its agent. A stack
 * pre-review is archived from any of its layers.
 */
export const prereviewArchiveRpc = defineRpc({
  name: "pr.prereview.archive",
  input: prRefSchema,
  output: z.object({}),
});

/**
 * Reviews the pull request's new head commit. The pre-review's own agent goes on in its session
 * when it can (`continued`); otherwise the pre-review is archived and a new agent starts with the
 * review handed back last, on the model and effort given. Either goes over what changed since.
 */
export const prereviewRereviewRpc = defineRpc({
  name: "pr.prereview.rereview",
  input: prRefSchema.extend({ headSha: headShaSchema, provider: prereviewProviderSchema, effort: prereviewEffortSchema.optional() }),
  output: z.object({ workspaceId: z.string(), agentId: z.string(), continued: z.boolean() }),
});

/** A GitHub stack: pull requests that build on each other, bottom first. */
export const stackSchema = z.object({
  number: z.number().int(),
  size: z.number().int(),
  /** The branch the bottom pull request merges into. */
  baseRef: z.string(),
  entries: z.array(
    z.object({
      /** 1 is the bottom, on the base branch. */
      position: z.number().int(),
      number: z.number().int(),
      title: z.string(),
      /** OPEN, CLOSED or MERGED. Merged layers stay in the stack. */
      state: z.string(),
      isDraft: z.boolean(),
      /** The user's latest review of this layer approved it. */
      approvedByMe: z.boolean(),
      /** Lines added and removed, which decide how many layers one pre-review covers. */
      additions: z.number().int().optional(),
      deletions: z.number().int().optional(),
    }),
  ),
});
export type Stack = z.infer<typeof stackSchema>;

export const prStackRpc = defineRpc({
  name: "pr.stack",
  input: prRefSchema,
  output: z.object({ stack: stackSchema.nullable(), position: z.number().int().nullable() }),
});
