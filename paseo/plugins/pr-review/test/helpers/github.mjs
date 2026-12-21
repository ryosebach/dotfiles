/**
 * The pull requests the fake `gh` serves, and the calls it got. The fake reads the file on every
 * call, so a test can change a pull request between calls, as a push would.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const STATE = process.env.PR_REVIEW_TEST_GITHUB;

/**
 * Serves a pull request, or replaces the one with the same number. Its shape: owner, repo, number,
 * title, body, author, url, baseRef, headRef, headSha, and files as GitHub's REST API lists them
 * (filename, status, additions, deletions, patch, previous_filename). A pull request in a stack also
 * has `stack: { number, position }`, and `state` when it is not OPEN (MERGED or CLOSED); the stack
 * query is answered from the pull requests served with the same stack number. An issue is served
 * the same way, with `kind: "issue"` and its `stateReason`, `comments` and `labels`.
 *
 * Replies and comments are answered only for a pull request served with `writable: true`. Its review threads
 * are the ids in `threads`, the user's pending review is `pendingReview: { id, comments }`, and
 * `replyFails: true` makes GitHub refuse each reply.
 */
export function servePullRequest(pr) {
  const pulls = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
  pulls[`${pr.owner}/${pr.repo}#${pr.number}`.toLowerCase()] = pr;
  writeFileSync(STATE, JSON.stringify(pulls));
}

/** Stops serving a pull request, so the fake fails every call about it, as for one GitHub cannot find. */
export function unservePullRequest(ref) {
  const pulls = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
  delete pulls[`${ref.owner}/${ref.repo}#${ref.number}`.toLowerCase()];
  writeFileSync(STATE, JSON.stringify(pulls));
}

/** The pull request served as `ref` (owner, repo, number), or null. */
export function servedPullRequest(ref) {
  const pulls = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
  return pulls[`${ref.owner}/${ref.repo}#${ref.number}`.toLowerCase()] ?? null;
}

/** Serves every layer of a stack (git.mjs), with what `changes` has for a layer's number laid over it. */
export function serveStack(stack, changes = {}) {
  for (const number of stack.numbers) servePullRequest(stack.pullRequest(number, changes[number]));
}

/**
 * Every call so far: `{ kind, pr }`, kind being detail, head, state, overview, stack, files, write
 * (the context of a write), pr-id or unexpected. A write also has its `variables`: start-review,
 * reply, delete-review and comment.
 */
export function ghCalls() {
  const file = `${STATE}.calls`;
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

/** Calls the fake had no answer for, which failed. */
export const unexpectedGhCalls = () => ghCalls().filter((call) => call.kind === "unexpected");
