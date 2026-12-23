// The trail of places "戻る" and "進む" go along (client/trail.ts): what adds a stop, what does not,
// and which stop each of the two goes to.
import assert from "node:assert/strict";
import { test } from "node:test";
import { placeAt } from "../client/places.ts";
import { createTrail } from "../client/trail.ts";

/** A place in short: "alpha:a1" is chat a1 in workspace alpha, "alpha" has no chat in focus, and "/x" is an address. */
function stopAt(name, { beside = [], key = name } = {}) {
  if (name.startsWith("/")) return { place: placeAt(name), entry: { key, address: name } };
  const [workspace, agentId = null] = name.split(":");
  const address = `/h/srv_1/workspace/${workspace}`;
  const place = placeAt(address, () => ({ agentId, shownAgentIds: agentId ? [agentId, ...beside] : beside, known: true }));
  return { place, entry: { key, address } };
}

const nameOf = ({ place }) => (place.kind === "workspace" ? [place.workspaceId, place.agentId].filter(Boolean).join(":") : place.path);

/** A trail in an app that gets everywhere at once, except to the places in `gone`. */
function setup(...names) {
  const trail = createTrail();
  const gone = new Set();
  const opened = [];
  for (const name of names) trail.see(stopAt(name));
  const go = (direction, onTrail = true) => {
    const before = opened.length;
    trail.go(direction, onTrail, (stop) => {
      if (gone.has(nameOf(stop))) return false;
      opened.push(stop);
      return true;
    });
    if (opened.length === before) return null;
    const stop = opened.at(-1);
    trail.see(stop);
    return nameOf(stop);
  };
  return { trail, gone, opened, see: (name, options) => trail.see(stopAt(name, options)), back: (onTrail) => go("back", onTrail), forward: (onTrail) => go("forward", onTrail) };
}

const PRS = "/h/srv_1/plugin/pr-review/surface/prs";
const PR = "/h/srv_1/plugin/pr-review/surface/pr?param.number=1";
const JOBS = "/h/srv_1/plugin/job-board/surface/overview";

test("back and forward go one place at a time, and stop at the ends", () => {
  const { back, forward } = setup("alpha:a1", JOBS, PR, "beta:b1");
  assert.deepEqual([back(), back(), back(), back()], [PR, JOBS, "alpha:a1", null]);
  assert.deepEqual([forward(), forward(), forward(), forward()], [JOBS, PR, "beta:b1", null]);
});

test("nothing happens before any place was seen", () => {
  const { back, forward } = setup();
  assert.deepEqual([back(), back(false), forward()], [null, null, null]);
});

test("a new place after going back drops what was ahead", () => {
  const { back, forward, see } = setup("alpha:a1", PRS, PR);
  back();
  see(JOBS);
  assert.equal(forward(), null);
  assert.deepEqual([back(), back(), back()], [PRS, "alpha:a1", null]);
});

test("the same place in a row is one stop, whose history entry is the latest", () => {
  const { back, see, opened } = setup("alpha:a1", PR);
  see(PR, { key: "newer" });
  see("beta:b1");
  assert.equal(back(), PR);
  assert.equal(opened.at(-1).entry.key, "newer");
  assert.equal(back(), "alpha:a1");
});

test("the settings are one stop, which remembers its last page", () => {
  const { back, forward } = setup("alpha:a1", "/settings/general", "/settings/shortcuts");
  assert.equal(back(), "alpha:a1");
  assert.equal(forward(), "/settings/shortcuts");
});

test("another chat in the same workspace is a new stop", () => {
  const { back, forward } = setup("alpha:a1", "alpha:a2");
  assert.deepEqual([back(), forward()], ["alpha:a1", "alpha:a2"]);
});

test("a tab without a chat is no stop, and the workspace keeps the chat it had", () => {
  const { back, forward } = setup("alpha:a1", "alpha", "beta:b1");
  assert.deepEqual([back(), back(), forward()], ["alpha:a1", null, "beta:b1"]);
});

test("a workspace seen before its chats were there gets the chat that comes up", () => {
  const { back, forward } = setup("alpha", "alpha:a1", PRS);
  assert.deepEqual([back(), back(), forward()], ["alpha:a1", null, PRS]);
});

test("going between chats side by side is no new stop, and opening one beside the other is", () => {
  const { back, see } = setup(PRS, "alpha:a1");
  see("alpha:a2", { beside: ["a1"] });
  see("alpha:a1", { beside: ["a2"] });
  see("alpha:a2", { beside: ["a1"] });
  see("beta:b1");
  assert.deepEqual([back(), back(), back()], ["alpha:a2", "alpha:a1", PRS]);
});

test("places that are gone are passed over, and stay for when they are back", () => {
  const { back, forward, gone } = setup("alpha:a1", "alpha:a2", "beta:b1", PR);
  gone.add("beta:b1").add("alpha:a2");
  assert.deepEqual([back(), forward()], ["alpha:a1", PR]);
  gone.delete("alpha:a2");
  assert.equal(back(), "alpha:a2");
});

test("with the places between them gone, the same place is not gone to twice", () => {
  const { back, gone } = setup(JOBS, "alpha:a1", "beta:b1", "alpha:a1");
  gone.add("beta:b1");
  assert.equal(back(), JOBS);
});

test("nothing happens when every place in that direction is gone", () => {
  const { back, forward, gone } = setup("alpha:a1", "beta:b1");
  gone.add("alpha:a1");
  assert.equal(back(), null);
  gone.clear();
  assert.deepEqual([back(), forward()], ["alpha:a1", "beta:b1"]);
});

test("from a page that is not recorded, back leads to the place before it", () => {
  const { back, forward } = setup("alpha:a1", PRS, PR);
  back();
  assert.equal(back(false), PRS);
  assert.equal(forward(false), PR);
});

test("what is on screen on the way adds nothing, and somewhere else on the way comes after the place left", () => {
  const { trail, see } = setup("alpha:a1", JOBS, PR);
  const opened = [];
  const goBack = () => trail.go("back", true, (stop) => opened.push(nameOf(stop)) > 0);
  goBack();
  assert.equal(trail.moving(), true);
  see(PR);
  assert.equal(trail.moving(), true, "the app has not left yet");
  see(JOBS);
  assert.equal(trail.moving(), false);

  goBack();
  see("beta:b1");
  assert.equal(trail.moving(), false, "the user went somewhere else meanwhile");
  goBack();
  assert.deepEqual(opened, [JOBS, "alpha:a1", JOBS]);
});

test("once the app got there, even the place just left is a new one", () => {
  const { trail, see, back } = setup("alpha:a1", JOBS, "alpha:a1");
  trail.go("back", true, () => true);
  assert.equal(trail.arrive(stopAt("alpha:a1")), false);
  assert.equal(trail.moving(), true, "nothing but the place gone back to counts as getting there");
  assert.equal(trail.arrive(stopAt(JOBS)), true);
  assert.equal(trail.moving(), false);
  see("alpha:a1");
  assert.deepEqual([back(), back(), back()], [JOBS, "alpha:a1", null]);
});

test("a move that never got there leaves the way back open", () => {
  const { trail, see } = setup("alpha:a1", JOBS, PR);
  const opened = [];
  const goBack = () => trail.go("back", true, (stop) => opened.push(nameOf(stop)) > 0);
  goBack();
  see(PR);
  goBack();
  see(PR);
  assert.deepEqual(opened, [JOBS, "alpha:a1"], "the second press goes past the place that did not open");
  assert.equal(trail.moving(), true);
  see("alpha:a1");
  assert.equal(trail.moving(), false);
});

test("a workspace that comes up with another chat than the one gone back to counts as reached", () => {
  const { trail, back, see } = setup(PRS, "alpha:a1", "beta:b1");
  trail.go("back", true, () => true);
  see("alpha:a3");
  assert.equal(trail.moving(), false);
  assert.equal(back(), PRS);
});

test("only the last hundred places are kept", () => {
  const { back, see } = setup();
  for (let number = 1; number <= 150; number += 1) see(`/h/srv_1/plugin/pr-review/surface/pr?param.number=${number}`);
  let steps = 0;
  while (back()) steps += 1;
  assert.equal(steps, 99);
});
