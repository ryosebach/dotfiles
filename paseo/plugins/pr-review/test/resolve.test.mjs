// Resolving review threads, and unresolving them (server/review.ts), against the fake gh: only a
// thread of the pull request the user is looking at, only as far as GitHub lets the user, and with
// nothing sent for a thread that is so already.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CANNOT_RESOLVE_MESSAGE, CANNOT_UNRESOLVE_MESSAGE, OTHER_THREAD_MESSAGE, setThreadResolved } from "../server/review.ts";
import { ENTERPRISE, ghCalls, nameOf, serveHosts, servePullRequest, unexpectedGhCalls } from "./helpers/github.mjs";

let nextNumber = 400;

/**
 * A writable pull request with one review thread, resolved when `resolved` says so. `extra` lays
 * more over it, such as `cannotResolve` or `writable: false`.
 */
function serve({ host = "github.com", number = nextNumber++, resolved = false, ...extra } = {}) {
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
    headSha: "1".repeat(40),
    files: [],
    writable: true,
    threads: [thread],
    resolvedThreads: resolved ? [thread] : [],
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

test("a thread of the pull request is resolved, and a resolved one unresolved", async () => {
  const open = serve();
  assert.deepEqual(await setThreadResolved(open.ref, open.thread, true), { resolved: true });
  assert.deepEqual(writesOf(open.ref), [["resolve", { thread: open.thread }]]);

  const done = serve({ resolved: true });
  assert.deepEqual(await setThreadResolved(done.ref, done.thread, false), { resolved: false });
  assert.deepEqual(writesOf(done.ref), [["unresolve", { thread: done.thread }]]);
});

test("a thread that is so already is left as it is", async () => {
  const open = serve();
  assert.deepEqual(await setThreadResolved(open.ref, open.thread, false), { resolved: false });
  const done = serve({ resolved: true });
  assert.deepEqual(await setThreadResolved(done.ref, done.thread, true), { resolved: true });
  assert.deepEqual([...writesOf(open.ref), ...writesOf(done.ref)], []);
});

test("a thread of another pull request is left alone, either way", async () => {
  const shown = serve();
  const other = serve({ resolved: true });
  await assert.rejects(setThreadResolved(shown.ref, other.thread, false), { message: OTHER_THREAD_MESSAGE });
  const another = serve();
  await assert.rejects(setThreadResolved(shown.ref, another.thread, true), { message: OTHER_THREAD_MESSAGE });
  assert.deepEqual([...writesOf(shown.ref), ...writesOf(other.ref), ...writesOf(another.ref)], []);
});

test("without GitHub's leave, a thread is neither resolved nor unresolved", async () => {
  const open = serve({ cannotResolve: true });
  await assert.rejects(setThreadResolved(open.ref, open.thread, true), { message: CANNOT_RESOLVE_MESSAGE });
  const done = serve({ resolved: true, cannotResolve: true });
  await assert.rejects(setThreadResolved(done.ref, done.thread, false), { message: CANNOT_UNRESOLVE_MESSAGE });
  assert.deepEqual([...writesOf(open.ref), ...writesOf(done.ref)], []);
});

test("a thread GitHub leaves as it was is an error, not a change", async () => {
  const { ref, thread } = serve({ resolveFails: true });
  await assert.rejects(setThreadResolved(ref, thread, true), { message: "GitHub がスレッドの状態を変えませんでした。" });
  assert.deepEqual(writesOf(ref), [["resolve", { thread }]]);
});

test("a pull request not served as writable fails the write, as before", async () => {
  const before = unexpectedGhCalls().length;
  const { ref, thread } = serve({ writable: false });
  await assert.rejects(setThreadResolved(ref, thread, true));
  assert.deepEqual(writesOf(ref), []);
  assert.equal(unexpectedGhCalls().length, before + 1);
});

test("a thread on an enterprise's host is resolved there, and not on github.com's pull request of the same number", async (t) => {
  serveHosts({ "github.com": null, [ENTERPRISE]: null });
  t.after(() => serveHosts({ "github.com": null }));
  const other = serve();
  const { ref, thread } = serve({ host: ENTERPRISE, number: other.ref.number });
  assert.deepEqual(await setThreadResolved(ref, thread, true), { resolved: true });
  assert.deepEqual(writesOf(ref), [["resolve", { thread }]]);
  assert.deepEqual(writesOf(other.ref), []);
});
