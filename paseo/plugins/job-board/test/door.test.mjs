// The door the other plugins of this setup open the page with every workspace's jobs through
// (client/door.ts): where it is put, what it opens, what it refuses, and what its cleanup takes away.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openDoor } from "../client/door.ts";

/** A door on `realm`, opening screens into `opened`. */
function setup(realm = {}) {
  const opened = [];
  const close = openDoor(realm, "overview", (target) => opened.push(target));
  return { realm, opened, close };
}

test("the door is where extra-shortcuts looks, and opens the page with its params", () => {
  const { realm, opened } = setup();
  const page = { screenId: "overview", params: { filter: "all", parent: "wks_1" } };
  realm.__paseoPluginDoors["job-board"].openScreen(page);
  assert.deepEqual(opened, [page]);
});

test("another screen is refused, and nothing opens", () => {
  const { realm, opened } = setup();
  assert.throws(() => realm.__paseoPluginDoors["job-board"].openScreen({ screenId: "prs", params: {} }), /no screen "prs"/);
  assert.deepEqual(opened, []);
});

test("the doors of other plugins stay, and a holder that is no object gives way to one", () => {
  const other = { openScreen() {} };
  const { realm } = setup({ __paseoPluginDoors: { "pr-review": other } });
  assert.equal(realm.__paseoPluginDoors["pr-review"], other);
  for (const odd of ["not doors", null, 1]) {
    const { realm: replaced } = setup({ __paseoPluginDoors: odd });
    assert.equal(typeof replaced.__paseoPluginDoors["job-board"].openScreen, "function", String(odd));
  }
});

test("a cleanup takes away its own door, and leaves one that took its place", () => {
  const realm = {};
  const first = setup(realm);
  // The plugin loaded again before the first cleanup ran.
  const second = setup(realm);
  first.close();
  realm.__paseoPluginDoors["job-board"].openScreen({ screenId: "overview", params: {} });
  assert.deepEqual([first.opened.length, second.opened.length], [0, 1], "the newer door stays, and is the one that opens");
  second.close();
  assert.equal(realm.__paseoPluginDoors["job-board"], undefined);
});
