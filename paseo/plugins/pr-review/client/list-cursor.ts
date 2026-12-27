import { useContext, useLayoutEffect, useRef, useState } from "react";
import type { FlatList, View } from "react-native";
import type { PrSummary } from "../shared/contracts";
import { prKey } from "../shared/hosts";
import { InFront } from "./front";
import { isViewing, useLastViewed, type Section } from "./last-viewed";
import { placeInView, scrollViewBy } from "./web";

/** Where in the view the cursor's row goes when the list scrolls to it: this far down, of its height. */
const CURSOR_AT = 0.4;
/** Enough rows to fill the view. */
const VIEW_ROWS = 10;
/** How often, and how many times, the list tries again to show a row it cannot place yet. */
const RETRY_MS = 80;
const RETRIES = 3;

type Row = { key: string; section: Section; pr: PrSummary };
/** The row the cursor is on, and the place that row had, for once it is gone. No key while nothing has moved the cursor from the top. */
type Cursor = { key: string | null; index: number };

/**
 * The list's cursor, which J and K move from one pull request to the next, scrolling the list along.
 * `items` is all the list shows, and `rows` the pull requests among it.
 *
 * Back from a pull request, the cursor is on it: the one opened, or the one a stack step went to.
 * Its row is in view as well, as if the user had never left the list. The list does not follow a
 * pull request that has gone to another section since, as it does once the user has reviewed it,
 * away from the ones still to review. Opened from anywhere else, the list stays at the top.
 */
export function useListCursor<Item extends { key: string }, PrRow extends Item & Row>(items: Item[], rows: PrRow[]) {
  const inFront = useContext(InFront);
  const listRef = useRef<FlatList<Item>>(null);
  /** Goes on the row with the cursor. */
  const rowRef = useRef<View>(null);

  const viewed = useLastViewed();
  // What was viewed before the list was opened from elsewhere, as from a chat, moves only the cursor.
  const [before] = useState(() => (isViewing() ? null : viewed));
  const indexOfViewed = viewed ? rows.findIndex(({ pr }) => prKey(pr) === viewed.key) : -1;
  const keyToShow = () => {
    const row = rows[indexOfViewed];
    return row && viewed && viewed !== before && (viewed.section ?? row.section) === row.section ? row.key : null;
  };

  // The list is in the order of the last change, so a pull request can move each time it is read
  // again. The cursor moves along.
  const at = (index: number): Cursor => ({ key: rows[index]?.key ?? null, index });
  const placeOf = ({ key, index }: Cursor) => {
    const found = rows.findIndex((row) => row.key === key);
    return found < 0 ? Math.min(index, rows.length - 1) : found;
  };
  const [cursor, setCursor] = useState<Cursor>(() => (indexOfViewed < 0 ? { key: null, index: 0 } : at(indexOfViewed)));
  const current = rows[placeOf(cursor)] ?? null;
  // A row has a place only once it is drawn, so a list that opens on one draws all down to it at once.
  const [firstRows] = useState(() => {
    const key = keyToShow();
    return VIEW_ROWS + (key ? items.findIndex((item) => item.key === key) : 0);
  });

  // The key of the row to bring into view, once the list is in front with the cursor there.
  const toShow = useRef<string | null>(null);
  const triesLeft = useRef(0);
  const [tries, setTries] = useState(0);
  // The key of the row the user pressed to open what they viewed. It was in view, so the list stays as it was.
  const pressed = useRef<string | null>(null);
  // Once per pull request viewed, so J and K move freely afterwards. It waits for the list to load,
  // and lets a pull request that is not in the list go.
  const placed = useRef<typeof viewed>(null);
  useLayoutEffect(() => {
    if (!viewed || placed.current === viewed || rows.length === 0) return;
    placed.current = viewed;
    const key = keyToShow();
    toShow.current = key === pressed.current ? null : key;
    triesLeft.current = RETRIES;
    pressed.current = null;
    if (indexOfViewed >= 0 && rows[indexOfViewed].key !== cursor.key) setCursor(at(indexOfViewed));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rest comes from these two
  }, [viewed, rows]);

  const missed = useRef(false);
  /** Brings the cursor's row into view in one go, unless it is there. False when it has no place yet. */
  const show = (index: number): boolean => {
    const scroller = listRef.current?.getScrollableNode();
    const place = placeInView(scroller, rowRef.current);
    if (place) {
      const { top, bottom, height } = place;
      if (height > 0 && (top < 0 || bottom > height)) scrollViewBy(scroller, top - CURSOR_AT * (height - (bottom - top)));
      return height > 0;
    }
    // Off the web, or far from what is drawn, the list goes by its own measure.
    missed.current = false;
    listRef.current?.scrollToIndex({ index, viewPosition: CURSOR_AT, animated: false });
    return !missed.current;
  };

  const movedByKey = useRef(false);
  useLayoutEffect(() => {
    if (!current || !inFront) return;
    const index = items.indexOf(current);
    if (movedByKey.current) {
      movedByKey.current = false;
      listRef.current?.scrollToIndex({ index, viewPosition: CURSOR_AT, animated: true });
    } else if (toShow.current === current.key) {
      if (show(index) || triesLeft.current === 0) {
        toShow.current = null;
        return;
      }
      triesLeft.current -= 1;
      const timer = setTimeout(() => setTries((count) => count + 1), RETRY_MS);
      return () => clearTimeout(timer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `current` comes from the first two, and `show` is as good from any draw
  }, [cursor, items, inFront, tries]);

  return {
    current,
    /** The user presses a row to open it. */
    press(row: PrRow) {
      pressed.current = row.key;
      setCursor(at(rows.indexOf(row)));
    },
    move(step: number) {
      movedByKey.current = true;
      toShow.current = null;
      setCursor((value) => at(Math.max(0, Math.min(rows.length - 1, placeOf(value) + step))));
    },
    rowRef,
    /** For the FlatList. */
    listProps: {
      ref: listRef,
      initialNumToRender: firstRows,
      // A row that has not been drawn yet has no place: scroll near it.
      onScrollToIndexFailed: ({ index, averageItemLength }: { index: number; averageItemLength: number }) => {
        missed.current = true;
        listRef.current?.scrollToOffset({ offset: Math.max(0, averageItemLength * index - 120), animated: toShow.current === null });
      },
    },
  };
}
