/**
 * The cursor of the page of every workspace's jobs: the card the keys act on. Each card says for
 * itself that it is there and what it can do, so the cursor works the same on the day's list, the
 * list and the board, whose cards come and go with their jobs. What it needs of the page, such as
 * where a card stands, is handed to it, so that the tests run it without one.
 */

import type { JobRef } from "./today-data";

/** What the keys do with a card. */
export type Act =
  | "open"
  | "answer"
  | "done"
  | "undo"
  | "later"
  | "close"
  | "link"
  | "chat"
  | "goal"
  | "quick"
  | "agree"
  | "out"
  | "raise"
  | "lower";

/** What a card can do now. It leaves out what its buttons do not offer either. */
export type Acts = Partial<Record<Act, () => void>>;

/** A card on the page. `group` is what it stands in: a section, a workspace, or a column. */
export type Card = JobRef & { group: string; node: () => unknown; acts: () => Acts };

/** The page, as far as the cursor needs it. */
export type Page = {
  /** Below 0 when `a` stands before `b` in the page, above 0 when after it. */
  compare: (a: unknown, b: unknown) => number;
  /** How far down the middle of a node is. */
  middle: (node: unknown) => number;
  /** Scrolls to a node: `follow` keeps it at one height of the view, `near` moves only for one out of view. */
  show: (node: unknown, how: "follow" | "near") => void;
  now: () => number;
};

/** The acts that take a card from its place. The cursor goes on to the next card at once. */
const LEAVING: readonly Act[] = ["done", "undo", "goal", "quick", "agree", "out"];

/** How long after a key the page may still change because of it, in milliseconds. */
const SETTLING = 2_000;

const sameJob = (a: JobRef, b: JobRef) => a.id === b.id && a.workspaceId === b.workspaceId;
const samePlace = (a: Card, b: Card) => a.group === b.group && sameJob(a, b);

export class Cursor {
  /** Whether the groups stand side by side, as the board's columns do on a wide window. */
  columns = false;
  private readonly page: Page;
  private readonly cards = new Set<Card>();
  /** The cards as they stood when the page was last looked at. */
  private order: readonly Card[] = [];
  private at: Card | null = null;
  /** False until the user moves the cursor: it stays on the first card, whichever that is. */
  private moved = false;
  /** A job to go to once its card is there, and until when to wait for it. */
  private awaited: { job: JobRef; until: number } | null = null;
  private inViewUntil = 0;
  private settling = false;
  private readonly listeners = new Set<() => void>();

  constructor(page: Page) {
    this.page = page;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** The card with the cursor. */
  get current(): Card | null {
    return this.at;
  }

  /** Whether a node of the page is a card. */
  isCard(node: unknown): boolean {
    return [...this.cards].some((card) => card.node() === node);
  }

  isOn(job: JobRef, group: string): boolean {
    return this.at !== null && this.at.group === group && sameJob(this.at, job);
  }

  /** What the cursor's card can do now, as one text, so that it is equal while nothing changes. */
  can = (): string => {
    const acts = this.at?.acts() ?? {};
    return (Object.keys(acts) as Act[]).filter((act) => acts[act]).join(" ");
  };

  /** A card comes onto the page. The returned function takes it off again. */
  add(card: Card): () => void {
    this.cards.add(card);
    this.settleSoon();
    return () => {
      this.cards.delete(card);
      this.settleSoon();
    };
  }

  /** A card was drawn again: it may offer something else, or stand elsewhere in its group. */
  changed(job: JobRef, group: string): void {
    if (!this.at || !this.isOn(job, group)) return;
    this.tell();
    if (this.page.now() < this.inViewUntil) this.page.show(this.at.node(), "near");
  }

  /** A number is local to a workspace. Never guess between two boards. */
  pickJob(target: number | "current" | "first"): Card | null {
    const cards = this.look();
    if (target === "current") return this.at && cards.includes(this.at) ? this.at : null;
    const matches = target === "first" ? cards.slice(0, 1) : cards.filter(card => card.id === target);
    if (!matches.length || matches.some(card => !sameJob(card, matches[0]))) return null;
    return this.go(matches[0], "near");
  }

  /** To the next card, or the one before it. On the board it stays in its column. Null when it cannot move. */
  move(step: 1 | -1): Card | null {
    const order = this.look();
    const { at } = this;
    const next = order[(at ? order.findIndex((card) => samePlace(card, at)) : -1) + step];
    if (next && !(this.columns && at && next.group !== at.group)) return this.go(next, "follow");
    if (at) this.page.show(at.node(), "follow");
    return null;
  }

  /** To the first card of the next group, or of the one before; on the board, to the card beside in the next column. */
  side(step: 1 | -1): Card | null {
    const order = this.look();
    const { at } = this;
    if (!at) return null;
    const groups = [...new Set(order.map((card) => card.group))];
    const group = groups[groups.indexOf(at.group) + step];
    const cards = order.filter((card) => card.group === group);
    if (this.columns) {
      const height = this.page.middle(at.node());
      const far = (card: Card) => Math.abs(this.page.middle(card.node()) - height);
      return cards.length > 0 ? this.go(cards.reduce((best, card) => (far(card) < far(best) ? card : best)), "near") : null;
    }
    // Before the first group, there is still its first card.
    const next = cards[0] ?? (step < 0 ? order[0] : undefined);
    return next ? this.go(next, "follow") : null;
  }

  /**
   * On from a job that is open in the detail view, or back from it. Its card may be gone from the page
   * by now: then the cursor is already on the one that took its place.
   */
  moveFrom(job: JobRef, step: 1 | -1): Card | null {
    return step > 0 && this.at && !sameJob(this.at, job) ? this.at : this.move(step);
  }

  /** The user pressed something in a card, or came to it with Tab. */
  put(card: Card): void {
    this.moved = true;
    this.awaited = null;
    this.set(card);
  }

  /** To a job's card, or to where it comes back within a moment, as when a job is put back on the page. */
  goTo(job: JobRef): void {
    this.awaited = { job, until: this.page.now() + SETTLING };
    this.inViewUntil = this.awaited.until;
    this.settleSoon();
  }

  /** The page is about to show other cards. The cursor stays on its job, if the job is among them. */
  keepJob(): void {
    if (this.moved && this.at) this.goTo(this.at);
  }

  /** Does something with the cursor's card. False when the card does not offer it now. */
  run(act: Act): boolean {
    const card = this.at;
    const run = card?.acts()[act];
    if (!card || !run) return false;
    this.inViewUntil = this.page.now() + SETTLING;
    run();
    if (LEAVING.includes(act)) this.leave(card);
    return true;
  }

  /** A job's card is on its way to another place, or off the page. The cursor goes on, if it is there. */
  leave(job: JobRef): void {
    const { at } = this;
    if (!at || !sameJob(at, job)) return;
    this.inViewUntil = this.page.now() + SETTLING;
    const [next] = this.heirs(this.look(), at);
    if (next) this.go(next, "near");
  }

  /** Looks at the page again after its cards changed, and puts the cursor on one that is still there. */
  settle(): void {
    const before = this.order;
    const order = this.look();
    const { at } = this;
    const waited = this.waitedFor(order);
    if (waited) this.moved = true;
    const next =
      waited ??
      (at && this.moved
        ? (order.find((card) => samePlace(card, at)) ??
          this.heirs(before, at).flatMap((heir) => order.find((card) => samePlace(card, heir)) ?? [])[0])
        : undefined) ??
      order[0] ??
      null;
    this.set(next);
    if (next && this.page.now() < this.inViewUntil) this.page.show(next.node(), "near");
  }

  private settleSoon(): void {
    if (this.settling) return;
    this.settling = true;
    queueMicrotask(() => {
      this.settling = false;
      this.settle();
    });
  }

  private waitedFor(order: readonly Card[]): Card | undefined {
    const { awaited } = this;
    if (!awaited) return undefined;
    if (this.page.now() >= awaited.until) this.awaited = null;
    return this.awaited ? order.find((card) => sameJob(card, awaited.job)) : undefined;
  }

  /**
   * The cards that take over from `at` once it has left `order`, best first: the ones after it, then
   * the ones before it. On the board, those of its own column come before any other.
   */
  private heirs(order: readonly Card[], at: Card): Card[] {
    const index = order.findIndex((card) => samePlace(card, at));
    const others = [...order.slice(index + 1), ...order.slice(0, Math.max(index, 0)).reverse()];
    if (!this.columns) return others;
    return [...others.filter((card) => card.group === at.group), ...others.filter((card) => card.group !== at.group)];
  }

  private look(): readonly Card[] {
    this.order = [...this.cards].sort((a, b) => this.page.compare(a.node(), b.node()));
    return this.order;
  }

  private go(card: Card, how: "follow" | "near"): Card {
    this.put(card);
    this.page.show(card.node(), how);
    return card;
  }

  private set(card: Card | null): void {
    const { at } = this;
    this.at = card;
    if (at === card || (at && card && samePlace(at, card))) return;
    this.tell();
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
