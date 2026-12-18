// A jump to a file of the all-files list, step by step: finding a file that is not drawn, walking
// toward it, putting it at the top and keeping it there while the files above grow, and when to stop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { JUMP_INSET, JUMP_LONGEST_MS, JUMP_STILL_MS, afterJumpMove, jumpMove, startJump } from "../shared/jump.ts";

const START = 1_000_000;
const VIEW = 800;

/** What the screen shows: nothing drawn near the file, unless said otherwise. */
const look = (at, view = {}) => ({ now: START + at, listed: true, target: null, lastAbove: null, firstBelow: null, loadingAbove: false, ...view });

/** One step: what to do, then the state after it, the view having moved `moved` pixels. */
function step(state, view, moved) {
  const move = jumpMove(state, view);
  const after = afterJumpMove(state, move, moved ?? (move.kind === "place" || move.kind === "walk" ? move.by : 0), view);
  return { move, ...after };
}

test("a file not drawn is looked for by the list's own measure first, then walked to past the drawn files", () => {
  let state = startJump(START);
  // Every drawn file is above it, the last one ending a little below the view.
  const below = look(50, { lastAbove: { bottom: VIEW + 300, height: 2000 } });
  let result = step(state, below);
  assert.deepEqual(result.move, { kind: "find" });
  assert.equal(result.done, false);
  state = result.state;
  result = step(state, below);
  assert.deepEqual(result.move, { kind: "walk", by: VIEW + 300 });
  // Drawn files already gone past: at least half a view on.
  result = step(result.state, look(150, { lastAbove: { bottom: -40, height: VIEW } }));
  assert.deepEqual(result.move, { kind: "walk", by: VIEW / 2 });
});

test("a file above the drawn ones is walked back to", () => {
  const state = step(startJump(START), look(50, { firstBelow: { top: 120, height: VIEW } })).state;
  assert.deepEqual(jumpMove(state, look(100, { firstBelow: { top: 120, height: VIEW } })), { kind: "walk", by: 120 - VIEW });
  assert.deepEqual(jumpMove(state, look(100, { firstBelow: { top: 700, height: VIEW } })), { kind: "walk", by: -VIEW / 2 });
});

test("a drawn file goes to the top, and stays the target while the files above it grow", () => {
  let state = startJump(START);
  let result = step(state, look(50, { target: { top: 2500 } }));
  assert.deepEqual(result.move, { kind: "place", by: 2500 - JUMP_INSET });
  state = result.state;
  // At the top for a while, then a file above grows and pushes it down.
  result = step(state, look(100, { target: { top: JUMP_INSET } }));
  assert.deepEqual(result.move, { kind: "place", by: 0 });
  assert.equal(result.done, false);
  result = step(result.state, look(400, { target: { top: JUMP_INSET + 600 } }));
  assert.deepEqual(result.move, { kind: "place", by: 600 });
  assert.equal(result.state.stillSince, null, "a move starts the wait again");
  // Still again, for long enough.
  result = step(result.state, look(450, { target: { top: JUMP_INSET } }));
  assert.equal(result.done, false);
  result = step(result.state, look(450 + JUMP_STILL_MS, { target: { top: JUMP_INSET } }));
  assert.equal(result.done, true);
});

test("the jump waits while a file above is still loading its diff, and then ends", () => {
  let result = step(startJump(START), look(50, { target: { top: JUMP_INSET }, loadingAbove: true }));
  result = step(result.state, look(50 + JUMP_STILL_MS * 3, { target: { top: JUMP_INSET }, loadingAbove: true }));
  assert.equal(result.done, false, "it is still loading, and the file will move");
  result = step(result.state, look(60 + JUMP_STILL_MS * 3, { target: { top: JUMP_INSET }, loadingAbove: false }));
  assert.equal(result.done, true);
});

test("a file the view cannot bring higher, near the end of the list, counts as put", () => {
  let result = step(startJump(START), look(50, { target: { top: 300 } }), 0);
  assert.equal(result.move.kind, "place");
  assert.equal(result.done, false);
  result = step(result.state, look(50 + JUMP_STILL_MS, { target: { top: 300 } }), 0);
  assert.equal(result.done, true);
});

test("the jump ends after the longest wait, and when the file leaves the list", () => {
  const state = startJump(START);
  assert.deepEqual(jumpMove(state, look(JUMP_LONGEST_MS + 1, { target: { top: 900 }, loadingAbove: true })), { kind: "stop" });
  assert.deepEqual(jumpMove(state, look(50, { listed: false })), { kind: "stop" });
  assert.equal(afterJumpMove(state, { kind: "stop" }, 0, look(50)).done, true);
});
