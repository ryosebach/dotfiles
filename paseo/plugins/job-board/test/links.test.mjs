// The repository `#123` on a board belongs to, from a checkout's git remote, and where a reference to
// an issue or a pull request leads: on github.com, or on the host of an enterprise that has its own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { githubRepoOf, issueUrl, repoBeside } from "../shared/links.ts";

test("a remote on GitHub names its repository, behind its host when that is an enterprise's", () => {
  for (const [url, repo] of [
    ["https://github.com/me/dotfiles.git", "me/dotfiles"],
    ["https://github.com/me/dotfiles", "me/dotfiles"],
    ["https://token@github.com/me/dotfiles.git", "me/dotfiles"],
    ["git@github.com:me/dot.files.git", "me/dot.files"],
    ["ssh://git@github.com:22/me/dotfiles.git", "me/dotfiles"],
    ["https://acme.ghe.com/Org/app.git", "acme.ghe.com/Org/app"],
    // An enterprise's host has the enterprise's name for its ssh user.
    ["acme@acme.ghe.com:Org/app.git", "acme.ghe.com/Org/app"],
    ["ssh://acme@acme.ghe.com/Org/app.git", "acme.ghe.com/Org/app"],
  ]) {
    assert.equal(githubRepoOf(url), repo, url);
  }
});

test("a remote anywhere else names none", () => {
  for (const url of [
    "https://gitlab.com/me/dotfiles.git",
    "git@gitlab.com:me/dotfiles.git",
    "https://github.example.com/me/dotfiles.git",
    "https://github.com.example.com/me/dotfiles.git",
    "https://ghe.com/me/dotfiles.git",
    "https://acme.ghe.com.example.com/me/dotfiles.git",
    "https://docs.acme.ghe.com/me/dotfiles.git",
    "https://github.com/me",
    "https://github.com/a/b/c.git",
    "/Users/me/dotfiles",
    "",
  ]) {
    assert.equal(githubRepoOf(url), null, url);
  }
});

test("a reference leads to the host of its repository", () => {
  assert.equal(issueUrl("me/dotfiles", "31"), "https://github.com/me/dotfiles/issues/31");
  assert.equal(issueUrl("acme.ghe.com/Org/app", "31"), "https://acme.ghe.com/Org/app/issues/31");
});

test("owner/repo stands beside the workspace's repository when they share the owner, and on github.com otherwise", () => {
  assert.equal(repoBeside("acme.ghe.com/Org/app", "Org", "server"), "acme.ghe.com/Org/server");
  assert.equal(repoBeside("acme.ghe.com/Org/app", "org", "server"), "acme.ghe.com/org/server", "GitHub tells no owners apart by case");
  assert.equal(repoBeside("acme.ghe.com/Org/app", "me", "dotfiles"), "me/dotfiles");
  assert.equal(repoBeside("Org/app", "Org", "server"), "Org/server");
  assert.equal(repoBeside(null, "Org", "server"), "Org/server");
});
