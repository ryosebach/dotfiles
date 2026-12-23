// The way into other plugins' screens (client/doors.ts).
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { openThroughDoor } from "../client/doors.ts";

const PR = { kind: "screen", path: "/h/srv_1/plugin/pr-review/surface/pr?param.number=1", pluginId: "pr-review", screenId: "pr", params: { number: "1" } };

afterEach(() => delete globalThis.__paseoPluginDoors);

test("the screen opens through its plugin's door, with its params", () => {
  const opened = [];
  globalThis.__paseoPluginDoors = { "pr-review": { openScreen: (input) => opened.push(input) } };
  assert.equal(openThroughDoor(PR), true);
  assert.deepEqual(opened, [{ screenId: "pr", params: { number: "1" } }]);
});

test("without a door, or with one that opens no screens, it says so", () => {
  assert.equal(openThroughDoor(PR), false);
  globalThis.__paseoPluginDoors = { "job-board": { openScreen: () => assert.fail("the wrong door") } };
  assert.equal(openThroughDoor(PR), false);
  globalThis.__paseoPluginDoors = { "pr-review": { openPullRequest: () => assert.fail("the wrong handle") } };
  assert.equal(openThroughDoor(PR), false);
});

test("a door that refuses the screen counts as none", () => {
  globalThis.__paseoPluginDoors = {
    "pr-review": {
      openScreen() {
        throw new Error('no screen "pr" to open');
      },
    },
  };
  assert.equal(openThroughDoor(PR), false);
});
