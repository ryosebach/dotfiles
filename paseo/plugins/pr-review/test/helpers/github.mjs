/**
 * The pull requests the fake `gh` serves, the hosts it is logged in to, and the calls it got. The
 * fake reads the files on every call, so a test can change a pull request between calls, as a push
 * would.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const STATE = process.env.PR_REVIEW_TEST_GITHUB;
const HOSTS = `${STATE}.hosts`;

/** An enterprise with a host of its own, for the tests that have a second host. */
export const ENTERPRISE = "acme.ghe.com";

const read = (file, fallback) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback);

/** Every pull request served, by `host/owner/repo#number`. */
export const servedPulls = () => read(STATE, {});
export const keyOf = ({ host = "github.com", owner, repo, number }) => `${host}/${owner}/${repo}#${number}`.toLowerCase();
/** A pull request in the log of calls: its host goes with it unless that is github.com. */
export const nameOf = ({ host = "github.com", owner, repo, number }) => `${host === "github.com" ? "" : `${host}/`}${owner}/${repo}#${number}`;

/**
 * The hosts `gh` is logged in to: null for one that answers, or what a call to it fails with. Until
 * a test says otherwise, github.com alone. With null in place of them all, `gh` cannot say which
 * they are, as one too old to, and each host answers.
 */
export const servedHosts = () => read(HOSTS, { "github.com": null });
export const serveHosts = (hosts) => writeFileSync(HOSTS, JSON.stringify(hosts));

/**
 * Serves a pull request, or replaces the one with the same number. Its shape: owner, repo, number,
 * title, body, author, url, baseRef, headRef, headSha, and files as GitHub's REST API lists them
 * (filename, status, additions, deletions, patch, previous_filename). One that is not on github.com
 * has its `host`. A pull request in a stack also has `stack: { number, position }`, and `state` when
 * it is not OPEN (MERGED or CLOSED); the stack query is answered from the pull requests served with
 * the same stack number. An issue is served the same way, with `kind: "issue"` and its
 * `stateReason`, `comments` and `labels`. What an agent reads of an issue or a pull request
 * (`private`, links, conversation) is in fake-gh.mjs, at `reference`.
 *
 * Replies and comments are answered only for a pull request served with `writable: true`. Its review threads
 * are the ids in `threads`, the user's pending review is `pendingReview: { id, comments }`, and
 * `replyFails: true` makes GitHub refuse each reply.
 */
export function servePullRequest(pr) {
  writeFileSync(STATE, JSON.stringify({ ...servedPulls(), [keyOf(pr)]: pr }));
}

/** Stops serving a pull request, so the fake fails every call about it, as for one GitHub cannot find. */
export function unservePullRequest(ref) {
  const { [keyOf(ref)]: _gone, ...pulls } = servedPulls();
  writeFileSync(STATE, JSON.stringify(pulls));
}

/** The pull request served as `ref` (host, owner, repo, number), or null. */
export const servedPullRequest = (ref) => servedPulls()[keyOf(ref)] ?? null;

/** Serves every layer of a stack (git.mjs), with what `changes` has for a layer's number laid over it. */
export function serveStack(stack, changes = {}) {
  for (const number of stack.numbers) servePullRequest(stack.pullRequest(number, changes[number]));
}

/**
 * Every call so far: `{ kind, pr }`, kind being detail, head, state, overview, stack, files, preview,
 * reference, reference-head, linked-issues, write (the context of a write), pr-id or unexpected. A write also has its
 * `variables`: start-review, reply, delete-review and comment. Calls about no one pull request have
 * their `host` instead: list, requests, reviewed, with its `repo`, and refused, for one to a host
 * that does not answer. Reading the hosts is `{ kind: "hosts" }`.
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
