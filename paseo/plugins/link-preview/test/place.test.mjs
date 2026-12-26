// Where a card goes: over its link or under it, within what the chat shows, clear of what is drawn over it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { placeOf } from "../client/place.ts";

/** What the chat shows in a window 900 high. Its messages are from 400 to 1200 across. */
const view = { top: 72, bottom: 768, left: 320, right: 1300 };
const linkAt = (top, left = 500) => ({ top, bottom: top + 18, left, right: left + 60 });
/** The item cards are drawn in, at the end of the messages. It takes no height. */
const itemAt = (top) => ({ top, bottom: top, left: 400, right: 1200 });
/** The end of the messages is far below: nothing is drawn over a card there. */
const far = itemAt(1500);

const isOver = (place) => place.bottom !== undefined && place.top === undefined;

test("a card goes over its link when there is room for it, and under it otherwise", () => {
  assert.deepEqual(placeOf(linkAt(500), far, view, false), { width: 380, left: 100, maxHeight: 416, bottom: 1006 });
  assert.deepEqual(placeOf(linkAt(200), far, view, false), { width: 380, left: 100, maxHeight: 538, top: -1276 });
  // 220 over the link: enough for a card, but not for one with code.
  assert.equal(isOver(placeOf(linkAt(304), far, view, false)), true);
  assert.equal(isOver(placeOf(linkAt(303), far, view, false)), false);
  assert.equal(isOver(placeOf(linkAt(304), far, view, true)), false);
  assert.equal(isOver(placeOf(linkAt(424), far, view, true)), true);
});

test("a card that would reach the status row makes do with less height over its link", () => {
  assert.equal(isOver(placeOf(linkAt(360), far, view, true)), false);
  assert.deepEqual(placeOf(linkAt(360), itemAt(400), view, true), { width: 600, left: 100, maxHeight: 276, bottom: 46 });
  assert.equal(isOver(placeOf(linkAt(330), itemAt(400), view, true)), false, "less than three quarters of its height");
});

test("without room on either side a card goes to the roomier one", () => {
  const small = { ...view, bottom: 508 };
  assert.deepEqual(placeOf(linkAt(303), itemAt(400), small, true), { width: 600, left: 100, maxHeight: 219, bottom: 103 });
  assert.deepEqual(placeOf(linkAt(180), itemAt(400), small, true), { width: 600, left: 100, maxHeight: 298, top: -196 });
});

test("a card stays within what the chat shows, and off its link", () => {
  for (const bottom of [288, 508, 768])
    for (let top = view.top; top + 18 <= bottom; top += 7)
      for (const end of [top + 18, bottom - 40, 3000])
        for (const code of [false, true]) {
          const link = linkAt(top);
          const place = placeOf(link, itemAt(end), { ...view, bottom }, code);
          const [from, to] = isOver(place) ? [end - place.bottom - place.maxHeight, end - place.bottom] : [end + place.top, end + place.top + place.maxHeight];
          const at = `link at ${top}, messages end at ${end}, chat ends at ${bottom}: ${from} to ${to}`;
          assert.ok(from > view.top && to < bottom, at);
          assert.ok(to < link.top || from > link.bottom, at);
        }
});

test("a card is no wider than the messages, and ends where they do", () => {
  const across = (left, item = far) => {
    const place = placeOf(linkAt(500, left), item, view, true);
    return [place.left, place.width];
  };
  assert.deepEqual(across(400), [0, 600]);
  assert.deepEqual(across(1150), [200, 600]);
  assert.deepEqual(across(700, { ...far, right: 750 }), [0, 350]);
});
