import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIONS, SCOPES } from "../client/actions.ts";

/** Every key with what it does and where, one row per key. */
const keys = Object.values(ACTIONS).flatMap((action) => [
  { id: action.id, action: action.id, combo: action.combo, scope: action.scope },
  ...(action.extra ?? []).map((extra) => ({ id: extra.id, action: action.id, combo: extra.combo, scope: action.scope })),
]);

test("the ids are ones the app takes, each used once", () => {
  // One the app refuses takes the whole client side of the plugin with it.
  for (const { id } of keys) assert.match(id, /^[a-z0-9]+(\.[a-z0-9]+)*$/);
  assert.equal(new Set(keys.map((key) => key.id)).size, keys.length);
});

test("the keys are ones the app knows", () => {
  const known = /^(?:(?:Mod|Cmd|Ctrl|Alt|Shift)\+)*(?:[A-Z0-9]|[-=\\[\];',.`/?]|Space|Enter|Backspace|Escape|Arrow(?:Left|Right|Up|Down)|Tab|Delete|Home|End|PageUp|PageDown|F\d+)$/;
  for (const { combo } of keys) assert.match(combo, known);
  // The app wants Shift named with a character that is typed with it.
  for (const { combo } of keys) if (combo.includes("?")) assert.match(combo, /^Shift\+/);
});

test("no key does two things in one place", () => {
  const { page, job, detail, days } = SCOPES;
  // What is active together: a dialog over the page turns the page's scopes off. The days' keys come
  // before the others while they are there, as the scope turned on last does, so they may repeat them.
  for (const together of [[page, job], [detail, job], [days]]) {
    const combos = keys.filter((key) => together.includes(key.scope)).map((key) => key.combo);
    assert.deepEqual(combos.filter((combo, index) => combos.indexOf(combo) !== index), [], together.join(" and "));
  }
  assert.deepEqual([...new Set(keys.map((key) => key.scope))].sort(), Object.values(SCOPES).sort());
});

test("every action says what it does, behind the place it does it in", () => {
  for (const { title } of Object.values(ACTIONS)) assert.match(title, /^(?:ジョブ一覧|ジョブ|今日|ジョブの詳細|あとでにする日)：./);
});
