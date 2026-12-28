import assert from "node:assert/strict";
import { test } from "node:test";
import { Cursor } from "../client/cursor.ts";

/** A page whose nodes say themselves where they are, and which keeps what it was scrolled to. */
function pageOf() {
  let clock = 0;
  const page = {
    shown: [],
    pass: (ms) => (clock += ms),
    compare: (a, b) => a.top - b.top,
    middle: (node) => node.top,
    show: (node, how) => page.shown.push(`${node.name} ${how}`),
    now: () => clock,
  };
  return page;
}

/** A cursor over cards written "group:id", one under another. `put` and `take` change the page. */
async function over(names, { columns = false } = {}) {
  const page = pageOf();
  const cursor = new Cursor(page);
  cursor.columns = columns;
  const cards = new Map();
  const put = (name, top, acts = {}) => {
    const [group, id] = name.split(":");
    const node = { name, top };
    const card = { workspaceId: "w1", id: Number(id), group, node: () => node, acts: () => acts };
    cards.set(name, { card, node, remove: cursor.add(card) });
  };
  const take = (name) => {
    cards.get(name).remove();
    cards.delete(name);
  };
  names.forEach((name, index) => put(name, index));
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
  await settled();
  const at = () => cursor.current?.node().name ?? null;
  return { cursor, page, cards, put, take, settled, at };
}
const ref = (id) => ({ workspaceId: "w1", id });

test("the cursor starts on the first card, and stays on the first until the user moves it", async () => {
  const { cursor, put, settled, at } = await over(["goal:1", "goal:2"]);
  assert.equal(at(), "goal:1");
  put("goal:3", -1);
  await settled();
  assert.equal(at(), "goal:3");
  cursor.move(1);
  put("goal:4", -2);
  await settled();
  assert.equal(at(), "goal:1");
});

test("it moves over the cards as they stand on the page, whatever order they came in", async () => {
  const { cursor, put, page, at } = await over(["goal:1", "quick:2"]);
  put("goal:3", 0.5);
  cursor.move(1);
  assert.equal(at(), "goal:3");
  cursor.move(1);
  assert.equal(at(), "quick:2");
  assert.equal(cursor.move(1), null);
  assert.equal(at(), "quick:2");
  cursor.move(-1);
  cursor.move(-1);
  assert.equal(cursor.move(-1), null);
  assert.equal(at(), "goal:1");
  assert.deepEqual(page.shown.slice(0, 3), ["goal:3 follow", "quick:2 follow", "quick:2 follow"]);
});

test("sideways, it goes to the first card of the next section, or of the one before", async () => {
  const { cursor, at } = await over(["goal:1", "goal:2", "quick:3", "quick:4", "open:5"]);
  cursor.move(1);
  cursor.side(1);
  assert.equal(at(), "quick:3");
  cursor.move(1);
  cursor.side(-1);
  assert.equal(at(), "goal:1");
  cursor.move(1);
  cursor.side(-1);
  assert.equal(at(), "goal:1", "above the first section, there is still its first card");
  cursor.side(1);
  cursor.side(1);
  assert.equal(cursor.side(1), null);
  assert.equal(at(), "open:5");
});

test("on the board, it stays in its column, and goes sideways to the card beside", async () => {
  const { cursor, put, settled, at } = await over([], { columns: true });
  // The order on the page is column by column, and the cards of a column start at its top again.
  const heights = { "needs-you:1": 0, "needs-you:2": 1, "needs-you:3": 2, "to-check:4": 0.1, "to-check:5": 1.9 };
  const order = Object.keys(heights);
  for (const name of order) put(name, heights[name]);
  cursor.page.compare = (a, b) => order.indexOf(a.name) - order.indexOf(b.name);
  await settled();
  cursor.move(1);
  cursor.move(1);
  assert.equal(cursor.move(1), null, "the last of its column");
  assert.equal(at(), "needs-you:3");
  cursor.side(1);
  assert.equal(at(), "to-check:5");
  assert.equal(cursor.side(1), null);
  cursor.side(-1);
  assert.equal(at(), "needs-you:3");
});

test("when its card goes, it is on the next one, or on the one before at the end", async () => {
  const { cursor, take, settled, at } = await over(["goal:1", "goal:2", "goal:3"]);
  cursor.move(1);
  take("goal:2");
  await settled();
  assert.equal(at(), "goal:3");
  take("goal:3");
  await settled();
  assert.equal(at(), "goal:1");
  take("goal:1");
  await settled();
  assert.equal(at(), null);
});

test("it does not follow a job to another section, but does when the job moves within its own", async () => {
  const { cursor, cards, put, take, settled, at } = await over(["open:1", "open:2", "open:3", "open:4"]);
  cursor.move(1);
  take("open:2");
  put("goal:2", -1);
  await settled();
  assert.equal(at(), "open:3");
  cards.get("open:3").node.top = -0.5;
  cursor.settle();
  assert.equal(at(), "open:3");
  cursor.move(1);
  assert.equal(at(), "open:1");
});

test("on the board, the next card of the column takes over before any of another", async () => {
  const { cursor, take, settled, at } = await over(["needs-you:1", "needs-you:2", "to-check:3"], { columns: true });
  cursor.move(1);
  take("needs-you:2");
  await settled();
  assert.equal(at(), "needs-you:1");
  take("needs-you:1");
  await settled();
  assert.equal(at(), "to-check:3");
});

test("it does what its card offers, and goes on at once from a card that leaves its place", async () => {
  const { cursor, put, settled, at } = await over([]);
  const done = [];
  const acts = (id) => ({ open: () => done.push(`open ${id}`), done: () => done.push(`done ${id}`), goal: undefined });
  for (const id of [1, 2]) put(`open:${id}`, id, acts(id));
  await settled();
  assert.equal(cursor.can(), "open done");
  assert.equal(cursor.run("goal"), false);
  assert.equal(cursor.run("open"), true);
  assert.equal(at(), "open:1");
  assert.equal(cursor.run("done"), true);
  assert.equal(at(), "open:2");
  assert.equal(cursor.run("done"), true);
  assert.equal(at(), "open:1", "the last card has only the ones before it");
  assert.deepEqual(done, ["open 1", "done 1", "done 2"]);
});

test("it goes to a job that comes back, unless it takes too long or the user moves on", async () => {
  const { cursor, page, put, take, settled, at } = await over(["goal:1", "goal:2"]);
  cursor.move(1);
  cursor.goTo(ref(3));
  await settled();
  assert.equal(at(), "goal:2");
  put("quick:3", 5);
  await settled();
  assert.equal(at(), "quick:3");
  assert.equal(page.shown.at(-1), "quick:3 near");
  cursor.goTo(ref(4));
  cursor.move(-1);
  put("quick:4", 6);
  await settled();
  assert.equal(at(), "goal:2");
  take("quick:4");
  cursor.goTo(ref(4));
  page.pass(5_000);
  put("quick:4", 6);
  await settled();
  assert.equal(at(), "goal:2");
});

test("another view keeps the cursor on its job, and starts at its first card when the user has not moved it", async () => {
  const { cursor, put, take, settled, at } = await over(["goal:1", "goal:2"]);
  const turn = async (names, gone) => {
    cursor.keepJob();
    gone.forEach(take);
    names.forEach((name, index) => put(name, index));
    await settled();
  };
  await turn(["w1:2", "w1:1"], ["goal:1", "goal:2"]);
  assert.equal(at(), "w1:2");
  cursor.move(1);
  await turn(["needs-you:3", "to-check:1"], ["w1:1", "w1:2"]);
  assert.equal(at(), "to-check:1");
});

test("from the detail view, it goes on from the job there, whose card may be gone by then", async () => {
  const { cursor, take, settled } = await over(["goal:1", "goal:2", "goal:3"]);
  assert.equal(cursor.moveFrom(ref(1), 1).id, 2);
  assert.equal(cursor.moveFrom(ref(2), -1).id, 1);
  assert.equal(cursor.moveFrom(ref(1), -1), null);
  cursor.moveFrom(ref(1), 1);
  take("goal:2");
  await settled();
  assert.equal(cursor.moveFrom(ref(2), 1).id, 3);
});

test("those who listen are told when the cursor moves, and when its card is drawn again", async () => {
  const { cursor, page } = await over(["goal:1", "goal:2"]);
  let told = 0;
  const stop = cursor.subscribe(() => (told += 1));
  cursor.move(1);
  assert.equal(told, 1);
  assert.deepEqual([cursor.isOn(ref(2), "goal"), cursor.isOn(ref(2), "quick"), cursor.isOn(ref(1), "goal")], [true, false, false]);
  cursor.changed(ref(1), "goal");
  assert.equal(told, 1);
  const scrolled = page.shown.length;
  cursor.changed(ref(2), "goal");
  assert.equal(told, 2);
  assert.equal(page.shown.length, scrolled, "the page stays where the user has it");
  stop();
  cursor.move(-1);
  assert.equal(told, 2);
});

test("voice selects a unique workspace and number together and subsequent movement starts there", async () => {
  const { cursor, cards, at } = await over(["a:1", "a:2", "a:3", "b:2"]);
  cards.get("b:2").card.workspaceId = "w2";
  assert.equal(cursor.pickJob(2), null);
  assert.equal(cursor.pickJob(9), null);
  assert.equal(at(), "a:1");
  assert.equal(cursor.pickJob(3).id, 3);
  assert.equal(cursor.pickJob("current").id, 3);
  assert.equal(cursor.moveFrom(ref(3), -1).id, 2);
  assert.equal(at(), "a:2");
  assert.equal(cursor.pickJob("first").id, 1);
});
