// Replies to review threads (server/review.ts), against the fake gh: into the user's pending review,
// started when there is none, or at once on their own, and only to a thread of the pull request the
// user is looking at, at the head commit the user saw. Also comments on the conversation, from the
// overview's comment box.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OTHER_THREAD_MESSAGE, PENDING_REVIEW_EXISTS_MESSAGE, postComment, replyToThread } from "../server/review.ts";
import { HEAD_MOVED_MESSAGE } from "../shared/contracts.ts";
import { ENTERPRISE, ghCalls, nameOf, serveHosts, servePullRequest, unexpectedGhCalls } from "./helpers/github.mjs";

const HEAD = "1".repeat(40);
let nextNumber = 300;

/** A writable pull request at HEAD with one review thread, and what `extra` lays over it. */
function serve({ host = "github.com", number = nextNumber++, ...extra } = {}) {
  const ref = { host, owner: "example", repo: "app", number };
  const thread = `PRRT_${ref.number}`;
  servePullRequest({
    ...ref,
    title: "Tune the numbers",
    body: "",
    author: "dev",
    url: `https://${host}/example/app/pull/${number}`,
    baseRef: "main",
    headRef: "numbers",
    headSha: HEAD,
    files: [],
    writable: true,
    threads: [thread],
    ...extra,
  });
  return { ref, thread };
}

/** The writes the fake answered about `ref`, as [kind, variables]. */
function writesOf(ref) {
  return ghCalls()
    .filter((call) => call.pr === nameOf(ref) && call.variables)
    .map((call) => [call.kind, call.variables]);
}

test("a reply goes into the pending review the user already has", async () => {
  const { ref, thread } = serve({ pendingReview: { id: "PRR_mine", comments: 2 } });
  assert.deepEqual(await replyToThread(ref, HEAD, thread, "同意です", "review"), { pending: true });
  assert.deepEqual(writesOf(ref), [["reply", { threadId: thread, reviewId: "PRR_mine", body: "同意です" }]]);
});

test("without a pending review, a reply starts one at the head commit the user saw", async () => {
  const { ref, thread } = serve();
  assert.deepEqual(await replyToThread(ref, HEAD, thread, "直しました", "review"), { pending: true });
  assert.deepEqual(writesOf(ref), [
    ["start-review", { id: `PR_example_app_${ref.number}`, sha: HEAD }],
    ["reply", { threadId: thread, reviewId: `PRR_started_${ref.number}`, body: "直しました" }],
  ]);
});

test("a refused reply takes back the review it started, and leaves the user's own review alone", async () => {
  const started = serve({ replyFails: true });
  await assert.rejects(replyToThread(started.ref, HEAD, started.thread, "直しました", "review"));
  assert.deepEqual(
    writesOf(started.ref).map(([kind, variables]) => [kind, variables.id ?? variables.reviewId]),
    [
      ["start-review", `PR_example_app_${started.ref.number}`],
      ["reply", `PRR_started_${started.ref.number}`],
      ["delete-review", `PRR_started_${started.ref.number}`],
    ],
  );

  const kept = serve({ replyFails: true, pendingReview: { id: "PRR_kept", comments: 1 } });
  await assert.rejects(replyToThread(kept.ref, HEAD, kept.thread, "直しました", "review"));
  assert.deepEqual(
    writesOf(kept.ref).map(([kind]) => kind),
    ["reply"],
  );
});

test("sent at once, a reply goes out on its own, in no review", async () => {
  const { ref, thread } = serve();
  assert.deepEqual(await replyToThread(ref, HEAD, thread, "LGTM", "now"), { pending: false });
  assert.deepEqual(writesOf(ref), [["reply", { threadId: thread, body: "LGTM" }]]);
});

test("a reply is not sent at once while the user has a pending review, even one without comments", async () => {
  for (const comments of [3, 0]) {
    const { ref, thread } = serve({ pendingReview: { id: `PRR_${comments}`, comments } });
    await assert.rejects(replyToThread(ref, HEAD, thread, "LGTM", "now"), { message: PENDING_REVIEW_EXISTS_MESSAGE });
    assert.deepEqual(writesOf(ref), []);
  }
});

test("a thread of another pull request gets no reply, either way", async () => {
  const shown = serve();
  const other = serve();
  for (const mode of ["review", "now"]) {
    await assert.rejects(replyToThread(shown.ref, HEAD, other.thread, "LGTM", mode), { message: OTHER_THREAD_MESSAGE });
  }
  assert.deepEqual([...writesOf(shown.ref), ...writesOf(other.ref)], []);
});

test("after new commits, a reply waits for the user to see them", async () => {
  const { ref, thread } = serve();
  for (const mode of ["review", "now"]) {
    await assert.rejects(replyToThread(ref, "2".repeat(40), thread, "LGTM", mode), { message: HEAD_MOVED_MESSAGE });
  }
  assert.deepEqual(writesOf(ref), []);
});

test("a pull request not served as writable fails every write, as before", async () => {
  const before = unexpectedGhCalls().length;
  const { ref, thread } = serve({ writable: false });
  await assert.rejects(replyToThread(ref, HEAD, thread, "LGTM", "now"));
  assert.deepEqual(writesOf(ref), []);
  assert.equal(unexpectedGhCalls().length, before + 1);
});

test("a comment on the conversation goes to the pull request at once, and leaves the pending review alone", async () => {
  const { ref } = serve({ pendingReview: { id: "PRR_mine", comments: 1 } });
  assert.deepEqual(await postComment(ref, "> 元の文\n\n対応します"), { url: `https://github.com/example/app/pull/${ref.number}#issuecomment-1` });
  assert.deepEqual(writesOf(ref), [["comment", { id: `PR_example_app_${ref.number}`, body: "> 元の文\n\n対応します" }]]);
});

test("a comment on a pull request not served as writable fails, as before", async () => {
  const before = unexpectedGhCalls().length;
  const { ref } = serve({ writable: false });
  await assert.rejects(postComment(ref, "対応します"));
  assert.deepEqual(writesOf(ref), []);
  assert.equal(unexpectedGhCalls().length, before + 1);
});

test("on an enterprise's host, replies and comments go there, and none to github.com's pull request of the same number", async (t) => {
  serveHosts({ "github.com": null, [ENTERPRISE]: null });
  t.after(() => serveHosts({ "github.com": null }));
  const { ref: other } = serve();
  const { ref, thread } = serve({ host: ENTERPRISE, number: other.number });
  assert.deepEqual(await replyToThread(ref, HEAD, thread, "直しました", "now"), { pending: false });
  assert.deepEqual(await postComment(ref, "対応します"), { url: `https://${ENTERPRISE}/example/app/pull/${ref.number}#issuecomment-1` });
  assert.deepEqual(writesOf(ref).map(([kind]) => kind), ["reply", "comment"]);
  assert.deepEqual(writesOf(other), []);
});
