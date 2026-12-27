// The list's cursor, and what the list does as the user comes back to it from a pull request: its row
// is in view, as if they had never left. The hook is the plugin's own, run by helpers/screens.mjs, on
// a list of rows that are all 60 high, in a view of ten.
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { loadOnAPhone, open, provide } from "./helpers/screens.mjs";

const { InFront, useIsInFront } = await import("../client/front.ts");
const lastViewed = await import("../client/last-viewed.ts");
const { useListCursor } = await import("../client/list-cursor.ts");

const ROW = 60;
const VIEW = 600;
/** How far the list is scrolled with an item where the list puts it: 40% down the view. */
const scrolledTo = (item) => item * ROW - 0.4 * (VIEW - ROW);
const ref = (number) => ({ host: "github.com", owner: "example", repo: "app", number });
/** What the daemon gives for the list, from the numbers in each section. */
const listOf = (sections) => ({ reviewRequested: [], reviewedByMe: [], mine: [], ...Object.fromEntries(Object.entries(sections).map(([section, numbers]) => [section, numbers.map(ref)])) });
const numbers = (from, to) => Array.from({ length: to - from + 1 }, (_, at) => from + at);
/** The items list-screen.tsx makes of it: each section's title, and its pull requests. */
const itemsOf = (list) => lastViewed.SECTIONS.flatMap((section) => [{ key: `h:${section}` }, ...list[section].map((pr) => ({ key: `${section}:${pr.number}`, section, pr }))]);

/** Stands in for the app's list. `drawn` is how many items it has drawn so far, from the top. */
class List {
  scrolled = 0;
  drawn = 0;
  shown = true;
  /** What it was asked to do, for what goes by the app's list rather than by the page. */
  asked = [];
  /** The pull request with the cursor, at each draw. */
  cursors = [];
  constructor(data) {
    this.read(data);
    const list = this;
    this.scroller = {
      get scrollTop() {
        return list.scrolled;
      },
      set scrollTop(to) {
        list.scrolled = Math.min(to, Math.max(0, list.drawn * ROW - VIEW));
      },
      get clientHeight() {
        return list.shown ? VIEW : 0;
      },
      getBoundingClientRect: () => ({ top: 100, bottom: 100 + VIEW }),
    };
  }
  read(data) {
    this.items = data ? itemsOf(data) : [];
    this.rows = this.items.filter((item) => item.pr);
  }
  getScrollableNode() {
    return this.scroller;
  }
  scrollToIndex({ index, viewPosition, animated }) {
    this.asked.push(`${this.items[index].key}${animated ? "" : " at once"}`);
    if (index >= this.drawn) this.onFailed({ index, averageItemLength: this.drawn === 0 ? 0 : ROW });
    else this.scroller.scrollTop = Math.max(0, index * ROW - viewPosition * (VIEW - ROW));
  }
  scrollToOffset({ offset, animated }) {
    this.asked.push(`near ${offset}${animated ? "" : " at once"}`);
    this.scroller.scrollTop = offset;
  }
  /** What the screen does with the hook, and React with what the screen draws. */
  hooks = (use) => () => {
    provide(InFront, useIsInFront());
    const cursor = use(this.items, this.rows);
    if (this.items.length > 0) this.drawn ||= cursor.listProps.initialNumToRender;
    this.onFailed = cursor.listProps.onScrollToIndexFailed;
    cursor.listProps.ref.current = this.items.length > 0 ? this : null;
    this.cursors.push(cursor.current?.pr.number ?? null);
    const at = this.items.indexOf(cursor.current);
    cursor.rowRef.current = at < 0 || at >= this.drawn ? null : { getBoundingClientRect: () => ({ top: 100 + at * ROW - this.scrolled, bottom: 100 + (at + 1) * ROW - this.scrolled }) };
    return cursor;
  };
}

const closing = [];
/** Opens the list on the screen. Gives the screen, and the list on it. */
const openList = (data, use = useListCursor) => {
  const list = new List(data);
  const screen = open(list.hooks(use));
  closing.push(() => screen.close());
  return { screen, list, on: () => screen.result.current?.pr.number ?? null };
};
/** The user is on a pull request's screen from here on. Gives what takes them off it. */
const view = (number, data) => {
  const leave = lastViewed.startViewing(ref(number), lastViewed.sectionOf(ref(number), data));
  let gone = false;
  const once = () => {
    if (!gone) leave();
    gone = true;
  };
  closing.push(once);
  return once;
};
/** Opens the list from a pull request's screen, as `B` does. */
const backFrom = (number, data, use) => {
  const leave = view(number, data);
  const opened = openList(data, use);
  leave();
  return opened;
};

/** Lets time pass in steps, as a try to show a row may start the wait for the next one. */
const pass = (ms) => {
  for (let at = 0; at < ms; at += 40) mock.timers.tick(40);
};

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  // The first screen after a load waits to hear that it is in front; the ones here come later.
  open(() => useIsInFront()).close();
});
afterEach(() => {
  for (const close of closing.splice(0)) close();
  mock.timers.reset();
  // Each test starts on a pull request it does not use.
  lastViewed.startViewing(ref(999), null)();
});

const DATA = listOf({ reviewRequested: numbers(1, 30), reviewedByMe: numbers(31, 40) });

test("back from a pull request, the list opens on it, with its row in view from the first draw", () => {
  const { screen, list } = backFrom(20, DATA);
  assert.deepEqual(new Set(list.cursors), new Set([20]));
  assert.equal(screen.result.listProps.initialNumToRender, 30, "all down to the row is drawn, and a view more");
  assert.equal(list.scrolled, scrolledTo(20));
  assert.deepEqual(list.asked, [], "it is there at once, rather than scrolling there");
});

test("a list with the row in view already is not moved", () => {
  for (const number of [1, 9]) {
    const { list, on } = backFrom(number, DATA);
    assert.deepEqual({ on: on(), scrolled: list.scrolled, asked: list.asked }, { on: number, scrolled: 0, asked: [] });
  }
  assert.equal(backFrom(10, DATA).list.scrolled, scrolledTo(10), "a row below the view is brought in");
});

test("it opens on a pull request of any section", () => {
  const { list, on } = backFrom(36, DATA);
  assert.equal(on(), 36);
  assert.equal(list.scrolled, scrolledTo(37), "after two titles");
});

test("a list does not go after a pull request that has gone to another section", () => {
  const leave = view(20, DATA);
  const reviewed = listOf({ reviewRequested: numbers(1, 30).filter((number) => number !== 20), reviewedByMe: [20, ...numbers(31, 40)] });
  const { screen, list, on } = openList(reviewed);
  leave();
  assert.deepEqual({ on: on(), scrolled: list.scrolled, asked: list.asked }, { on: 20, scrolled: 0, asked: [] });
  assert.equal(screen.result.listProps.initialNumToRender, 10);

  // Opened from there, it is where the user saw it.
  assert.equal(backFrom(20, reviewed).list.scrolled, scrolledTo(31));

  // The other way: the author asks for another review.
  const back = view(36, DATA);
  const again = openList(listOf({ reviewRequested: [...numbers(1, 30), 36], reviewedByMe: numbers(31, 35) }));
  back();
  assert.deepEqual({ on: again.on(), scrolled: again.list.scrolled }, { on: 36, scrolled: 0 });
});

test("a pull request opened before there was a list is shown wherever it is", () => {
  const leave = view(36, undefined);
  const { list, on } = openList(DATA);
  leave();
  assert.deepEqual({ on: on(), scrolled: list.scrolled }, { on: 36, scrolled: scrolledTo(37) });
});

test("opened from elsewhere, the list stays at the top, and the cursor is on the one viewed last", () => {
  view(20, DATA)();
  const { screen, list, on } = openList(DATA);
  assert.deepEqual({ on: on(), scrolled: list.scrolled, asked: list.asked }, { on: 20, scrolled: 0, asked: [] });
  assert.equal(screen.result.listProps.initialNumToRender, 10);
  list.drawn = 30;
  screen.result.move(1);
  assert.deepEqual({ on: on(), scrolled: list.scrolled, asked: list.asked }, { on: 21, scrolled: scrolledTo(21), asked: ["reviewRequested:21"] });
});

test("back on a pull request from another, the list opens on that one", () => {
  const leave = view(20, DATA);
  const other = view(77, DATA);
  leave();
  const again = view(20, DATA);
  other();
  const { list, on } = openList(DATA);
  again();
  assert.deepEqual({ on: on(), scrolled: list.scrolled }, { on: 20, scrolled: scrolledTo(20) });
});

test("a pull request that is not in the list leaves it alone", () => {
  const { list, on } = backFrom(77, DATA);
  assert.deepEqual({ on: on(), scrolled: list.scrolled, asked: list.asked }, { on: 1, scrolled: 0, asked: [] });
  const empty = backFrom(20, listOf({}));
  assert.equal(empty.on(), null);
  empty.screen.result.move(1);
  assert.equal(empty.on(), null);
});

test("J and K move the cursor from section to section, to the ends, and scroll the list along", () => {
  const { screen, list, on } = openList(listOf({ reviewRequested: [1, 2], reviewedByMe: [3] }));
  list.drawn = 10;
  const to = [];
  for (const step of [1, 1, 1, -1, -1, -1]) {
    screen.result.move(step);
    to.push(on());
  }
  assert.deepEqual(to, [2, 3, 3, 2, 1, 1]);
  assert.deepEqual(list.asked, ["reviewRequested:2", "reviewedByMe:3", "reviewedByMe:3", "reviewRequested:2", "reviewRequested:1", "reviewRequested:1"]);

  // No press at an end is left over for the next time the list is read.
  list.asked = [];
  list.read(listOf({ reviewRequested: [1, 2, 4], reviewedByMe: [3] }));
  assert.equal(on(), 1);
  for (let press = 0; press < 5; press += 1) screen.result.move(1);
  list.asked = [];
  list.read(listOf({ reviewRequested: [1, 2, 4], reviewedByMe: [3, 5] }));
  assert.equal(on(), 3, "the last one then, not the last one now");
  assert.deepEqual(list.asked, []);
});

test("J to a row that is not drawn yet scrolls near it", () => {
  const { screen, list } = openList(DATA);
  for (let press = 0; press < 12; press += 1) screen.result.move(1);
  assert.deepEqual(list.asked.slice(-2), ["reviewRequested:13", `near ${13 * ROW - 120}`]);
});

test("the list behind stays as the user left it, and is where they pressed", async () => {
  const { screen, list, on } = openList(DATA);
  list.drawn = 41;
  // The row they press is only half in view.
  list.scrolled = 20 * ROW + 30;
  screen.result.press(list.rows[19]);
  const leave = view(20, DATA);
  await screen.put("behind");
  // On to the app's settings, and back over both.
  leave();
  view(20, DATA)();
  await screen.put("in front");
  assert.deepEqual({ on: on(), scrolled: list.scrolled, asked: list.asked }, { on: 20, scrolled: 20 * ROW + 30, asked: [] });
});

test("pressing the one viewed last puts the cursor back on it", () => {
  view(20, DATA)();
  const { screen, list, on } = openList(DATA);
  screen.result.move(1);
  assert.equal(on(), 21);
  screen.result.press(list.rows[19]);
  assert.equal(on(), 20);
});

test("the list behind goes to the one a stack step went to, once it is in front", async () => {
  const { screen, list, on } = openList(DATA);
  list.drawn = 41;
  screen.result.press(list.rows[11]);
  view(12, DATA);
  await screen.put("behind");
  list.shown = false;
  view(25, DATA);
  assert.equal(list.cursors.at(-1), 25, "it hears of it");
  pass(1000);
  assert.deepEqual({ scrolled: list.scrolled, asked: list.asked }, { scrolled: 0, asked: [] }, "nothing moves behind");
  // Paseo says it is in front before the page gives it a height.
  await screen.put("in front");
  list.shown = true;
  pass(80);
  assert.equal(list.scrolled, scrolledTo(25));

  // From there back to the one pressed at first, which is above the view by now.
  view(12, DATA);
  await screen.put("behind");
  await screen.put("in front");
  assert.equal(list.scrolled, scrolledTo(12));

  // Only once: the user goes on from there.
  list.scrolled = 0;
  await screen.put("behind");
  await screen.put("in front");
  list.read(DATA);
  assert.deepEqual({ on: on(), scrolled: list.scrolled, asked: list.asked }, { on: 12, scrolled: 0, asked: [] });
});

test("a list that loads after it opened shows the row once that is drawn", () => {
  const { screen, list, on } = backFrom(20, undefined);
  assert.equal(on(), null);
  list.read(DATA);
  assert.equal(on(), 20);
  assert.equal(list.drawn, 10);
  assert.deepEqual(list.asked, ["reviewRequested:20 at once", `near ${20 * ROW - 120} at once`], "near it, until it has a place");
  pass(80);
  assert.equal(list.asked.length, 4);
  list.drawn = 30;
  pass(80);
  assert.equal(list.scrolled, scrolledTo(20));
  pass(1000);
  assert.equal(list.asked.length, 4, "it is done");
  assert.equal(screen.result.listProps.initialNumToRender, 10);
});

test("a row that gets no place is given up after a few tries", () => {
  const { list, on } = backFrom(20, undefined);
  list.read(DATA);
  assert.equal(on(), 20);
  pass(1000);
  assert.equal(list.asked.filter((each) => each.startsWith("reviewRequested:20")).length, 4);

  const { screen, list: closed, on: closedOn } = backFrom(20, undefined);
  closed.read(DATA);
  assert.equal(closedOn(), 20);
  screen.close();
  pass(1000);
  assert.equal(closed.asked.length, 2, "nor is it tried in a list that is closed");
});

test("J takes over from a row that is still to be shown", () => {
  const { screen, list, on } = backFrom(20, undefined);
  list.read(DATA);
  assert.equal(on(), 20);
  list.asked = [];
  screen.result.move(1);
  list.drawn = 30;
  pass(80);
  screen.result.move(-1);
  assert.deepEqual(list.asked, ["reviewRequested:21", `near ${21 * ROW - 120}`, "reviewRequested:20"]);
});

test("the cursor keeps to its pull request as the order changes", () => {
  const { list, on } = backFrom(20, DATA);
  const { scrolled } = list;
  // 25 had the last change, and then the one the user is on.
  list.read(listOf({ reviewRequested: [25, ...numbers(1, 24), ...numbers(26, 30)] }));
  assert.equal(on(), 20);
  list.read(listOf({ reviewRequested: [20, 25, ...numbers(1, 19), ...numbers(21, 24), ...numbers(26, 30)] }));
  assert.equal(on(), 20);
  assert.deepEqual({ scrolled: list.scrolled, asked: list.asked }, { scrolled, asked: [] }, "the list itself is not moved by what it reads");
});

test("once its pull request is gone, the cursor is on the one in its place, or on the last", () => {
  const { screen, list, on } = openList(listOf({ reviewRequested: [1, 2, 3] }));
  screen.result.move(1);
  list.read(listOf({ reviewRequested: [1, 3] }));
  assert.equal(on(), 3);
  list.read(listOf({ reviewRequested: [1] }));
  assert.equal(on(), 1);
  screen.result.move(1);
  assert.equal(on(), 1);
});

test("a cursor the user has not moved stays on the first row", () => {
  const { screen, list, on } = openList(listOf({ reviewRequested: [1, 2, 3] }));
  list.read(listOf({ reviewRequested: [3, 1, 2] }));
  assert.equal(on(), 3);
  screen.result.move(1);
  assert.equal(on(), 1);
});

test("on a phone, the list goes by its own measure, and stays where the user pressed", async () => {
  const phone = await loadOnAPhone("list-cursor.ts");
  const { list, on } = backFrom(20, undefined, phone.useListCursor);
  list.read(DATA);
  assert.equal(on(), 20);
  list.drawn = 30;
  pass(80);
  assert.equal(list.scrolled, scrolledTo(20));
  pass(1000);
  assert.deepEqual(list.asked, ["reviewRequested:20 at once", `near ${20 * ROW - 120} at once`, "reviewRequested:20 at once"]);

  const other = openList(DATA, phone.useListCursor);
  other.list.scrolled = 120;
  other.screen.result.press(other.list.rows[4]);
  view(5, DATA);
  await other.screen.put("behind");
  await other.screen.put("in front");
  assert.deepEqual({ scrolled: other.list.scrolled, asked: other.list.asked }, { scrolled: 120, asked: [] });
});
