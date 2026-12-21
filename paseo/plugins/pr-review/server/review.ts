import { HEAD_MOVED_MESSAGE, type MergeMethod, type PrRef, type ReviewEvent, type Thread } from "../shared/contracts";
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
          id path line diffSide startLine startDiffSide isOutdated isResolved
          comments(first: 50) { nodes { id body bodyHTML createdAt state viewerDidAuthor author { login } } }
        }
      }
    }
  }
}`;

/** What every write needs: the node id, the head commit, and the user's pending review if any. */
const WRITE_CONTEXT_QUERY = `
query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      id headRefOid
      reviews(states: PENDING, first: 5) { nodes { id viewerDidAuthor comments { totalCount } } }
    }
  }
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

type RawThreads = {
  repository: {
    pullRequest: {
      reviewThreads: {
        totalCount: number;
        nodes: ({
          id: string;
          path: string;
          line: number | null;
          diffSide: string;
          startLine: number | null;
          startDiffSide: string | null;
          isOutdated: boolean;
          isResolved: boolean;
          comments: {
            nodes: ({
              id: string;
              body: string;
              bodyHTML?: string;
              createdAt: string;
              state: string;
              viewerDidAuthor: boolean;
              author: { login: string } | null;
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
};

type RawComment = {
  node: {
    state?: string;
    viewerDidAuthor?: boolean;
    pullRequest?: { number: number; repository: { name: string; owner: { login: string } } };
  } | null;
};

function key(ref: PrRef): string {
  return `${ref.owner}/${ref.repo}#${ref.number}`;
}

/** Writes to one pull request run one at a time, so two comments never start two pending reviews. */
const queues = new Map<string, Promise<unknown>>();

function serialized<Result>(ref: PrRef, work: () => Promise<Result>): Promise<Result> {
  const previous = queues.get(key(ref)) ?? Promise.resolve();
  const next = previous.then(work, work);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key(ref), settled);
  void settled.then(() => {
    if (queues.get(key(ref)) === settled) queues.delete(key(ref));
  });
  return next;
}

const MERGE_PR = `
mutation($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method }) { pullRequest { merged } }
}`;

export async function writeContext(ref: PrRef, headSha: string) {
  const data = await graphql<RawWriteContext>(WRITE_CONTEXT_QUERY, { owner: ref.owner, repo: ref.repo, number: ref.number });
  const pr = data.repository?.pullRequest;
  if (!pr) throw new Error(`${key(ref)} が見つかりません。`);
  if (pr.headRefOid !== headSha) throw new Error(HEAD_MOVED_MESSAGE);
  const pending = (pr.reviews.nodes ?? []).find((review) => review?.viewerDidAuthor);
  return { id: pr.id, pendingReviewId: pending?.id ?? null, pendingComments: pending?.comments.totalCount ?? 0 };
}

/** Refuses a comment that is not the user's own, not pending, or on another pull request. */
async function assertPendingMine(ref: PrRef, commentId: string): Promise<void> {
  const { node } = await graphql<RawComment>(COMMENT_QUERY, { id: commentId });
  const pr = node?.pullRequest;
  const samePr = pr?.number === ref.number && pr.repository.name === ref.repo && pr.repository.owner.login === ref.owner;
  if (!node || !samePr || node.state !== "PENDING" || node.viewerDidAuthor !== true) throw new Error(NOT_PENDING_MESSAGE);
}

export async function prThreads(ref: PrRef): Promise<{ threads: Thread[]; truncated: boolean }> {
  const data = await graphql<RawThreads>(THREADS_QUERY, { owner: ref.owner, repo: ref.repo, number: ref.number });
  const result = data.repository?.pullRequest?.reviewThreads;
  if (!result) throw new Error(`${key(ref)} が見つかりません。`);
  const threads: Thread[] = (result.nodes ?? [])
    .filter((thread): thread is NonNullable<typeof thread> => thread !== null)
    .map((thread) => ({
      id: thread.id,
      path: thread.path,
      line: thread.line,
      side: thread.diffSide,
      startLine: thread.startLine,
      startSide: thread.startDiffSide,
      outdated: thread.isOutdated,
      resolved: thread.isResolved,
      comments: (thread.comments.nodes ?? [])
        .filter((comment): comment is NonNullable<typeof comment> => comment !== null)
        .map((comment) => ({
          id: comment.id,
          body: comment.body,
          images: imageSourcesOf(comment.body, comment.bodyHTML ?? ""),
          author: comment.author?.login ?? null,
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
    await graphql(viewed ? MARK_VIEWED : UNMARK_VIEWED, { id, path });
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
    let reviewId = context.pendingReviewId;
    const startedHere = reviewId === null;
    if (!reviewId) {
      // Pinned to the head commit the user looked at, so the line numbers mean what the user saw.
      const started = await graphql<{ addPullRequestReview: { pullRequestReview: { id: string } } }>(START_REVIEW, {
        id: context.id,
        sha: headSha,
      });
      reviewId = started.addPullRequestReview.pullRequestReview.id;
    }
    const added = await graphql<{ addPullRequestReviewThread: { thread: { id: string } | null } }>(ADD_THREAD, {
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
      if (startedHere) await graphql(DELETE_REVIEW, { id: reviewId }).catch(() => undefined);
      throw new Error(LINE_OUTSIDE_DIFF_MESSAGE);
    }
  });
}

export function editComment(ref: PrRef, commentId: string, body: string): Promise<void> {
  return serialized(ref, async () => {
    await assertPendingMine(ref, commentId);
    await graphql(EDIT_COMMENT, { id: commentId, body });
  });
}

export function deleteComment(ref: PrRef, commentId: string): Promise<void> {
  return serialized(ref, async () => {
    await assertPendingMine(ref, commentId);
    await graphql(DELETE_COMMENT, { id: commentId });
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
      const data = await graphql<{ submitPullRequestReview: { pullRequestReview: { url: string } | null } }>(SUBMIT_PENDING, {
        reviewId: context.pendingReviewId,
        event,
        body: text,
      });
      url = data.submitPullRequestReview.pullRequestReview?.url ?? null;
    } else {
      const data = await graphql<{ addPullRequestReview: { pullRequestReview: { url: string } | null } }>(SUBMIT_NEW, {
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
    const result = await graphql<{ mergePullRequest: { pullRequest: { merged: boolean } | null } | null }>(MERGE_PR, {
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
