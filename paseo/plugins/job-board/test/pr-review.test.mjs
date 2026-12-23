import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { prReviewDoor, pullRequestOf } from "../client/pr-review.ts";

afterEach(() => {
  delete globalThis.__paseoPluginDoors;
});

test("a pull request's page on GitHub, or one of its tabs, names the pull request", () => {
  assert.deepEqual(pullRequestOf("https://github.com/ryosebach/dotfiles/pull/31"), { owner: "ryosebach", repo: "dotfiles", number: 31 });
  assert.deepEqual(pullRequestOf(" https://GitHub.com/a-b/c.d_e/pull/7/files?diff=split#top "), { owner: "a-b", repo: "c.d_e", number: 7 });
  assert.deepEqual(pullRequestOf("https://github.com/a/b/pull/12#issuecomment-1"), { owner: "a", repo: "b", number: 12 });
});

test("other addresses name no pull request", () => {
  for (const url of [
    "https://github.com/a/b/issues/12",
    "https://github.com/a/b",
    "https://github.com/a/b/pull/0",
    "https://github.com/a/b/pull/12x",
    "http://github.com/a/b/pull/12",
    "https://github.com.example.com/a/b/pull/12",
    "https://gitlab.com/a/b/pull/12",
    "https://github.com/a/b/pulls",
    "https://github.com/a/../pull/1",
    "https://github.com/a/./pull/1",
  ]) {
    assert.equal(pullRequestOf(url), null, url);
  }
});

test("the PR Review plugin's door is used only when it opens pull requests", () => {
  assert.equal(prReviewDoor(), null);
  globalThis.__paseoPluginDoors = { "pr-review": { openPullRequest: "not a function" } };
  assert.equal(prReviewDoor(), null);
  const opened = [];
  globalThis.__paseoPluginDoors = { "pr-review": { openPullRequest: (ref) => opened.push(ref) } };
  prReviewDoor()?.openPullRequest({ owner: "a", repo: "b", number: 1 });
  assert.deepEqual(opened, [{ owner: "a", repo: "b", number: 1 }]);
});
