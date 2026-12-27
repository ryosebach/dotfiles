import { useSyncExternalStore } from "react";
import type { PrList, PrRef } from "../shared/contracts";
import { prKey } from "../shared/hosts";

/** The sections of the list, from the top. */
export const SECTIONS = ["reviewRequested", "reviewedByMe", "mine"] as const;
export type Section = (typeof SECTIONS)[number];

/** The section a pull request is in. Null when it is in none, or there is no list yet. */
export function sectionOf(ref: PrRef, list: PrList | undefined): Section | null {
  const key = prKey(ref);
  return SECTIONS.find((section) => list?.[section].some((pr) => prKey(pr) === key)) ?? null;
}

/**
 * The pull request the review screen showed last, while the app runs, so the list comes back with
 * its cursor there: on the one the user opened, or the one a stack step took them to. `section` is
 * the one it was in as its screen was opened.
 */
export type Viewed = { key: string; section: Section | null };
let lastViewed: Viewed | null = null;
const listeners = new Set<() => void>();
/** How many review screens are in front: two for a moment, as one opens over another. */
let viewing = 0;

/** For a review screen that is in front from now on. Returns what to call once it is not any more. */
export function startViewing(ref: PrRef, section: Section | null): () => void {
  viewing += 1;
  const key = prKey(ref);
  if (key !== lastViewed?.key || section !== lastViewed.section) {
    lastViewed = { key, section };
    for (const listener of listeners) listener();
  }
  return () => {
    viewing -= 1;
  };
}

/** Whether a review screen is in front. It still is while the list that opens over it is first drawn. */
export const isViewing = (): boolean => viewing > 0;

/** The pull request viewed last, or null before any. */
export function useLastViewed(): Viewed | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => lastViewed,
  );
}
