/**
 * The browser calls the board needs: whether the pointer is over a job's card, room for the job's
 * detail view on a wide window, and what the keys need, such as where a card is and whether the user
 * is typing. Outside the web, where nothing hovers, the view is a sheet and no keys move over the
 * cards, they do nothing.
 */

import { Platform } from "react-native";
import type { Page } from "./cursor";

type Listener = () => void;

type Rect = { top: number; bottom: number; left: number; right: number; height: number; width: number };

/** An element of the page, as far as this module uses one. */
type PageElement = {
  tagName: string;
  isContentEditable?: boolean;
  parentElement: PageElement | null;
  clientHeight: number;
  clientWidth: number;
  scrollWidth: number;
  scrollHeight: number;
  innerText: string;
  getAttribute(name: string): string | null;
  contains(node: unknown): boolean;
  firstElementChild: PageElement | null;
  querySelectorAll(selector: string): Iterable<PageElement>;
  style: { maxWidth: string };
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
  getBoundingClientRect(): Rect;
  compareDocumentPosition(other: unknown): number;
  closest(selector: string): PageElement | null;
  matches(selector: string): boolean;
  focus(options?: { preventScroll?: boolean }): void;
  blur(): void;
  /** The way to scroll: React Native for Web puts its own `scrollTo` on what a ScrollView scrolls in. */
  scrollBy(options: { top?: number; left?: number; behavior?: "auto" | "smooth" }): void;
};

declare const document: {
  activeElement: PageElement | null;
  body: PageElement;
  hasFocus(): boolean;
  elementFromPoint(x: number, y: number): PageElement | null;
} | undefined;
declare const window:
  | {
      /** The event being handled now, if any. */
      event?: { repeat?: boolean };
      getComputedStyle(element: PageElement): { overflowX: string; overflowY: string };
      matchMedia(query: string): { matches: boolean };
    }
  | undefined;

/** True on desktop and in the browser, where the page has a keyboard and a pointer. */
export const onWeb = Platform.OS === "web";

const elementOf = (node: unknown): PageElement | null =>
  onWeb && typeof (node as Partial<PageElement> | null)?.getBoundingClientRect === "function" ? (node as PageElement) : null;

function listen(node: unknown, listeners: Record<string, Listener>): () => void {
  const element = elementOf(node);
  if (!element) return () => {};
  for (const [type, listener] of Object.entries(listeners)) element.addEventListener(type, listener);
  return () => {
    for (const [type, listener] of Object.entries(listeners)) element.removeEventListener(type, listener);
  };
}

/**
 * Calls `onEnter` when the pointer comes onto `node`, and `onLeave` when it leaves it. Moving onto
 * what is inside it does not count as leaving. A Pressable's own hover does: it is told the pointer
 * left as soon as the pointer moves onto a Pressable inside it, such as a link in a card. Returns a
 * cancel function.
 */
export const watchHover = (node: unknown, onEnter: Listener, onLeave: Listener): (() => void) =>
  listen(node, { pointerenter: onEnter, pointerleave: onLeave });

/** Calls `onFocus` when `node`, or something in it, takes the focus: by a press, or by Tab. Returns a cancel function. */
export const watchFocus = (node: unknown, onFocus: Listener): (() => void) => listen(node, { focusin: onFocus });

/**
 * Lets the dialog around `node` grow to `maxWidth` pixels, still no wider than the window allows.
 * Paseo draws a plugin's dialog at most 520 pixels wide on a wide window, and its Modal takes no
 * width from the plugin; the dialog is the element with the modal dialog role around `node`. Where
 * Paseo draws it otherwise, nothing is found and the dialog keeps its width. Returns a function that
 * gives the dialog its width back.
 */
export function widenDialog(node: unknown, maxWidth: number): () => void {
  const dialog = elementOf(node)?.closest('[role="dialog"][aria-modal="true"]');
  if (!dialog) return () => {};
  const previous = dialog.style.maxWidth;
  dialog.style.maxWidth = `${maxWidth}px`;
  return () => {
    dialog.style.maxWidth = previous;
  };
}

export function inFront(node: unknown): boolean {
  const element = elementOf(node);
  if (!element || typeof document === "undefined" || !document.hasFocus()) return false;
  const box = element.getBoundingClientRect();
  return box.right > box.left && box.bottom > box.top &&
    element.contains(document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2));
}

export function detailInFront(node: unknown): boolean {
  return inFront(elementOf(node)?.closest('[role="dialog"][aria-modal="true"]'));
}

function visible(part: PageElement) {
  if (typeof document === "undefined") return false;
  const { left, right, top, bottom } = part.getBoundingClientRect();
  return right - left > 2 && bottom - top > 2 && part.scrollWidth <= part.clientWidth && part.scrollHeight <= part.clientHeight
    && part.contains(document.elementFromPoint(left + 1, top + 1)) && part.contains(document.elementFromPoint(right - 1, bottom - 1));
}

export function voiceTitles(node: unknown, current: unknown): string {
  const root = elementOf(node);
  if (!root || !inFront(root)) return "";
  const lines: string[] = [];
  for (const part of root.querySelectorAll('[data-testid^="job-voice-title:"]')) {
    if (!visible(part)) continue;
    const label = part.getAttribute("data-testid")?.slice("job-voice-title:".length);
    if (!label) continue;
    const line = `ジョブ ${label} ${part.innerText}`;
    if (elementOf(current)?.contains(part)) lines.unshift("選択中 " + line);
    else lines.push(line);
  }
  return lines.join("\n");
}

/** Only the heading and marked fields, never replies, links or history. */
export function visibleJobText(node: unknown, title: string): string | null {
  const dialog = elementOf(node)?.closest('[role="dialog"][aria-modal="true"]');
  if (!dialog || !inFront(dialog)) return null;
  // The header is a sibling of the scrolling content. Omit a title cut short by an ellipsis.
  const header = dialog.firstElementChild;
  const lines: string[] = [];
  if (header && !header.contains(node)) {
    for (const part of header.querySelectorAll("div,span")) {
      if (!part.firstElementChild && visible(part) && part.innerText.replace(/^#\d+ /, "") === title) lines.push(title);
    }
  }
  for (const part of dialog.querySelectorAll('[data-testid="job-voice-text"],[data-testid="job-voice-checked"],[data-testid="job-voice-unchecked"]')) {
    if (!visible(part)) continue;
    const checked = part.getAttribute("data-testid");
    const prefix = checked === "job-voice-checked" ? "確認済み " : checked === "job-voice-unchecked" ? "未確認 " : "";
    lines.push(prefix + part.innerText);
  }
  return lines.join("\n");
}

/** The element with the focus, or null when it is on none. */
function focused(): PageElement | null {
  if (!onWeb || typeof document === "undefined") return null;
  const element = document.activeElement;
  return element === document.body ? null : element;
}

const takesText = (element: PageElement) =>
  element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.tagName === "SELECT" || element.isContentEditable === true;

/** True while the user types in a field, whose Enter, Escape and arrows are its own. */
export function editingText(): boolean {
  const element = focused();
  return element !== null && takesText(element);
}

/** Takes the focus out of the field the user types in. False when it is in none. */
export function leaveText(): boolean {
  const element = focused();
  if (!element || !takesText(element)) return false;
  element.blur();
  return true;
}

/** What the user went to with Tab, which Enter then presses, or null. */
export function tabbedTo(): unknown {
  const element = focused();
  return element?.matches(":focus-visible") ? element : null;
}

/** Puts the focus on `node`, and leaves the page where it is scrolled to. */
export function focusOn(node: unknown): void {
  elementOf(node)?.focus({ preventScroll: true });
}

/** True while the key being handled is held down and comes again by itself. */
export const keyHeld = (): boolean => onWeb && typeof window !== "undefined" && window.event?.repeat === true;

/** The nearest element around `element` that scrolls in a direction, looking no further than `until`. */
function scrollerOf(element: PageElement, axis: "overflowX" | "overflowY", until: PageElement | null = null): PageElement | null {
  for (let around = element.parentElement; around && around !== until; around = around.parentElement) {
    const overflow = window?.getComputedStyle(around)[axis];
    if (overflow === "auto" || overflow === "scroll") return around;
  }
  return null;
}

/** How far down the view the card with the cursor stays as it moves: this much of the room beside it. */
const CURSOR_AT = 0.4;
/** How far from the edge of the view a card brought into it is left, in pixels. */
const MARGIN = 12;

/** How far to scroll for a box to be in the view, 0 when it is. One larger than the view shows its start. */
function intoView(start: number, size: number, view: number): number {
  if (start < MARGIN || size > view - 2 * MARGIN) return start - MARGIN;
  return Math.max(0, start + size + MARGIN - view);
}

/** Scrolls the page to a card: see `Page`. */
function show(node: unknown, how: "follow" | "near"): void {
  const element = elementOf(node);
  if (!element || typeof window === "undefined") return;
  const box = element.getBoundingClientRect();
  const behavior = keyHeld() || window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  const page = scrollerOf(element, "overflowY");
  if (page) {
    const top = box.top - page.getBoundingClientRect().top;
    const by = how === "follow" ? top - CURSOR_AT * Math.max(0, page.clientHeight - box.height) : intoView(top, box.height, page.clientHeight);
    if (by !== 0) page.scrollBy({ top: by, behavior });
  }
  // The board's columns scroll sideways inside the page when they do not fit.
  const columns = scrollerOf(element, "overflowX", page);
  if (columns) {
    const by = intoView(box.left - columns.getBoundingClientRect().left, box.width, columns.clientWidth);
    if (by !== 0) columns.scrollBy({ left: by, behavior });
  }
}

/** Brings something into the view it scrolls in, no further than needed. */
export const scrollTo = (node: unknown): void => show(node, "near");

/** `Node.DOCUMENT_POSITION_FOLLOWING`: the other node comes after this one. */
const FOLLOWING = 4;

/** The page the cursor moves over, as the browser has it. A card that is not on it any more goes last. */
export const browserPage: Page = {
  compare: (a, b) => {
    const [left, right] = [elementOf(a), elementOf(b)];
    if (!left || !right) return Number(left === null) - Number(right === null);
    if (left === right) return 0;
    return left.compareDocumentPosition(right) & FOLLOWING ? -1 : 1;
  },
  middle: (node) => {
    const box = elementOf(node)?.getBoundingClientRect();
    return box ? (box.top + box.bottom) / 2 : 0;
  },
  show,
  now: () => Date.now(),
};
