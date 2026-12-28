import { createContext, useContext, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { Cursor, type Acts } from "./cursor";
import type { JobRef } from "./today-data";
import { browserPage, onWeb, watchFocus } from "./web";

/** The cursor of the page around a card. Null where there is none: on a board's panel, and off the web. */
export const CursorContext = createContext<Cursor | null>(null);

/** A page's own cursor, for as long as the page is there. */
export function usePageCursor(): Cursor | null {
  const [cursor] = useState(() => (onWeb ? new Cursor(browserPage) : null));
  return cursor;
}

/** Where a card stands on a page with a cursor: its job's workspace, and what it stands in (`Card`). */
export type Spot = { workspaceId: string; group: string };

const NEVER = () => () => {};

/** Whether the page's cursor is on a job's card. True on a page without one, where every card is as good. */
export function useIsCurrent(job: JobRef, group: string): boolean {
  const cursor = useContext(CursorContext);
  return useSyncExternalStore(cursor?.subscribe ?? NEVER, () => cursor?.isOn(job, group) ?? true);
}

/**
 * Puts a card under the page's cursor, with what the keys can do with it now. The cursor also comes
 * to a card the user presses something in, or goes into with Tab. True while the cursor is on it.
 */
export function useCard(box: RefObject<unknown>, id: number, spot: Spot | undefined, acts: Acts): boolean {
  const cursor = useContext(CursorContext);
  const latest = useRef(acts);
  latest.current = acts;
  const workspaceId = spot?.workspaceId ?? "";
  const group = spot?.group ?? "";
  const under = spot === undefined ? null : cursor;
  useLayoutEffect(() => {
    if (!under) return;
    const card = { workspaceId, id, group, node: () => box.current, acts: () => latest.current };
    const remove = under.add(card);
    const unwatch = watchFocus(box.current, () => under.put(card));
    return () => {
      unwatch();
      remove();
    };
  }, [under, workspaceId, id, group, box]);
  const on = useSyncExternalStore(under?.subscribe ?? NEVER, () => under?.isOn({ workspaceId, id }, group) ?? false);
  // Every time the card is drawn: only it knows what it offers now, and where it is.
  useLayoutEffect(() => {
    if (on) under?.changed({ workspaceId, id }, group);
  });
  return on;
}
