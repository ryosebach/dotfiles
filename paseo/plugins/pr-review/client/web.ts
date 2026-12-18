/**
 * The few browser calls the diff needs: to select lines with the mouse, and to put a file of the
 * all-files list at the top. Every export does nothing outside the web, where the diff is used by
 * tapping line numbers instead, and the list finds a file by its own measure.
 */

import { Platform } from "react-native";

type Listener = () => void;

declare const document: { activeElement: { tagName?: string; isContentEditable?: boolean } | null } | undefined;

declare const performance: { now(): number } | undefined;

declare const window:
  | {
      addEventListener(type: "pointerup" | "pointercancel" | "keydown", listener: Listener): void;
      removeEventListener(type: "pointerup" | "pointercancel" | "keydown", listener: Listener): void;
      getSelection?: () => { removeAllRanges(): void } | null;
    }
  | undefined;

/** An element of the page, as far as scrolling to it goes. */
type Box = { getBoundingClientRect(): { top: number; bottom: number } };
/** The element a list scrolls in. */
type Scroller = Box & {
  scrollTop: number;
  clientHeight: number;
  addEventListener(type: string, listener: Listener, options?: { passive?: boolean }): void;
  removeEventListener(type: string, listener: Listener): void;
};

const isBox = (value: unknown): value is Box => typeof (value as Partial<Box> | null)?.getBoundingClientRect === "function";
const isScroller = (value: unknown): value is Scroller => isBox(value) && typeof (value as Partial<Scroller>).scrollTop === "number";

/** True on desktop and in the browser, where a mouse can hover and drag over the diff. */
export const pointerUi = Platform.OS === "web";

/** Calls `handler` once, the next time the pointer is released anywhere. Returns a cancel function. */
export function onNextPointerRelease(handler: Listener): () => void {
  if (!pointerUi || typeof window === "undefined") return () => {};
  const target = window;
  const cleanup = () => {
    target.removeEventListener("pointerup", listener);
    target.removeEventListener("pointercancel", listener);
  };
  const listener = () => {
    cleanup();
    handler();
  };
  target.addEventListener("pointerup", listener);
  target.addEventListener("pointercancel", listener);
  return cleanup;
}

/** Drops the text selection a drag over the diff may leave behind. */
export function clearTextSelection(): void {
  if (!pointerUi || typeof window === "undefined") return;
  window.getSelection?.()?.removeAllRanges();
}

/**
 * True while a text field has the focus, where the arrow keys move the caret and must not scroll
 * the diff. On native the keys do not reach the screen while one is typing, so it is false there.
 */
export function editingText(): boolean {
  if (!pointerUi || typeof document === "undefined") return false;
  const element = document.activeElement;
  if (!element) return false;
  return element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.isContentEditable === true;
}

/**
 * Where `element`, drawn inside `scroller`, is now: its top and bottom in pixels from the top of
 * the view, and the view's height. Null outside the web, or when either is not on the page.
 */
export function placeInView(scroller: unknown, element: unknown): { top: number; bottom: number; height: number } | null {
  if (!pointerUi || !isScroller(scroller) || !isBox(element)) return null;
  const view = scroller.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  return { top: box.top - view.top, bottom: box.bottom - view.top, height: scroller.clientHeight };
}

/** Scrolls `scroller` down by `delta` pixels, up when negative. How far it moved; null outside the web. */
export function scrollViewBy(scroller: unknown, delta: number): number | null {
  if (!pointerUi || !isScroller(scroller)) return null;
  const before = scroller.scrollTop;
  scroller.scrollTop = Math.max(0, before + delta);
  return scroller.scrollTop - before;
}

/**
 * Calls `handler` once, when the user starts to move the view: the wheel, a touch or a click in
 * `scroller`, or any key. Returns a cancel function.
 *
 * The key or click that started what the caller does may still be on its way: Paseo takes its
 * shortcuts as a key press comes in at the window, and the press comes back up to the window after
 * it has gone through the page. Only events that happen after this call count.
 */
export function onUserMove(scroller: unknown, handler: Listener): () => void {
  if (!pointerUi || !isScroller(scroller) || typeof window === "undefined") return () => {};
  const target = scroller;
  const page = window;
  const events = ["wheel", "touchstart", "pointerdown"];
  const since = typeof performance === "undefined" ? 0 : performance.now();
  const cleanup = () => {
    for (const type of events) target.removeEventListener(type, listener);
    page.removeEventListener("keydown", listener);
  };
  const listener = (event?: { timeStamp?: number }) => {
    if (typeof event?.timeStamp === "number" && event.timeStamp <= since) return;
    cleanup();
    handler();
  };
  for (const type of events) target.addEventListener(type, listener, { passive: true });
  page.addEventListener("keydown", listener);
  return cleanup;
}
