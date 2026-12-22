/**
 * The one browser call the board needs: whether the pointer is over a job's card. Outside the web,
 * where nothing hovers, it does nothing.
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
