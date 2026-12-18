/**
 * The few browser calls the diff needs to select lines with the mouse. Every export does nothing
 * outside the web, where the diff is used by tapping line numbers instead.
 */

import { Platform } from "react-native";

type Listener = () => void;

declare const document: { activeElement: { tagName?: string; isContentEditable?: boolean } | null } | undefined;

declare const window:
  | {
      addEventListener(type: "pointerup" | "pointercancel", listener: Listener): void;
      removeEventListener(type: "pointerup" | "pointercancel", listener: Listener): void;
      getSelection?: () => { removeAllRanges(): void } | null;
    }
  | undefined;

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
