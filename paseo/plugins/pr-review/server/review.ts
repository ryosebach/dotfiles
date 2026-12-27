import { HEAD_MOVED_MESSAGE, type MergeMethod, type PrRef, type ReviewEvent, type Thread } from "../shared/contracts";
import { prName } from "../shared/hosts";
import { imageSourcesOf } from "../shared/images";
import { graphql } from "./gh";
import { forgetList } from "./github";

const THREADS_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
        totalCount
        nodes {
          id path subjectType line diffSide startLine startDiffSide isOutdated isResolved viewerCanResolve viewerCanUnresolve
          comments(first: 50) { nodes { id body bodyHTML createdAt state viewerDidAuthor author { login avatarUrl(size: 64) } } }
        }
      }
    }
  }
}`;

/** What every write needs: the node id, the head commit, and the user's pending review if any. */
const WRITE_CONTEXT_FIELDS = `id headRefOid
      reviews(states: PENDING, first: 5) { nodes { id viewerDidAuthor comments { totalCount } } }`;

const WRITE_CONTEXT_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      ${WRITE_CONTEXT_FIELDS}
    }
  }
}`;

/** The same, with the pull request of the thread a reply goes to. */
const REPLY_CONTEXT_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $thread: ID!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      ${WRITE_CONTEXT_FIELDS}
    }
  }
  node(id: $thread) { ... on PullRequestReviewThread { pullRequest { id } } }
}`;

/** A comment's state and owner, checked before it is edited or deleted. */
const COMMENT_QUERY = `
query($id: ID!) {
  node(id: $id) {
    ... on PullRequestReviewComment {
      state viewerDidAuthor
      pullRequest { number repository { name owner { login } } }
    }
  }
}`;

/** A thread's state, what GitHub lets the user do with it, and its pull request, beside the one it is to be on. */
const THREAD_STATE_QUERY = `
query($owner: String!, $repo: String!, $number: Int!, $thread: ID!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { id } }
  node(id: $thread) { ... on PullRequestReviewThread { isResolved viewerCanResolve viewerCanUnresolve pullRequest { id } } }
}`;

const RESOLVE_THREAD = `
mutation($thread: ID!) {
  resolveReviewThread(input: { threadId: $thread }) { thread { isResolved } }
}`;

const UNRESOLVE_THREAD = `
mutation($thread: ID!) {
  unresolveReviewThread(input: { threadId: $thread }) { thread { isResolved } }
}`;

/** The pull request's node id, for a comment on its conversation. */
const PR_ID_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { id } }
}`;

/** A comment on the conversation. GitHub has no pending state for these: it is published at once. */
const ADD_PR_COMMENT = `
mutation($id: ID!, $body: String!) {
  addComment(input: { subjectId: $id, body: $body }) { commentEdge { node { url } } }
}`;

const MARK_VIEWED = `mutation($id: ID!, $path: String!) { markFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`;
const UNMARK_VIEWED = `mutation($id: ID!, $path: String!) { unmarkFileAsViewed(input: { pullRequestId: $id, path: $path }) { clientMutationId } }`;

/** A review without an event stays pending: only its author sees it until it is submitted. */
const START_REVIEW = `
mutation($id: ID!, $sha: GitObjectID!) {
  addPullRequestReview(input: { pullRequestId: $id, commitOID: $sha }) { pullRequestReview { id } }
}`;

/** GitHub answers a line outside the diff with a null thread and no error. */
const ADD_THREAD = `
mutation($reviewId: ID!, $path: String!, $line: Int!, $side: DiffSide!, $startLine: Int, $startSide: DiffSide, $body: String!) {
  addPullRequestReviewThread(input: {
    pullRequestReviewId: $reviewId, path: $path, line: $line, side: $side, startLine: $startLine, startSide: $startSide, body: $body
  }) {
    thread { id }
  }
}`;

const DELETE_REVIEW = `mutation($id: ID!) { deletePullRequestReview(input: { pullRequestReviewId: $id }) { clientMutationId } }`;

/** A reply that goes into the user's pending review. The review id is required, so it is never published by mistake. */
const REPLY_IN_REVIEW = `
mutation($threadId: ID!, $reviewId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, pullRequestReviewId: $reviewId, body: $body }) {
    comment { id state }
  }
}`;

/** A reply without a review, which GitHub publishes at once, as its "Add single comment" does. */
const REPLY_NOW = `
mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) {
    comment { id state }
  }
}`;

const EDIT_COMMENT = `
mutation($id: ID!, $body: String!) {
  updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) { clientMutationId }
}`;

/** Deleting the last comment of a pending review also removes the review on GitHub. */
const DELETE_COMMENT = `mutation($id: ID!) { deletePullRequestReviewComment(input: { id: $id }) { clientMutationId } }`;

const SUBMIT_PENDING = `
mutation($reviewId: ID!, $event: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: { pullRequestReviewId: $reviewId, event: $event, body: $body }) { pullRequestReview { url } }
}`;

const SUBMIT_NEW = `
mutation($id: ID!, $sha: GitObjectID!, $event: PullRequestReviewEvent!, $body: String) {
  addPullRequestReview(input: { pullRequestId: $id, commitOID: $sha, event: $event, body: $body }) { pullRequestReview { url } }
}`;

export const LINE_OUTSIDE_DIFF_MESSAGE = "この行にはコメントできません。差分に含まれる行だけにコメントできます。";
export const COUNT_MISMATCH_MESSAGE =
  "送信前のコメントの数が、画面と GitHub で合いません。GitHub の画面で足したコメントがあるかもしれないので、再取得してから送信してください。";
export const NOT_PENDING_MESSAGE = "変更できるのは、自分の送信前のコメントだけです。";
export const OTHER_THREAD_MESSAGE = "このスレッドは、開いている PR のものではありません。";
export const PENDING_REVIEW_EXISTS_MESSAGE =
  "送信前のレビューがあるので、返信だけを先に送ることはできません。返信をレビューに入れて、レビューと一緒に送信してください。";
const REPLY_REFUSED_MESSAGE = "GitHub が返信を受け付けませんでした。";
export const CANNOT_RESOLVE_MESSAGE = "このスレッドを解決済みにする権限がありません。";
export const CANNOT_UNRESOLVE_MESSAGE = "このスレッドを未解決に戻す権限がありません。";
const RESOLVE_REFUSED_MESSAGE = "GitHub がスレッドの状態を変えませんでした。";

type RawThreads = {
  repository: {
    pullRequest: {
      reviewThreads: {
        totalCount: number;
        nodes: ({
          id: string;
          path: string;
          subjectType: "LINE" | "FILE";
          line: number | null;
          diffSide: string;
          startLine: number | null;
          startDiffSide: string | null;
          isOutdated: boolean;
          isResolved: boolean;
          viewerCanResolve?: boolean;
          viewerCanUnresolve?: boolean;
          comments: {
            nodes: ({
              id: string;
              body: string;
              bodyHTML?: string;
              createdAt: string;
              state: string;
              viewerDidAuthor: boolean;
              author: { login: string; avatarUrl?: string | null } | null;
            } | null)[] | null;
          };
        } | null)[] | null;
      };
    } | null;
  } | null;
};

type RawWriteContext = {
  repository: {
    pullRequest: {
      id: string;
      headRefOid: string;
      reviews: { nodes: ({ id: string; viewerDidAuthor: boolean; comments: { totalCount: number } } | null)[] | null };
    } | null;
  } | null;
  /** Only in the context of a reply: the thread it goes to. */
  node?: { pullRequest?: { id: string } } | null;
};

type RawReply = { addPullRequestReviewThreadReply: { comment: { id: string; state: string } | null } | null };

type RawComment = {
  node: {
    state?: string;
    viewerDidAuthor?: boolean;
    pullRequest?: { number: number; repository: { name: string; owner: { login: string } } };
  } | null;
};

/** Writes to one pull request run one at a time, so two comments never start two pending reviews. */
const queues = new Map<string, Promise<unknown>>();

function serialized<Result>(ref: PrRef, work: () => Promise<Result>): Promise<Result> {
  const key = prName(ref);
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return next;
}

const MERGE_PR = `
mutation($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method }) { pullRequest { merged } }
}`;

/** With `threadId`, a thread that is not on this pull request is refused, so a reply goes nowhere else. */
export async function writeContext(ref: PrRef, headSha: string, threadId?: string) {
  const data = await graphql<RawWriteContext>(ref.host, threadId === undefined ? WRITE_CONTEXT_QUERY : REPLY_CONTEXT_QUERY, {
    owner: ref.owner,
    repo: ref.repo,
    number: ref.number,
    thread: threadId,
  });
  const pr = data.repository?.pullRequest;
  if (!pr) throw new Error(`${prName(ref)} が見つかりません。`);
  if (pr.headRefOid !== headSha) throw new Error(HEAD_MOVED_MESSAGE);
  if (threadId !== undefined && data.node?.pullRequest?.id !== pr.id) throw new Error(OTHER_THREAD_MESSAGE);
  const pending = (pr.reviews.nodes ?? []).find((review) => review?.viewerDidAuthor);
  return { id: pr.id, pendingReviewId: pending?.id ?? null, pendingComments: pending?.comments.totalCount ?? 0 };
}

/** Starts the user's pending review, pinned to the head commit the user looked at, so line numbers mean what the user saw. */
async function startReview(ref: PrRef, pullRequestId: string, headSha: string): Promise<string> {
  const started = await graphql<{ addPullRequestReview: { pullRequestReview: { id: string } } }>(ref.host, START_REVIEW, {
    id: pullRequestId,
    sha: headSha,
  });
  return started.addPullRequestReview.pullRequestReview.id;
}

/** Refuses a comment that is not the user's own, not pending, or on another pull request. */
async function assertPendingMine(ref: PrRef, commentId: string): Promise<void> {
  const { node } = await graphql<RawComment>(ref.host, COMMENT_QUERY, { id: commentId });
  const pr = node?.pullRequest;
  const samePr = pr?.number === ref.number && pr.repository.name === ref.repo && pr.repository.owner.login === ref.owner;
  if (!node || !samePr || node.state !== "PENDING" || node.viewerDidAuthor !== true) throw new Error(NOT_PENDING_MESSAGE);
}

export async function prThreads(ref: PrRef): Promise<{ threads: Thread[]; truncated: boolean }> {
  const data = await graphql<RawThreads>(ref.host, THREADS_QUERY, { owner: ref.owner, repo: ref.repo, number: ref.number });
  const result = data.repository?.pullRequest?.reviewThreads;
  if (!result) throw new Error(`${prName(ref)} が見つかりません。`);
  const threads: Thread[] = (result.nodes ?? [])
    .filter((thread): thread is NonNullable<typeof thread> => thread !== null)
    .map((thread) => ({
      id: thread.id,
      path: thread.path,
      wholeFile: thread.subjectType === "FILE",
      // GitHub gives line 1 to a thread on a file as a whole.
      line: thread.subjectType === "FILE" ? null : thread.line,
      side: thread.diffSide,
      startLine: thread.startLine,
      startSide: thread.startDiffSide,
      outdated: thread.isOutdated,
      resolved: thread.isResolved,
      canResolve: thread.viewerCanResolve === true,
      canUnresolve: thread.viewerCanUnresolve === true,
      comments: (thread.comments.nodes ?? [])
        .filter((comment): comment is NonNullable<typeof comment> => comment !== null)
        .map((comment) => ({
          id: comment.id,
          body: comment.body,
          images: imageSourcesOf(comment.body, comment.bodyHTML ?? ""),
          author: comment.author?.login ?? null,
          avatarUrl: comment.author?.avatarUrl ?? null,
          createdAt: comment.createdAt,
          pending: comment.state === "PENDING",
          mine: comment.viewerDidAuthor,
        })),
    }));
  return { threads, truncated: result.totalCount > threads.length };
}

export function setViewed(ref: PrRef, headSha: string, path: string, viewed: boolean): Promise<void> {
  return serialized(ref, async () => {
    const { id } = await writeContext(ref, headSha);
    await graphql(ref.host, viewed ? MARK_VIEWED : UNMARK_VIEWED, { id, path });
  });
}

export function addComment(
  ref: PrRef,
  headSha: string,
  comment: { path: string; line: number; side: "LEFT" | "RIGHT"; startLine?: number; startSide?: "LEFT" | "RIGHT"; body: string },
): Promise<void> {
  if ((comment.startLine === undefined) !== (comment.startSide === undefined)) {
    return Promise.reject(new Error("複数行のコメントには、始まりの行と側の両方が必要です。"));
  }
  return serialized(ref, async () => {
    const context = await writeContext(ref, headSha);
    const startedHere = context.pendingReviewId === null;
    const reviewId = context.pendingReviewId ?? (await startReview(ref, context.id, headSha));
    const added = await graphql<{ addPullRequestReviewThread: { thread: { id: string } | null } }>(ref.host, ADD_THREAD, {
      reviewId,
      path: comment.path,
      line: comment.line,
      side: comment.side,
      // A single-line comment leaves these out, so GitHub reads them as null.
      startLine: comment.startLine,
      startSide: comment.startSide,
      body: comment.body,
    });
    if (!added.addPullRequestReviewThread.thread) {
      // Leave no empty pending review behind when this comment was the reason to start it.
      if (startedHere) await graphql(ref.host, DELETE_REVIEW, { id: reviewId }).catch(() => undefined);
      throw new Error(LINE_OUTSIDE_DIFF_MESSAGE);
    }
  });
}

/**
 * Replies to a review thread. `review` adds the reply to the user's pending review, started if there
 * is none, and only the user sees it until the review is submitted. `now` publishes it on its own,
 * and only when there is no pending review: GitHub keeps one pending review per user, and the reply
 * must not end up in it, or out of it, unseen. Says whether the reply is pending.
 */
export function replyToThread(ref: PrRef, headSha: string, threadId: string, body: string, mode: "review" | "now"): Promise<{ pending: boolean }> {
  return serialized(ref, async () => {
    const context = await writeContext(ref, headSha, threadId);
    if (mode === "now") {
      if (context.pendingReviewId) throw new Error(PENDING_REVIEW_EXISTS_MESSAGE);
      const data = await graphql<RawReply>(ref.host, REPLY_NOW, { threadId, body });
      const comment = data.addPullRequestReviewThreadReply?.comment;
      if (!comment) throw new Error(REPLY_REFUSED_MESSAGE);
      // The review GitHub made for the reply shows in the list's review state.
      forgetList();
      return { pending: comment.state === "PENDING" };
    }
    const startedHere = context.pendingReviewId === null;
    const reviewId = context.pendingReviewId ?? (await startReview(ref, context.id, headSha));
    try {
      const data = await graphql<RawReply>(ref.host, REPLY_IN_REVIEW, { threadId, reviewId, body });
      const comment = data.addPullRequestReviewThreadReply?.comment;
      if (!comment) throw new Error(REPLY_REFUSED_MESSAGE);
      return { pending: comment.state === "PENDING" };
    } catch (error) {
      // Leave no empty pending review behind when this reply was the reason to start it.
      if (startedHere) await graphql(ref.host, DELETE_REVIEW, { id: reviewId }).catch(() => undefined);
      throw error;
    }
  });
}

type RawThreadState = {
  repository: { pullRequest: { id: string } | null } | null;
  node?: { isResolved?: boolean; viewerCanResolve?: boolean; viewerCanUnresolve?: boolean; pullRequest?: { id: string } | null } | null;
};

type RawResolved = {
  resolveReviewThread?: { thread: { isResolved: boolean } | null } | null;
  unresolveReviewThread?: { thread: { isResolved: boolean } | null } | null;
};

/**
 * Marks a review thread resolved, or unresolved again, as GitHub's "Resolve conversation" and
 * "Unresolve conversation" do. Only a thread of the pull request the user is looking at, and only as
 * far as GitHub lets the user; a thread already so is left as it is. Everyone sees the change at
 * once. It is about the conversation, not the lines of a commit, so it is not tied to the head
 * commit the user saw. Says the thread's state after.
 */
export function setThreadResolved(ref: PrRef, threadId: string, resolved: boolean): Promise<{ resolved: boolean }> {
  return serialized(ref, async () => {
    const data = await graphql<RawThreadState>(ref.host, THREAD_STATE_QUERY, { owner: ref.owner, repo: ref.repo, number: ref.number, thread: threadId });
    const pr = data.repository?.pullRequest;
    if (!pr) throw new Error(`${prName(ref)} が見つかりません。`);
    const thread = data.node;
    if (!thread || thread.pullRequest?.id !== pr.id) throw new Error(OTHER_THREAD_MESSAGE);
    if (thread.isResolved === resolved) return { resolved };
    if (resolved ? thread.viewerCanResolve !== true : thread.viewerCanUnresolve !== true) {
      throw new Error(resolved ? CANNOT_RESOLVE_MESSAGE : CANNOT_UNRESOLVE_MESSAGE);
    }
    const result = await graphql<RawResolved>(ref.host, resolved ? RESOLVE_THREAD : UNRESOLVE_THREAD, { thread: threadId });
    const after = (resolved ? result.resolveReviewThread : result.unresolveReviewThread)?.thread?.isResolved;
    if (after !== resolved) throw new Error(RESOLVE_REFUSED_MESSAGE);
    return { resolved: after };
  });
}

/**
 * Comments on the pull request's conversation, as a reply to a comment there quotes it. Everyone
 * sees it at once. It has nothing to do with the pending review or the lines of a commit, so it is
 * not tied to the head commit the user saw.
 */
export function postComment(ref: PrRef, body: string): Promise<{ url: string | null }> {
  return serialized(ref, async () => {
    const data = await graphql<{ repository: { pullRequest: { id: string } | null } | null }>(ref.host, PR_ID_QUERY, {
      owner: ref.owner,
      repo: ref.repo,
      number: ref.number,
    });
    const id = data.repository?.pullRequest?.id;
    if (!id) throw new Error(`${prName(ref)} が見つかりません。`);
    const posted = await graphql<{ addComment: { commentEdge: { node: { url: string } | null } | null } | null }>(ref.host, ADD_PR_COMMENT, { id, body });
    return { url: posted.addComment?.commentEdge?.node?.url ?? null };
  });
}

export function editComment(ref: PrRef, commentId: string, body: string): Promise<void> {
  return serialized(ref, async () => {
    await assertPendingMine(ref, commentId);
    await graphql(ref.host, EDIT_COMMENT, { id: commentId, body });
  });
}

export function deleteComment(ref: PrRef, commentId: string): Promise<void> {
  return serialized(ref, async () => {
    await assertPendingMine(ref, commentId);
    await graphql(ref.host, DELETE_COMMENT, { id: commentId });
  });
}

/**
 * Publishes the review. `expectedComments` is the number of pending comments the user saw in the
 * dialog; a pending review with a different number (comments added on github.com, or a list that
 * had not loaded) is not sent, so nothing the user has not seen gets published.
 */
export function submitReview(
  ref: PrRef,
  headSha: string,
  event: ReviewEvent,
  body: string,
  expectedComments: number,
): Promise<{ url: string | null }> {
  return serialized(ref, async () => {
    const context = await writeContext(ref, headSha);
    if (context.pendingComments !== expectedComments) throw new Error(COUNT_MISMATCH_MESSAGE);
    const text = body.trim() === "" ? undefined : body;
    let url: string | null;
    if (context.pendingReviewId) {
      const data = await graphql<{ submitPullRequestReview: { pullRequestReview: { url: string } | null } }>(ref.host, SUBMIT_PENDING, {
        reviewId: context.pendingReviewId,
        event,
        body: text,
      });
      url = data.submitPullRequestReview.pullRequestReview?.url ?? null;
    } else {
      const data = await graphql<{ addPullRequestReview: { pullRequestReview: { url: string } | null } }>(ref.host, SUBMIT_NEW, {
        id: context.id,
        sha: headSha,
        event,
        body: text,
      });
      url = data.addPullRequestReview.pullRequestReview?.url ?? null;
    }
    // The review decision and the lists may change after a review.
    forgetList();
    return { url };
  });
}

/**
 * Merges the pull request, at the head commit the user looked at and nothing newer: GitHub refuses
 * the merge when the head moved. The commit message is the repository's default for the method.
 */
export function mergePr(ref: PrRef, headSha: string, method: MergeMethod): Promise<void> {
  return serialized(ref, async () => {
    const { id } = await writeContext(ref, headSha);
    const result = await graphql<{ mergePullRequest: { pullRequest: { merged: boolean } | null } | null }>(ref.host, MERGE_PR, {
      id,
      head: headSha,
      method,
    });
    forgetList();
    if (result.mergePullRequest?.pullRequest?.merged !== true) {
      throw new Error("GitHub がマージを完了しませんでした。GitHub で PR の状態を確かめてください。");
    }
  });
}
