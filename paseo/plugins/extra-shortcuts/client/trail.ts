import { samePlace, type Place } from "./places";
import type { HistoryEntry } from "./web";

/** A place the user was at, with the entry of the browser's history that showed it last. */
export type Stop = { place: Place; entry: HistoryEntry };
export type Direction = "back" | "forward";

/** Older stops are dropped. */
const MAX_STOPS = 100;

/**
 * The places the user was at, in order, and where on that line they are now. It works like a
 * browser's history: a new place drops what was ahead, and going back or forward adds nothing.
 */
export function createTrail() {
  const stops: Stop[] = [];
  let at = -1;
  /**
   * While "戻る" or "進む" is on its way to the stop at `at`: the stop it left. That one is still on
   * screen until the app gets there, and must not count as a new place.
   */
  let left: number | null = null;

  /** Records the place on screen if it is the one the user is at, and returns whether it is. */
  function arrive(stop: Stop): boolean {
    const current = stops[at];
    if (!current || !samePlace(current.place, stop.place)) return false;
    stops[at] = { ...stop, place: seenAgain(current.place, stop.place) };
    left = null;
    return true;
  }

  /** Records the place on screen. */
  function see(stop: Stop): void {
    if (arrive(stop)) return;
    if (left !== null) {
      if (samePlace(stops[left].place, stop.place)) return;
      if (stops[at].place.path === stop.place.path) {
        // The app got to the workspace, and shows another chat there.
        stops[at] = stop;
        left = null;
        return;
      }
      // The user went somewhere else before the app got there, so from the place still on screen.
      at = left;
      left = null;
    }
    const current = stops[at];
    if (current && isBeside(current.place, stop.place)) {
      stops[at] = stop;
      return;
    }
    stops.splice(at + 1, Infinity, stop);
    if (stops.length > MAX_STOPS) stops.shift();
    at = stops.length - 1;
  }

  /**
   * Goes to the nearest stop in `direction` that `open` opens. `open` returns false for a place that
   * is gone, and the next one is tried. With nowhere to go, nothing happens.
   *
   * `onTrail` is false on a page that is not recorded, such as the form for a new workspace. Back
   * then leads to the place the user came from, which is the current stop.
   */
  function go(direction: Direction, onTrail: boolean, open: (stop: Stop) => boolean): void {
    const from = at;
    const step = direction === "back" ? -1 : 1;
    for (let next = onTrail || direction === "forward" ? from + step : from; stops[next]; next += step) {
      // With the places between them gone, the same place can come twice in a row.
      if (onTrail && samePlace(stops[next].place, stops[from].place)) continue;
      if (!open(stops[next])) continue;
      // After a move that never got there, what is on screen is still the place that one left.
      left ??= from;
      at = next;
      return;
    }
  }

  return { arrive, see, go, moving: () => left !== null };
}

/**
 * The place as it is now. While no chat has focus, the one that had it last is still where the user
 * is. Once archived, a workspace still counts as known, so that it is skipped as gone.
 */
function seenAgain(before: Place, now: Place): Place {
  if (before.kind !== "workspace" || now.kind !== "workspace") return now;
  return { ...now, agentId: now.agentId ?? before.agentId, known: now.known || before.known };
}

/** Whether the focus only went to a chat in the pane beside, which is no new place. */
function isBeside(before: Place, now: Place): boolean {
  return before.kind === "workspace" && now.kind === "workspace" && before.path === now.path && now.agentId !== null && before.shownAgentIds.includes(now.agentId);
}
