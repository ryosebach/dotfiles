/** Where the card of a link goes. This module only calculates, so that it can run without a page. */

import type { PageRect } from "./web";

const WIDTH = 380;
/** A card with lines of code is wider, where the chat is. */
const CODE_WIDTH = 600;
/** About how tall a card is. */
const HEIGHT = 220;
const CODE_HEIGHT = 340;
/** Space between a link and its card, and between a card and the edge of what the chat shows. */
const GAP = 6;
/** The part of its height a card makes do with rather than have something drawn over it. */
const LEAST = 0.75;

/** The place of a card in the item it is drawn in, which takes no height: `top` under a link, `bottom` over it. */
export type Place = { width: number; maxHeight: number; left: number; top?: number; bottom?: number };

/**
 * Places the card of `link` in `item`, which sits at the end of the chat's messages, all as they are
 * on the page. `view` is what the chat shows.
 *
 * The card goes over the link when there is room for it, and under it otherwise. The turn's status row
 * comes after the item, and is drawn over a card that reaches it; such a card goes over the link too,
 * when it fits there with a little less height. It is never taller than the room there is: a card that
 * reaches past what the chat shows can make the chat longer, and Paseo then scrolls to the new end,
 * which takes the card away.
 */
export function placeOf(link: PageRect, item: PageRect, view: PageRect, code: boolean): Place {
  const height = code ? CODE_HEIGHT : HEIGHT;
  const over = link.top - view.top - 2 * GAP;
  const under = view.bottom - link.bottom - 2 * GAP;
  const covered = link.bottom + GAP + height > item.top;
  const room = item.right - item.left;
  const width = Math.min(code ? CODE_WIDTH : WIDTH, room);
  const left = Math.max(0, Math.min(link.left - item.left, room - width));
  return over >= (covered ? height * LEAST : height) || over >= under
    ? { width, left, maxHeight: over, bottom: item.top - link.top + GAP }
    : { width, left, maxHeight: under, top: link.bottom - item.top + GAP };
}
