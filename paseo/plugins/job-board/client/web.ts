/**
 * The browser calls the board needs: whether the pointer is over a job's card, and room for the
 * job's detail view on a wide window. Outside the web, where nothing hovers and the view is a
 * sheet, they do nothing.
 */

import { Platform } from "react-native";

type Listener = () => void;
type EventNode = {
  addEventListener(type: "pointerenter" | "pointerleave", listener: Listener): void;
  removeEventListener(type: "pointerenter" | "pointerleave", listener: Listener): void;
};

const isEventNode = (value: unknown): value is EventNode =>
  typeof (value as Partial<EventNode> | null)?.addEventListener === "function" &&
  typeof (value as Partial<EventNode> | null)?.removeEventListener === "function";

/**
 * Calls `onEnter` when the pointer comes onto `node`, and `onLeave` when it leaves it. Moving onto
 * what is inside it does not count as leaving. A Pressable's own hover does: it is told the pointer
 * left as soon as the pointer moves onto a Pressable inside it, such as a link in a card. Returns a
 * cancel function.
 */
export function watchHover(node: unknown, onEnter: Listener, onLeave: Listener): () => void {
  if (Platform.OS !== "web" || !isEventNode(node)) return () => {};
  const target = node;
  target.addEventListener("pointerenter", onEnter);
  target.addEventListener("pointerleave", onLeave);
  return () => {
    target.removeEventListener("pointerenter", onEnter);
    target.removeEventListener("pointerleave", onLeave);
  };
}

/** An element of the page, as far as finding the dialog around it goes. */
type Element = { closest?: (selector: string) => { style: { maxWidth: string } } | null };

/**
 * Lets the dialog around `node` grow to `maxWidth` pixels, still no wider than the window allows.
 * Paseo draws a plugin's dialog at most 520 pixels wide on a wide window, and its Modal takes no
 * width from the plugin; the dialog is the element with the modal dialog role around `node`. Where
 * Paseo draws it otherwise, nothing is found and the dialog keeps its width. Returns a function that
 * gives the dialog its width back.
 */
export function widenDialog(node: unknown, maxWidth: number): () => void {
  if (Platform.OS !== "web") return () => {};
  const dialog = (node as Element | null)?.closest?.('[role="dialog"][aria-modal="true"]');
  if (!dialog) return () => {};
  const previous = dialog.style.maxWidth;
  dialog.style.maxWidth = `${maxWidth}px`;
  return () => {
    dialog.style.maxWidth = previous;
  };
}
