// Pull requests on two GitHub hosts: github.com, and an enterprise's own. Which hosts count, how a
// pull request is named by its host, that each is asked of its own host, and the list made of both:
// with a host that does not answer, and with a repository that has moved from one to the other.
// GitHub is the fake gh, and the enterprise is made up.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { clonedRepos, findClone, forgetClones, githubRepoOf, movedClone } from "../server/clones.ts";
import { filePatch, linkPreview, listPrs, prDetail, prHead, prState, reviewRequests } from "../server/github.ts";
import { prOverview } from "../server/overview.ts";
import { prStack } from "../server/stack.ts";
import { listPrsRpc, prRefSchema } from "../shared/contracts.ts";
import { isGitHubHost, prKey, prName, prParams, repoKey, repoName } from "../shared/hosts.ts";
import { ENTERPRISE, ghCalls, serveHosts, servePullRequest, unexpectedGhCalls, unservePullRequest } from "./helpers/github.mjs";
import { git, newRemote, cloneOf, remoteUrlOf } from "./helpers/git.mjs";

const GITHUB = "github.com";
const DOWN = "error connecting to acme.ghe.com";

/** A pull request of `example/<repo>` as the fake gh serves it, with `changes`. */
function pull(host, repo, number, changes = {}) {
  return {
    host,
    owner: "example",
    repo,
    number,
    title: `${host} ${repo}#${number}`,
    body: "",
    author: "dev",
    url: `https://${host}/example/${repo}/pull/${number}`,
    baseRef: "main",
    headRef: `topic-${number}`,
    headSha: `${number}`.padStart(40, host === GITHUB ? "a" : "b"),
    files: [{ filename: "a.ts", status: "modified", additions: 1, deletions: 1, patch: `@@ -1 +1 @@\n-old\n+${host}` }],
    createdAt: "2026-12-01T00:00:00Z",
    ...changes,
  };
}

/** Serves these pull requests and no others, on hosts that both answer. */
let served = [];
function serve(...pulls) {
  for (const pr of served) unservePullRequest(pr);
  served = pulls;
  for (const pr of pulls) servePullRequest(pr);
  serveHosts({ [GITHUB]: null, [ENTERPRISE]: null });
}
beforeEach(() => serve());

/**
 * A Paseo whose projects are clones of these repositories: `origin` leads to the first host given
 * for each, and a remote with a name of its own to each other one.
 */
function paseoWith(clones) {
  forgetClones();
  const { origin } = newRemote();
  const projects = Object.entries(clones).map(([repo, [first, ...others]]) => {
    const clone = cloneOf(origin);
    git(clone, "remote", "set-url", "origin", remoteUrlOf({ host: first, owner: "example", repo }));
    // Before `origin` in git's list of remotes, which goes by name.
    for (const host of others) git(clone, "remote", "add", `also-${host}`, remoteUrlOf({ host, owner: "example", repo }));
    return { projectId: `project-${repo}`, projectKind: "git", projectRootPath: clone };
  });
  return { projects: { list: async () => ({ projects }) } };
}

/** The list as the screen gets it, read anew, with each section's pull requests by name. */
async function listed(paseo) {
  const list = listPrsRpc.output.parse(await listPrs(paseo, true));
  const names = (section) => list[section].map(prName);
  return { ...list, reviewRequested: names("reviewRequested"), reviewedByMe: names("reviewedByMe"), mine: names("mine") };
}

test("github.com and an enterprise's own host are GitHub's, and a pull request on any other is refused", () => {
  const on = (host) => prRefSchema.safeParse({ host, owner: "example", repo: "app", number: 1 }).success;
  for (const host of [GITHUB, ENTERPRISE, "acme-inc2.ghe.com", "a.ghe.com"]) assert.deepEqual([isGitHubHost(host), on(host)], [true, true], host);
  for (const host of [
    "ghe.com",
    ".ghe.com",
    "-acme.ghe.com",
    "acme-.ghe.com",
    "api.acme.ghe.com",
    "acme.ghe.com.example.com",
    "acme.ghe.com:8443",
    "acme.ghe.com/x",
    "github.com.example.com",
    "github.example.com",
    "GitHub.com",
    "--paginate",
    " github.com",
    "",
  ]) {
    assert.deepEqual([isGitHubHost(host), on(host)], [false, false], JSON.stringify(host));
  }
  assert.equal(prRefSchema.parse({ owner: "example", repo: "app", number: 1 }).host, GITHUB, "one asked for without a host");
});

test("a name, a key and the params carry the host of an enterprise, and not github.com", () => {
  const there = { host: GITHUB, owner: "Example", repo: "App", number: 7 };
  const here = { ...there, host: ENTERPRISE };
  const all = (ref) => [repoName(ref), prName(ref), repoKey(ref), prKey(ref)];
  assert.deepEqual(all(there), ["Example/App", "Example/App#7", "example/app", "example/app#7"]);
  assert.deepEqual(all(here), ["acme.ghe.com/Example/App", "acme.ghe.com/Example/App#7", "acme.ghe.com/example/app", "acme.ghe.com/example/app#7"]);
  assert.deepEqual(prParams(there), { owner: "Example", repo: "App", number: "7" });
  assert.deepEqual(prParams(here), { host: ENTERPRISE, owner: "Example", repo: "App", number: "7" });
});

test("a clone's remote leads to a repository on either host, over https and ssh", () => {
  for (const [url, host] of [
    ["https://github.com/example/app.js.git", GITHUB],
    ["https://github.com/example/app.js", GITHUB],
    ["https://github.com/example/app.js/", GITHUB],
    ["https://token@github.com/example/app.js.git", GITHUB],
    ["git@github.com:example/app.js.git", GITHUB],
    ["ssh://git@github.com/example/app.js.git", GITHUB],
    ["ssh://git@github.com:22/example/app.js.git", GITHUB],
    ["https://acme.ghe.com/example/app.js.git", ENTERPRISE],
    // The ssh user on an enterprise's host is its name.
    ["acme@acme.ghe.com:example/app.js.git", ENTERPRISE],
    ["ssh://acme@acme.ghe.com/example/app.js", ENTERPRISE],
  ]) {
    assert.deepEqual(githubRepoOf(url), { host, owner: "example", repo: "app.js" }, url);
  }
  for (const url of [
    "https://gitlab.com/example/app.git",
    "git@example.com:example/app.git",
    "https://ghe.com/example/app.git",
    "https://github.com/example",
    "https://github.com/example/app/extra",
    "/Users/dev/github.com/example/app.git",
    "file:///srv/example/app.git",
  ]) {
    assert.equal(githubRepoOf(url), null, url);
  }
});

test("a pull request is read from its own host, also when the other has one of the same number", async () => {
  serve(pull(GITHUB, "app", 7, { state: "MERGED" }), pull(ENTERPRISE, "app", 7));
  const paseo = paseoWith({});
  const before = ghCalls().length;
  for (const [host, headSha, state] of [
    [GITHUB, "a".repeat(39) + "7", "MERGED"],
    [ENTERPRISE, "b".repeat(39) + "7", "OPEN"],
  ]) {
    const ref = { host, owner: "example", repo: "app", number: 7 };
    const detail = await prDetail(paseo, ref, false);
    assert.deepEqual([detail.title, detail.url, detail.headSha], [`${host} app#7`, `https://${host}/example/app/pull/7`, headSha]);
    assert.deepEqual([await prHead(ref), await prState(ref)], [headSha, state]);
    // From the file list the daemon keeps, which it must not mix up either.
    assert.match((await filePatch(ref, headSha, "a.ts")).patch, new RegExp(`\\+${host}$`));
    assert.equal((await linkPreview(ref)).title, `${host} app#7`);
    await prOverview(ref);
    await prStack(ref);
  }
  const asked = ghCalls().slice(before);
  assert.deepEqual([...new Set(asked.map((call) => call.kind))].sort(), ["detail", "files", "head", "overview", "preview", "stack", "state"]);
  assert.deepEqual(
    asked.map((call) => call.pr),
    [...asked.slice(0, asked.length / 2).map(() => "example/app#7"), ...asked.slice(asked.length / 2).map(() => "acme.ghe.com/example/app#7")],
  );
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("the list has the pull requests of both hosts, the latest first", async () => {
  const on = (day) => ({ updatedAt: `2026-12-${day}T00:00:00Z` });
  serve(
    pull(GITHUB, "app", 1, { requested: "me", ...on("03") }),
    pull(ENTERPRISE, "app", 1, { requested: "team", ...on("05") }),
    pull(GITHUB, "app", 2, { requested: "me", ...on("04"), stack: { number: 9, position: 1 } }),
    pull(ENTERPRISE, "app", 2, { reviewedByMe: true, ...on("01"), stack: { number: 9, position: 1 } }),
    pull(ENTERPRISE, "app", 3, { mine: true, ...on("02") }),
    pull(GITHUB, "app", 4, { mine: true, ...on("06") }),
    pull(ENTERPRISE, "app", 5, { mine: true, state: "MERGED" }),
  );
  const list = await listed(paseoWith({}));
  assert.deepEqual(list.reviewRequested, ["acme.ghe.com/example/app#1", "example/app#2", "example/app#1"]);
  assert.deepEqual(list.reviewedByMe, ["acme.ghe.com/example/app#2"]);
  assert.deepEqual(list.mine, ["example/app#4", "acme.ghe.com/example/app#3"]);
  assert.deepEqual([list.unreachable, list.movedAway], [[], 0]);
  // GitHub gave both stacks the same id, and they are two.
  const { reviewRequested, reviewedByMe } = await listPrs(paseoWith({}), false);
  assert.notEqual(reviewRequested[1].stack.id, reviewedByMe[0].stack.id);
  assert.deepEqual(unexpectedGhCalls(), []);
});

test("a host that cannot be asked takes nothing from the list of the other, and is told of", async () => {
  serve(pull(GITHUB, "app", 1, { requested: "me" }), pull(ENTERPRISE, "app", 1, { requested: "me" }));
  const paseo = paseoWith({});
  serveHosts({ [GITHUB]: null, [ENTERPRISE]: DOWN });
  const list = await listed(paseo);
  assert.deepEqual(list.reviewRequested, ["example/app#1"]);
  assert.deepEqual(list.unreachable, [{ host: ENTERPRISE, reason: DOWN }]);
  // With none to answer, the screen shows why, as with one host.
  serveHosts({ [GITHUB]: "github.com is down", [ENTERPRISE]: DOWN });
  await assert.rejects(listPrs(paseo, true), { message: `github.com：github.com is down\n${ENTERPRISE}：${DOWN}` });
  serveHosts({ [GITHUB]: "github.com is down" });
  await assert.rejects(listPrs(paseo, true), { message: "github.com is down" });
  serveHosts({});
  await assert.rejects(listPrs(paseo, true), { message: "gh が github.com にログインしていません。ターミナルで gh auth login --hostname github.com を実行してください。" });
  serveHosts({ [ENTERPRISE]: null });
  assert.deepEqual((await listed(paseo)).reviewRequested, ["acme.ghe.com/example/app#1"], "an enterprise's host alone is enough");
});

test("pull requests a repository left on github.com when it moved are left out of the list, and counted", async () => {
  serve(
    pull(GITHUB, "moved", 1, { requested: "me" }),
    pull(GITHUB, "moved", 2, { mine: true }),
    pull(ENTERPRISE, "moved", 1, { requested: "me" }),
    pull(GITHUB, "stays", 3, { mine: true, updatedAt: "2026-12-03T00:00:00Z" }),
    pull(GITHUB, "not-cloned", 4, { mine: true, updatedAt: "2026-12-02T00:00:00Z" }),
    // The clone keeps a remote for github.com, beside `origin` on the new host.
    pull(GITHUB, "moved-too", 5, { mine: true }),
    // Its clone still points to github.com: the new host's pull request shows all the same.
    pull(ENTERPRISE, "stays", 6, { reviewedByMe: true }),
  );
  const paseo = paseoWith({ moved: [ENTERPRISE], "moved-too": [ENTERPRISE, GITHUB], stays: [GITHUB, ENTERPRISE] });
  const list = await listed(paseo);
  assert.deepEqual(list.reviewRequested, ["acme.ghe.com/example/moved#1"]);
  assert.deepEqual(list.mine, ["example/stays#3", "example/not-cloned#4"]);
  assert.deepEqual(list.reviewedByMe, ["acme.ghe.com/example/stays#6"]);
  assert.equal(list.movedAway, 3);

  // Paseo cannot say what is cloned: better a pull request too many than one missing.
  forgetClones();
  const silent = { projects: { list: async () => Promise.reject(new Error("no projects")) } };
  const all = await listed(silent);
  assert.deepEqual([all.reviewRequested.length, all.mine.length, all.movedAway], [2, 4, 0]);
});

test("a clone is one of a repository on the host of `origin`, from which Paseo checks pull requests out", async () => {
  const paseo = paseoWith({ moved: [ENTERPRISE, GITHUB], stays: [GITHUB, ENTERPRISE] });
  const found = async (find, host, repo) => (await find(paseo, { host, owner: "Example", repo }))?.projectId ?? null;
  assert.deepEqual([await found(findClone, ENTERPRISE, "Moved"), await found(findClone, GITHUB, "moved")], ["project-moved", null]);
  assert.deepEqual([await found(findClone, ENTERPRISE, "stays"), await found(findClone, GITHUB, "stays")], [null, "project-stays"]);
  assert.deepEqual([await found(movedClone, ENTERPRISE, "moved"), await found(movedClone, GITHUB, "moved")], [null, "project-moved"]);
  assert.equal(await found(movedClone, GITHUB, "not-cloned"), null);
  assert.deepEqual(await clonedRepos(paseo), ["acme.ghe.com/example/moved", "example/stays"]);
});

test("the hosts are asked for once in a while, and again when the user reads the list anew", async () => {
  serve(pull(GITHUB, "app", 1, { requested: "me" }), pull(ENTERPRISE, "app", 2, { requested: "me", createdAt: "2026-11-30T00:00:00Z" }));
  const requested = async () => (await reviewRequests()).requests.map(prName);
  const reads = () => ghCalls().filter((call) => call.kind === "hosts").length;
  const paseo = paseoWith({});
  await listPrs(paseo, true);
  const before = reads();
  assert.deepEqual(await requested(), ["acme.ghe.com/example/app#2", "example/app#1"], "the oldest first, whichever host it is on");
  await requested();
  assert.equal(reads(), before);
  // Logged out of the enterprise's host.
  serveHosts({ [GITHUB]: null });
  await listPrs(paseo, true);
  assert.equal(reads(), before + 1);
  assert.deepEqual(await requested(), ["example/app#1"]);
  serveHosts({ [GITHUB]: null, [ENTERPRISE]: null });
  await listPrs(paseo, true);
  // gh cannot name its hosts for a moment: the ones it named last are still asked.
  serveHosts(null);
  assert.equal((await listed(paseo)).reviewRequested.length, 2);
});
