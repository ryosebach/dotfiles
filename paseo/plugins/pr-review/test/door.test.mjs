// The door the other plugins of this setup open this plugin's screens through (client/door.ts):
// where it is put, what it opens, what it refuses, and that a cleanup takes away only its own door.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DOOR, DOORS, openDoor, registerVoiceReview } from "../client/door.ts";

/** A door on `realm`, opening screens into `opened`. */
function setup(realm = {}) {
  const opened = [];
  const close = openDoor(realm, (input) => opened.push(input));
  return { realm, opened, close, door: () => realm[DOORS]?.[DOOR] };
}

test("the door is where the job board looks, and opens the pull request's screen", () => {
  const { realm, opened, door } = setup();
  assert.equal(typeof realm.__paseoPluginDoors["pr-review"].openPullRequest, "function");
  door().openPullRequest({ owner: "example", repo: "app.js", number: 34 });
  assert.deepEqual(opened, [{ screenId: "pr", params: { owner: "example", repo: "app.js", number: "34" } }]);
});

test("a pull request on an enterprise's host is told by its host too, and github.com may go unsaid", () => {
  const { opened, door } = setup();
  door().openPullRequest({ host: "acme.ghe.com", owner: "example", repo: "app.js", number: 34 });
  door().openPullRequest({ host: "github.com", owner: "example", repo: "app.js", number: 34 });
  assert.deepEqual(
    opened.map(({ params }) => params),
    [
      { host: "acme.ghe.com", owner: "example", repo: "app.js", number: "34" },
      { owner: "example", repo: "app.js", number: "34" },
    ],
  );
});

test("the doors of other plugins stay, and a holder that is no object gives way to one", () => {
  const other = { open() {} };
  const { realm } = setup({ __paseoPluginDoors: { "job-board": other } });
  assert.equal(realm.__paseoPluginDoors["job-board"], other);
  assert.equal(typeof realm.__paseoPluginDoors["pr-review"].openPullRequest, "function");
  for (const odd of ["not doors", null, 1]) {
    const { realm: replaced } = setup({ __paseoPluginDoors: odd });
    assert.equal(typeof replaced.__paseoPluginDoors["pr-review"].openPullRequest, "function", String(odd));
  }
});

test("what is not a pull request is refused, and nothing opens", () => {
  const { opened, door } = setup();
  for (const target of [
    { owner: "example", repo: "app", number: "34" },
    { owner: "example", repo: "app", number: 0 },
    { owner: "example", repo: "app", number: -3 },
    { owner: "example", repo: "app", number: 1.5 },
    { owner: "example", repo: "app", number: Number.MAX_SAFE_INTEGER + 2 },
    { owner: "exa mple", repo: "app", number: 1 },
    { owner: "example", repo: "a/b", number: 1 },
    { owner: "..", repo: "app", number: 1 },
    { owner: "example", repo: ".", number: 1 },
    { owner: "", repo: "app", number: 1 },
    { owner: "x".repeat(101), repo: "app", number: 1 },
    { owner: "example", number: 1 },
    { owner: 1, repo: "app", number: 1 },
    { host: "github.example.com", owner: "example", repo: "app", number: 1 },
    { host: "acme.ghe.com/x", owner: "example", repo: "app", number: 1 },
    { host: null, owner: "example", repo: "app", number: 1 },
    { host: "", owner: "example", repo: "app", number: 1 },
    null,
    undefined,
  ]) {
    assert.throws(() => door().openPullRequest(target), /not a pull request/, JSON.stringify(target));
  }
  assert.deepEqual(opened, []);
});

test("the plugin's screens open again with the params of their address, and no others open", () => {
  const { opened, door } = setup();
  const list = { screenId: "prs", params: {} };
  const pullRequest = { screenId: "pr", params: { owner: "example", repo: "app.js", number: "34" } };
  door().openScreen(list);
  door().openScreen(pullRequest);
  assert.deepEqual(opened, [list, pullRequest]);
  assert.throws(() => door().openScreen({ screenId: "overview", params: {} }), /no screen "overview"/);
  assert.equal(opened.length, 2);
});

test("a cleanup takes away its own door, and leaves one that took its place", () => {
  const realm = {};
  const first = setup(realm);
  // The plugin loaded again before the first cleanup ran.
  const second = setup(realm);
  first.close();
  realm.__paseoPluginDoors["pr-review"].openPullRequest({ owner: "example", repo: "app", number: 1 });
  assert.deepEqual([first.opened.length, second.opened.length], [0, 1], "the newer door stays, and is the one that opens");
  second.close();
  assert.equal(realm.__paseoPluginDoors["pr-review"], undefined);
});

test("voice reads one front review on demand and skips overlapping screens and covered lines", async (t) => {
  await import("./helpers/screens.mjs");
  const { visibleReview } = await import("../client/web.ts");
  const { door, close } = setup();
  const read = door().getVoiceContext;
  const part = (id, y, text) => ({
    getAttribute: () => id,
    getBoundingClientRect: () => ({ left: 5, right: 95, top: y, bottom: y + 10 }),
    contains: (hit) => hit === id,
    get innerText() { return text ?? assert.fail("read a hidden row"); },
  });
  const file = part("pr-file:src/a.ts", 10);
  file.querySelectorAll = () => [part("pr-line:-4", 20, "old"), part("pr-line:+5", 30, "new"), part("pr-line:6", 40), part("pr-line:7", 100)];
  const root = {
    getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
    contains: (hit) => hit === "screen",
    querySelectorAll: (selector) => selector.includes("pr-file") ? [part("pr-file:old.ts", -100), file] : [part("title", 0, "予定")],
  };
  globalThis.document = {
    hasFocus: () => true,
    querySelector: () => null,
    elementFromPoint: (_, y) => ["title", "", "pr-line:-4", "pr-line:+5", "covered"][Math.floor(y / 10)] ?? "screen",
  };
  t.after(() => { delete globalThis.document; });
  assert.equal(read(), null);
  let mode = "all";
  const leave = registerVoiceReview(() => visibleReview(root, "local", 91, mode, "old.ts"));
  t.after(leave);
  const identity = { kind: "pr", hostId: "local", number: 91 };
  assert.deepEqual(read(), { ...identity, path: "src/a.ts", line: 4, text: "-4 old\n+5 new" });
  const other = registerVoiceReview(() => assert.fail("ambiguous screen"));
  assert.equal(read(), null);
  other();
  file.getAttribute = () => "pr-file:.env.local";
  assert.equal(read(), null);
  mode = "overview";
  assert.deepEqual(read(), { ...identity, text: "予定" });
  globalThis.document.querySelector = () => ({});
  assert.equal(read(), null);
  globalThis.document.querySelector = () => null;
  close();
  assert.equal(read(), null);
});
