import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { prReviewDoor } from "../client/pr-review.ts";
import { pullRequestOf } from "../shared/links.ts";

afterEach(() => {
  delete globalThis.__paseoPluginDoors;
});

test("a pull request's page on GitHub, or one of its tabs, names the pull request", () => {
  const host = "github.com";
  assert.deepEqual(pullRequestOf("https://github.com/ryosebach/dotfiles/pull/31"), { host, owner: "ryosebach", repo: "dotfiles", number: 31 });
  assert.deepEqual(pullRequestOf(" https://GitHub.com/a-b/c.d_e/pull/7/files?diff=split#top "), { host, owner: "a-b", repo: "c.d_e", number: 7 });
  assert.deepEqual(pullRequestOf("https://github.com/a/b/pull/12#issuecomment-1"), { host, owner: "a", repo: "b", number: 12 });
});

test("a pull request on an enterprise's own host is told by that host", () => {
  const host = "acme.ghe.com";
  assert.deepEqual(pullRequestOf("https://acme.ghe.com/Org/app/pull/31"), { host, owner: "Org", repo: "app", number: 31 });
  assert.deepEqual(pullRequestOf("https://Acme.GHE.com/Org/app/pull/31/files#r1"), { host, owner: "Org", repo: "app", number: 31 });
});

test("other addresses name no pull request", () => {
  for (const url of [
    "https://github.com/a/b/issues/12",
    "https://github.com/a/b",
    "https://github.com/a/b/pull/0",
    "https://github.com/a/b/pull/12x",
    "http://github.com/a/b/pull/12",
    "https://github.com.example.com/a/b/pull/12",
    "https://ghe.com/a/b/pull/12",
    "https://acme.ghe.com.example.com/a/b/pull/12",
    "https://docs.acme.ghe.com/a/b/pull/12",
    "https://acme.ghe.com/a/b/issues/12",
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
  prReviewDoor()?.openPullRequest({ host: "acme.ghe.com", owner: "a", repo: "b", number: 1 });
  assert.deepEqual(opened, [{ host: "acme.ghe.com", owner: "a", repo: "b", number: 1 }]);
});
