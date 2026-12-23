/**
 * The browser's history, read and moved through Chromium's Navigation API, which reports moves
 * without the plugin patching `history`.
 */

import { Platform } from "react-native";

type NavigationEntry = { readonly key: string; readonly url: string | null };
type NavigationApi = {
  readonly currentEntry: NavigationEntry | null;
  entries(): NavigationEntry[];
  traverseTo(key: string): { committed: Promise<unknown>; finished: Promise<unknown> };
  addEventListener(type: "currententrychange", listener: () => void): void;
  removeEventListener(type: "currententrychange", listener: () => void): void;
};

/** An entry of the history: the key the browser gives it, and the address it shows. */
export type HistoryEntry = { key: string; address: string };

export type BrowserHistory = {
  current(): HistoryEntry | null;
  /** Calls `listener` after every move, and when the app rewrites the address in place. */
  onChange(listener: () => void): () => void;
  /** Goes to `entry`. Returns false when the history has it no more, or it shows another address. */
  goTo(entry: HistoryEntry): boolean;
};

/** The path and the query, as the app's router reads them. */
function addressOf(entry: NavigationEntry): string {
  const { pathname, search } = new URL(entry.url ?? "");
  return pathname + search;
}

function browserHistoryOf(navigation: NavigationApi): BrowserHistory {
  return {
    current() {
      const entry = navigation.currentEntry;
      return entry && { key: entry.key, address: addressOf(entry) };
    },
    onChange(listener) {
      navigation.addEventListener("currententrychange", listener);
      return () => navigation.removeEventListener("currententrychange", listener);
    },
    goTo({ key, address }) {
      const entry = navigation.entries().find((candidate) => candidate.key === key);
      if (!entry || addressOf(entry) !== address) return false;
      const move = navigation.traverseTo(key);
      // Both reject when another move cuts in, which is nothing to report.
      move.committed.catch(() => undefined);
      move.finished.catch(() => undefined);
      return true;
    },
  };
}

const navigation = Platform.OS === "web" ? (globalThis as { navigation?: NavigationApi }).navigation : undefined;

/** Null on phones, and in a browser without the Navigation API. */
export const browserHistory = navigation ? browserHistoryOf(navigation) : null;
