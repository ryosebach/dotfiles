/**
 * The pull requests the fake `gh` serves, and the calls it got. The fake reads the file on every
 * call, so a test can change a pull request between calls, as a push would.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const STATE = process.env.PR_REVIEW_TEST_GITHUB;

/**
 * Serves a pull request, or replaces the one with the same number. Its shape: owner, repo, number,
 * title, body, author, url, baseRef, headRef, headSha, and files as GitHub's REST API lists them
 * (filename, status, additions, deletions, patch, previous_filename).
 */
export function servePullRequest(pr) {
  const pulls = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
  pulls[`${pr.owner}/${pr.repo}#${pr.number}`.toLowerCase()] = pr;
  writeFileSync(STATE, JSON.stringify(pulls));
}

/** Every call so far: `{ kind, pr }`, kind being detail, head, overview, files or unexpected. */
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
