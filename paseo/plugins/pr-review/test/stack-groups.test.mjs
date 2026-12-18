// Which layers of a stack one pre-review covers (shared/stack-run.ts), which the pane and the daemon
// both work out with the same function, and what the stack start takes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PREREVIEW_EFFORTS, prereviewStackStartRpc, prereviewStartRpc } from "../shared/contracts.ts";
import { MAX_STACK_LAYERS, MAX_STACK_LINES, stackRunLayers } from "../shared/stack-run.ts";

/** A stack of layers with these changed lines, numbered 101 and up from the bottom; `states` by position. */
function stackOf(sizes, states = {}) {
  return {
    number: 1,
    size: sizes.length,
    baseRef: "main",
    entries: sizes.map((size, index) => ({
      position: index + 1,
      number: 101 + index,
      title: `Layer ${index + 1}`,
      state: states[index + 1] ?? "OPEN",
      isDraft: false,
      approvedByMe: false,
      additions: size,
      deletions: 0,
    })),
  };
}

/** The positions of the group of the layer at `position`, or why there is none. */
function groupAt(stack, position) {
  const plan = stackRunLayers(stack, position);
  return plan.layers ? plan.layers.map((layer) => layer.number - 100) : plan.reason;
}

const small = (count) => stackOf(Array(count).fill(10));

test("a group has at most four layers and 2000 changed lines", () => {
  assert.equal(MAX_STACK_LAYERS, 4);
  assert.equal(MAX_STACK_LINES, 2000);
  assert.deepEqual(groupAt(small(3), 1), [1, 2, 3]);
  assert.deepEqual(groupAt(small(4), 2), [1, 2, 3, 4]);
  const plan = stackRunLayers(small(4), 4);
  assert.equal(plan.lines, 40);
  assert.equal(plan.reason, null);
});

test("ten layers make groups of 4, 3 and 3, the same from each of their layers", () => {
  const ten = small(10);
  assert.deepEqual(
    Array.from({ length: 10 }, (_, index) => groupAt(ten, index + 1)),
    [
      [1, 2, 3, 4],
      [1, 2, 3, 4],
      [1, 2, 3, 4],
      [1, 2, 3, 4],
      [5, 6, 7],
      [5, 6, 7],
      [5, 6, 7],
      [8, 9, 10],
      [8, 9, 10],
      [8, 9, 10],
    ],
  );
  // As even as can be, so no layer is left alone for the count: not 4, 4 and 1.
  assert.deepEqual(groupAt(small(9), 9), [7, 8, 9]);
  assert.deepEqual(groupAt(small(5), 5), [4, 5]);
  assert.deepEqual(groupAt(small(6), 6), [4, 5, 6]);
});

test("groups never share a layer, and no layer of a stack of small ones is left out", () => {
  for (let size = 2; size <= 12; size += 1) {
    const groups = Array.from({ length: size }, (_, index) => groupAt(small(size), index + 1));
    groups.forEach((group, index) => {
      assert.ok(Array.isArray(group) && group.includes(index + 1), `${size} layers: ${index + 1}`);
      assert.ok(group.length >= 2 && group.length <= MAX_STACK_LAYERS, `${size} layers: ${group}`);
      for (const other of group) assert.deepEqual(groups[other - 1], group, `${size} layers: ${index + 1} and ${other}`);
    });
  }
});

test("merged and closed layers are left out, and not grouped across", () => {
  assert.deepEqual(groupAt(stackOf([10, 10, 10], { 1: "MERGED" }), 3), [2, 3]);
  assert.match(groupAt(stackOf([10, 10, 10], { 1: "MERGED" }), 1), /開いている層ではありません/);
  assert.match(groupAt(stackOf([10, 10, 10], { 2: "CLOSED" }), 1), /上と下に、開いている PR がありません/);
  assert.deepEqual(groupAt(stackOf([10, 10, 10, 10, 10], { 3: "CLOSED" }), 5), [4, 5]);
  assert.match(groupAt(stackOf([10]), 1), /上と下に、開いている PR がありません/);
});

test("a group that would pass the budget of lines is cut again", () => {
  assert.deepEqual(groupAt(stackOf([1500, 400, 300]), 1), [1, 2]);
  assert.match(groupAt(stackOf([1500, 400, 300]), 3), /隣の層と合わせると変更が 2000 行を超える/);
  assert.match(groupAt(stackOf([2500, 10]), 1), /この PR だけで変更が 2000 行を超える/);
  assert.match(groupAt(stackOf([2500, 10]), 2), /隣の層と合わせると変更が 2000 行を超える/);
  // Sizes GitHub did not give count as none.
  const unknown = stackOf([10, 10]);
  for (const entry of unknown.entries) delete entry.additions;
  assert.deepEqual(groupAt(unknown, 1), [1, 2]);
});

test("the stack start takes two to four layers, and the efforts the other starts take", () => {
  const input = { owner: "example", repo: "app", number: 1, headSha: "a".repeat(40), provider: "claude/claude-opus-5-5" };
  const parse = (extra) => prereviewStackStartRpc.input.safeParse({ ...input, ...extra }).success;
  assert.equal(parse({ numbers: [1] }), false);
  assert.equal(parse({ numbers: [1, 2, 3, 4, 5] }), false);
  assert.equal(parse({ numbers: [1, 2] }), true);
  for (const { id } of PREREVIEW_EFFORTS) {
    assert.equal(parse({ numbers: [1, 2], effort: id }), prereviewStartRpc.input.safeParse({ ...input, effort: id }).success, id);
    assert.equal(parse({ numbers: [1, 2], effort: id }), true, id);
  }
  for (const effort of ["ultra", "persistent", ""]) assert.equal(parse({ numbers: [1, 2], effort }), false, effort);
});
