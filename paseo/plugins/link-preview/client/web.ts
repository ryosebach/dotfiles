/**
 * The few browser calls a card needs: finding the chat a card sits in, watching its links, keeping
 * the card while the pointer is on it, and hiding Paseo's own tooltip meanwhile. Every export does
 * nothing outside the web, where there is no pointer to rest on a link.
 */

import { Platform } from "react-native";

type Listener = () => void;

// This plugin typechecks without the DOM library. Declare only what this module uses.
declare const window:
  | {
      getComputedStyle?: (element: unknown) => { overflowY?: string };
    }
  | undefined;

declare const location: { origin?: string } | undefined;

declare const document:
  | {
      head?: { appendChild(node: unknown): unknown } | null;
      createElement?: (tag: "style") => { textContent: string | null; remove(): void };
    }
  | undefined;

/** True on desktop and in the browser, where a pointer can rest on a link. */
export const pointerUi = Platform.OS === "web";

/** The origin the app itself is served from, whose links are the app's own; null outside the web. */
export function appOrigin(): string | null {
  if (!pointerUi || typeof location === "undefined" || typeof location.origin !== "string" || location.origin === "null") return null;
  return location.origin;
}

/** An element of the page, as far as finding where it is goes. */
type Box = { getBoundingClientRect(): { top: number; bottom: number; left: number; right: number } };
/** Something on the page that takes event listeners. */
type EventNode = {
  addEventListener(type: string, listener: Listener, options?: { passive?: boolean }): void;
  removeEventListener(type: string, listener: Listener): void;
};
/** An element of the page, as far as finding what it is in goes. */
type PageNode = { parentElement?: unknown; closest?: (selector: string) => unknown };
/** A link of the page, as far as watching it goes. */
type PageLink = Box & { href: string; contains(other: unknown): boolean };

const isBox = (value: unknown): value is Box => typeof (value as Partial<Box> | null)?.getBoundingClientRect === "function";
const isEventNode = (value: unknown): value is EventNode =>
  typeof (value as Partial<EventNode> | null)?.addEventListener === "function" && typeof (value as Partial<EventNode> | null)?.removeEventListener === "function";

/** Where something is on the page, in pixels from the top left of the window. */
export type PageRect = { top: number; bottom: number; left: number; right: number };

/** Where `node` is on the page now. Null outside the web, or when it is not on the page. */
export function rectOf(node: unknown): PageRect | null {
  if (!pointerUi || !isBox(node)) return null;
  const { top, bottom, left, right } = node.getBoundingClientRect();
  return { top, bottom, left, right };
}

/** The element `node` scrolls in: the nearest one above it that scrolls up and down. Null when there is none. */
export function scrollerAbove(node: unknown): unknown {
  if (!pointerUi || typeof window === "undefined" || typeof window.getComputedStyle !== "function") return null;
  let current = (node as PageNode | null)?.parentElement;
  for (let depth = 0; current && depth < 60; depth += 1) {
    const overflow = window.getComputedStyle(current).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && isBox(current) && isEventNode(current)) return current;
    current = (current as PageNode).parentElement;
  }
  return null;
}

/**
 * Watches the links inside `root` whose address `match` takes. `onEnter` is called when the pointer
 * comes onto one, with where the link is on the page, and `onLeave` when it leaves it; `onScroll`
 * when `root` scrolls. Returns a cancel function.
 */
export function watchLinks(
  root: unknown,
  handlers: { match: (href: string) => boolean; onEnter: (href: string, place: PageRect) => void; onLeave: () => void; onScroll: () => void },
): () => void {
  if (!pointerUi || !isEventNode(root)) return () => {};
  const target = root;
  let current: PageLink | null = null;
  const linkOf = (node: unknown): PageLink | null => {
    const found = (node as PageNode | null)?.closest?.("a[href]");
    return found && typeof (found as PageLink).href === "string" && isBox(found) ? (found as PageLink) : null;
  };
  const over = (event?: { target?: unknown }) => {
    const link = linkOf(event?.target);
    if (!link || link === current || !handlers.match(link.href)) return;
    current = link;
    const place = rectOf(link);
    if (place) handlers.onEnter(link.href, place);
  };
  const out = (event?: { target?: unknown; relatedTarget?: unknown }) => {
    if (!current || linkOf(event?.target) !== current || current.contains(event?.relatedTarget)) return;
    current = null;
    handlers.onLeave();
  };
  const scroll = () => {
    current = null;
    handlers.onScroll();
  };
  target.addEventListener("mouseover", over);
  target.addEventListener("mouseout", out);
  target.addEventListener("scroll", scroll, { passive: true });
  return () => {
    target.removeEventListener("mouseover", over);
    target.removeEventListener("mouseout", out);
    target.removeEventListener("scroll", scroll);
  };
}

/**
 * Calls `onEnter` when the pointer comes onto `node`, and `onLeave` when it leaves it. Moving onto
 * what is inside it does not count as leaving. A Pressable is told the pointer left it as soon as it
 * moves onto a Pressable inside, such as a button in a card. Listens to mouse events, as `watchLinks`
 * does: the pointer events of a move all come before its mouse events, so a pointer that jumps from
 * a link into its card would come onto the card first and leave the link after, and the card would go.
 * Returns a cancel function.
 */
export function watchHover(node: unknown, onEnter: Listener, onLeave: Listener): () => void {
  if (!pointerUi || !isEventNode(node)) return () => {};
  const target = node;
  target.addEventListener("mouseenter", onEnter);
  target.addEventListener("mouseleave", onLeave);
  return () => {
    target.removeEventListener("mouseenter", onEnter);
    target.removeEventListener("mouseleave", onLeave);
  };
}

/** The style that hides Paseo's tooltips, while any card asks for it. */
let hiding: { style: { remove(): void }; holders: number } | null = null;

/**
 * Hides the tooltips Paseo shows, such as the address it shows over a link whose text is not its
 * address, until the returned function is called. They have no mark of their own, so every element
 * with the tooltip role is hidden meanwhile.
 */
export function hideTooltips(): () => void {
  if (!pointerUi || typeof document === "undefined" || typeof document.createElement !== "function" || !document.head) return () => {};
  if (hiding) hiding.holders += 1;
  else {
    const style = document.createElement("style");
    style.textContent = '[role="tooltip"]{visibility:hidden !important}';
    document.head.appendChild(style);
    hiding = { style, holders: 1 };
  }
  let released = false;
  return () => {
    if (released || !hiding) return;
    released = true;
    hiding.holders -= 1;
    if (hiding.holders === 0) {
      hiding.style.remove();
      hiding = null;
    }
  };
}
