// Links to pull requests and issues in a chat, `#123` included: which links count, and what their
// card is told.
import assert from "node:assert/strict";
import { test } from "node:test";
import { linkPreview } from "../server/github.ts";
import { numberLinkOf } from "../shared/github-links.ts";
import { ghCalls, servePullRequest } from "./helpers/github.mjs";

test("a link to a pull request or an issue, or a page under it, is taken by its number; other links are not", () => {
  const ref = { host: "github.com", owner: "example", repo: "app.web", number: 42 };
  for (const href of [
    "https://github.com/example/app.web/pull/42",
    "https://github.com/example/app.web/pull/42/files",
    "https://github.com/example/app.web/pull/42#discussion_r123",
    "https://github.com/example/app.web/pull/42?w=1",
    // Paseo's link of a `#42` in a reply.
    "https://github.com/example/app.web/issues/42",
    "https://github.com/example/app.web/issues/42#issuecomment-1",
  ]) {
    assert.deepEqual(numberLinkOf(href), ref, href);
    const there = href.replace("github.com", "acme.ghe.com");
    assert.deepEqual(numberLinkOf(there), { ...ref, host: "acme.ghe.com" }, there);
  }
  for (const href of [
    "https://github.com/example/app.web/issues",
    "https://github.com/example/app.web/issues/new",
    "https://github.com/example/app.web/pull/0",
    "https://github.com/example/app.web/pull/abc",
    "https://github.com/example/app.web/pulls",
    "https://github.com/example/app.web/commit/abc123",
    "http://github.com/example/app.web/pull/42",
    "https://github.example.com/example/app.web/pull/42",
    "https://ghe.com/example/app.web/pull/42",
    "https://acme.ghe.com.example.com/example/app.web/pull/42",
    "https://docs.acme.ghe.com/example/app.web/pull/42",
    "https://github.com/example/app.web/pull/42 trailing",
  ]) {
    assert.equal(numberLinkOf(href), null, href);
  }
});

test("a pull request's card reads its state, size, checks and review from GitHub", async () => {
  servePullRequest({
    owner: "example",
    repo: "preview",
    number: 7,
    title: "Show cards for links",
    body: "",
    author: "dev",
    url: "https://github.com/example/preview/pull/7",
    baseRef: "main",
    headRef: "cards",
    headSha: "a".repeat(40),
    state: "MERGED",
    files: [
      { filename: "a.ts", status: "modified", additions: 3, deletions: 1, patch: "" },
      { filename: "b.ts", status: "added", additions: 10, deletions: 0, patch: "" },
    ],
  });
  assert.deepEqual(await linkPreview({ host: "github.com", owner: "example", repo: "preview", number: 7 }), {
    kind: "pr",
    title: "Show cards for links",
    url: "https://github.com/example/preview/pull/7",
    state: "MERGED",
    isDraft: false,
    author: "dev",
    updatedAt: "2026-12-01T00:00:00Z",
    additions: 13,
    deletions: 1,
    changedFiles: 2,
    reviewDecision: "REVIEW_REQUIRED",
    checks: "SUCCESS",
  });
  assert.ok(ghCalls().some((call) => call.kind === "preview" && call.pr === "example/preview#7"));
});

test("an issue's card reads its state, why it was closed, comments and labels", async () => {
  servePullRequest({
    kind: "issue",
    owner: "example",
    repo: "preview",
    number: 9,
    title: "Links need cards",
    author: "dev",
    url: "https://github.com/example/preview/issues/9",
    state: "CLOSED",
    stateReason: "NOT_PLANNED",
    comments: 4,
    labels: ["idea", "chat"],
    files: [],
  });
  assert.deepEqual(await linkPreview({ host: "github.com", owner: "example", repo: "preview", number: 9 }), {
    kind: "issue",
    title: "Links need cards",
    url: "https://github.com/example/preview/issues/9",
    state: "CLOSED",
    stateReason: "NOT_PLANNED",
    author: "dev",
    updatedAt: "2026-12-01T00:00:00Z",
    comments: 4,
    labels: ["idea", "chat"],
  });
});

test("a number GitHub does not have fails, and the card says so", async () => {
  await assert.rejects(linkPreview({ host: "github.com", owner: "example", repo: "preview", number: 8 }));
});
