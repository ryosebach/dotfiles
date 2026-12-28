/**
 * The few browser calls the diff needs: to select lines with the mouse, and to put a file of the
 * all-files list at the top. Every export does nothing outside the web, where the diff is used by
 * tapping line numbers instead, and the list finds a file by its own measure.
 */

import { Platform } from "react-native";
import type { ReadVoiceText, VoiceContext } from "./door";
import { notePrefix } from "./voice-notes";

type Listener = () => void;

declare const document:
  | {
      activeElement: { tagName?: string; isContentEditable?: boolean } | null;
      hasFocus(): boolean;
      elementFromPoint(x: number, y: number): unknown;
      querySelector(selector: string): unknown;
      head?: { appendChild(node: unknown): unknown } | null;
      createElement?: (tag: "style") => { textContent: string | null; remove(): void };
    }
  | undefined;

declare const performance: { now(): number } | undefined;

declare const window:
  | {
      addEventListener(type: "pointerup" | "pointercancel" | "keydown", listener: Listener): void;
      removeEventListener(type: "pointerup" | "pointercancel" | "keydown", listener: Listener): void;
      getSelection?: () => { removeAllRanges(): void } | null;
      getComputedStyle?: (element: unknown) => { overflowY?: string };
    }
  | undefined;

/** An element of the page, as far as scrolling to it goes. */
type Box = { getBoundingClientRect(): { top: number; bottom: number } };
/** The element a list scrolls in. */
type Scroller = Box & {
  scrollTop: number;
  clientHeight: number;
  addEventListener(type: string, listener: Listener, options?: { passive?: boolean; capture?: boolean }): void;
  removeEventListener(type: string, listener: Listener, options?: { capture?: boolean }): void;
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

/** Where something is on the page, in pixels from the top left of the window. */
export type PageRect = { top: number; bottom: number; left: number; right: number };

/** Where `node` is on the page now. Null outside the web, or when it is not on the page. */
export function rectOf(node: unknown): PageRect | null {
  if (!pointerUi || !isBox(node)) return null;
  const box = node.getBoundingClientRect() as PageRect;
  return { top: box.top, bottom: box.bottom, left: box.left, right: box.right };
}

export function inFront(node: unknown): boolean {
  if (!pointerUi || !isBox(node) || typeof document === "undefined" || !document.hasFocus()) return false;
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return false;
  const root = node as ReviewNode;
  const view = root.getBoundingClientRect();
  return root.contains(document.elementFromPoint((view.left + view.right) / 2, (view.top + view.bottom) / 2));
}

type ReviewNode = {
  getBoundingClientRect(): PageRect;
  contains(node: unknown): boolean;
  getAttribute(name: string): string | null;
  querySelectorAll(selector: string): Iterable<ReviewNode>;
  querySelector?(selector: string): ReviewNode | null;
  innerText: string;
  scrollWidth: number;
  clientWidth: number;
};

/** Read only our tagged code rows or overview blocks. A mounted row can be well outside the
 * viewport, and the all-files list can still point to the previous file while scrolling. */
export function visibleReview(node: unknown, hostId: string, number: number, mode: "overview" | "file" | "all", selected: string | null, readText?: ReadVoiceText, requestedLine?: number, positionOnly = false): VoiceContext | null {
  if (!inFront(node) || typeof document === "undefined") return null;
  const page = document;
  const root = node as ReviewNode;
  const view = root.getBoundingClientRect();
  const visible = (part: ReviewNode) => {
    const { left, right, top, bottom } = part.getBoundingClientRect();
    if (top < view.top || bottom > view.bottom || right - left <= 2 || bottom - top <= 2 || part.scrollWidth > part.clientWidth) return false;
    const x = (left + right) / 2;
    return part.contains(page.elementFromPoint(x, top + 1)) && part.contains(page.elementFromPoint(x, bottom - 1));
  };
  const context: VoiceContext = { kind: "pr", hostId, number };
  // Only the voice client asks for comments. It checks which text runs are
  // actually visible and applies the same selection rules as for chat messages.
  if (!positionOnly && readText) {
    for (const body of root.querySelectorAll(`[data-testid^="${notePrefix}"]`)) {
      const tag = body.getAttribute("data-testid");
      if (!tag?.startsWith(notePrefix)) continue;
      const { label, path } = JSON.parse(tag.slice(notePrefix.length));
      if (path && /secret|_key|(?:^|\/)\.env|\.(?:pem|key)$/i.test(path)) continue;
      const text = readText(body);
      if (text) (context.notes ??= []).push({ label, path, text });
    }
  }
  if (mode === "overview") {
    if (positionOnly) return context;
    const blocks = root.querySelectorAll('[data-testid="pr-voice-title"],[data-testid="pr-voice-body"]');
    return { ...context, text: [...blocks].filter(visible).map((part) => part.innerText).join("\n") };
  }
  const files = [...root.querySelectorAll('[data-testid^="pr-file:"]')];
  const pathOf = (part: ReviewNode) => part.getAttribute("data-testid")?.slice("pr-file:".length);
  const hovered = root.querySelector?.('[data-testid^="pr-line:"]:hover');
  const rank = (file: ReviewNode) => hovered && file.contains(hovered) ? 2 : Number(pathOf(file) === selected);
  files.sort((a, b) => rank(b) - rank(a));
  for (const file of files) {
    const path = pathOf(file);
    const { top, bottom } = file.getBoundingClientRect();
    if (!path || bottom <= view.top || top >= view.bottom) continue;
    if (/secret|_key|(?:^|\/)\.env|\.(?:pem|key)$/i.test(path)) return null;
    if (positionOnly) {
      // During playback the call only needs local coordinates for navigation
      // and drafts. Avoid measuring every row and reading rendered text.
      const target = hovered && file.contains(hovered) ? hovered
        : path === selected && requestedLine ? file.querySelector?.(
          `[data-testid="pr-line:${requestedLine}"],[data-testid="pr-line:+${requestedLine}"]`) : null;
      const label = target?.getAttribute("data-testid")?.slice("pr-line:".length);
      if (target && label && /^[+-]?\d+$/.test(label) && visible(target)) {
        return { ...context, path, line: Math.abs(Number(label)), old: label.startsWith("-"), pointed: true };
      }
      return { ...context, path };
    }
    const rows: string[] = [];
    let line: number | undefined;
    for (const part of file.querySelectorAll('[data-testid^="pr-line:"]')) {
      if (!visible(part)) continue;
      const label = part.getAttribute("data-testid")?.slice("pr-line:".length);
      if (!label || !/^[+-]?\d+$/.test(label)) continue;
      if (!line) context.old = label.startsWith("-");
      line ??= Math.abs(Number(label));
      const row = `${label} ${part.innerText}`;
      const pointed = part === hovered;
      if (pointed || (!context.pointed && path === selected && requestedLine === Number(label))) {
        if (pointed && context.pointed) rows[0] = rows[0].replace(/^【ここ】/, "");
        context.pointed = true;
        context.old = label.startsWith("-");
        line = Math.abs(Number(label));
        rows.unshift("【ここ】" + row);
      } else rows.push(row);
    }
    if (rows.length || mode === "file") return { ...context, path, line, text: rows.join("\n") };
    // A folded selection is still the target. Do not describe the next file's lines.
    if (path === selected && inFront(file)) return { ...context, path };
  }
  return context;
}

/** An element of the page, as far as finding what it is in goes. */
type PageNode = { parentElement?: unknown; closest?: (selector: string) => unknown };

/**
 * The element that `node` scrolls in: the nearest one above it that scrolls up and down. Null
 * outside the web, or when there is none.
 */
export function scrollerAbove(node: unknown): unknown {
  if (!pointerUi || typeof window === "undefined" || typeof window.getComputedStyle !== "function") return null;
  let current = (node as PageNode | null)?.parentElement;
  for (let depth = 0; current && depth < 60; depth += 1) {
    const overflow = window.getComputedStyle(current).overflowY;
    if ((overflow === "auto" || overflow === "scroll") && isScroller(current)) return current;
    current = (current as PageNode).parentElement;
  }
  return null;
}

/** A link of the page, as far as watching it goes. */
type PageLink = Box & { href: string; contains(other: unknown): boolean; isConnected?: boolean };

/**
 * Watches the links inside `root` whose address `match` takes. `onEnter` is called when the pointer
 * comes onto one, with where the link is on the page, and `onLeave` when it leaves it, or when it
 * is gone from the page; `onScroll` when `root` or anything in it scrolls. Returns a cancel
 * function. Does nothing outside the web.
 */
export function watchLinks(
  root: unknown,
  handlers: { match: (href: string) => boolean; onEnter: (href: string, place: PageRect) => void; onLeave: () => void; onScroll: () => void },
): () => void {
  if (!pointerUi || !isScroller(root)) return () => {};
  const target = root;
  let current: PageLink | null = null;
  const linkOf = (node: unknown): PageLink | null => {
    const found = (node as PageNode | null)?.closest?.("a[href]");
    return found && typeof (found as PageLink).href === "string" && isBox(found) ? (found as PageLink) : null;
  };
  const over = (event?: { target?: unknown }) => {
    // A link redrawn away under the pointer, as a screen shows another file, sends no mouseout.
    if (current && current.isConnected === false) {
      current = null;
      handlers.onLeave();
    }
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
  // Scrolling does not bubble; caught on its way down, it is heard from every list inside `root`.
  target.addEventListener("scroll", scroll, { passive: true, capture: true });
  return () => {
    target.removeEventListener("mouseover", over);
    target.removeEventListener("mouseout", out);
    target.removeEventListener("scroll", scroll, { capture: true });
  };
}

/** Something on the page that takes event listeners. */
type EventNode = {
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
};

const isEventNode = (value: unknown): value is EventNode =>
  typeof (value as Partial<EventNode> | null)?.addEventListener === "function" && typeof (value as Partial<EventNode> | null)?.removeEventListener === "function";

/**
 * Calls `onEnter` when the pointer comes onto `node`, and `onLeave` when it leaves it. Moving onto
 * what is inside it does not count as leaving. A Pressable is told the pointer left it as soon as it
 * moves onto a Pressable inside, such as a button in a card. Listens to mouse events, as `watchLinks`
 * does: the pointer events of a move all come before its mouse events, so a pointer that jumps from
 * a link into its card would come onto the card first and leave the link after, and the card would go.
 * Returns a cancel function. Does nothing outside the web.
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
 * with the tooltip role is hidden meanwhile. Does nothing outside the web.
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

/** What the page offers for drawing bytes as an image: Blob, and URL's object addresses. */
type ObjectUrls = {
  Blob?: new (parts: unknown[], options?: { type?: string }) => unknown;
  URL?: { createObjectURL?: (blob: unknown) => string; revokeObjectURL?: (url: string) => void };
};

/**
 * An address the page can load `bytes` from, as an image of `type`, until it is revoked. Null
 * outside the web.
 */
export function objectUrlOf(bytes: Uint8Array, type: string): string | null {
  const page = globalThis as unknown as ObjectUrls;
  if (!pointerUi || typeof page.Blob !== "function" || typeof page.URL?.createObjectURL !== "function") return null;
  return page.URL.createObjectURL(new page.Blob([bytes], { type }));
}

/** Lets go of an address `objectUrlOf` made. */
export function revokeObjectUrl(url: string): void {
  const page = globalThis as unknown as ObjectUrls;
  if (pointerUi && typeof page.URL?.revokeObjectURL === "function") page.URL.revokeObjectURL(url);
}

/** A text field of the page, as far as placing its caret goes. */
type Field = { setSelectionRange(start: number, end: number): void };

/** Puts the caret of a text field at `position`, once the field shows its new text. */
export function placeCaret(field: unknown, position: number): void {
  if (!pointerUi || typeof (field as Partial<Field> | null)?.setSelectionRange !== "function") return;
  setTimeout(() => (field as Field).setSelectionRange(position, position), 0);
}

/** An element of the page, as far as setting a CSS property on it goes. */
type Styled = { style: { setProperty(name: string, value: string): void } };

/**
 * Makes a multi-line text field as tall as its text, between its least and its greatest height
 * (CSS `field-sizing: content`, in Chromium 123 and later, which the desktop app has). A height set
 * on the field still holds. A browser without it keeps the field at its least height.
 */
export function fitToText(field: unknown): void {
  if (!pointerUi || typeof (field as Partial<Styled> | null)?.style?.setProperty !== "function") return;
  (field as Styled).style.setProperty("field-sizing", "content");
}

// The virtual list may not have mounted the requested row yet. Measure within
// this list only, so another mounted review cannot satisfy a voice jump.
export function voiceRowPlace(scroller: unknown, index: number) {
  const row = (scroller as ReviewNode | null)?.querySelector?.(`[data-testid="pr-row:${index}"]`);
  return placeInView(scroller, row);
}
