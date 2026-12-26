import { useSyncExternalStore } from "react";
import type { PrRef } from "../shared/contracts";
import { prKey } from "../shared/hosts";

/**
 * The pull request the review screen showed last, while the app runs, so the list comes back with
 * its cursor there: on the one the user opened, or the one a stack step took them to.
 */
let lastViewed: string | null = null;
const listeners = new Set<() => void>();

export function rememberViewed(ref: PrRef): void {
  const key = prKey(ref);
  if (key === lastViewed) return;
  lastViewed = key;
  for (const listener of listeners) listener();
}

/** The key of the pull request viewed last, or null before any. */
export function useLastViewed(): string | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => lastViewed,
  );
}
