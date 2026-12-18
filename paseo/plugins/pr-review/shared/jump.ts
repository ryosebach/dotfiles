/**
 * A jump to a file of the all-files list, step by step, apart from the screen: the screen looks
 * where things are drawn, asks what to do, does it, and says how far the view moved.
 *
 * Files load their diffs as they are drawn, and grow, so a file picked far down is not drawn at
 * first, and then moves while the files above it load. The list first scrolls near it by its own
 * measure, which falls short when the files on the way have not been drawn: then it moves past the
 * files drawn so far, toward it, until it is drawn. Once drawn, the file goes to the top, and again
 * whenever it moves, until it has stayed put for a moment with nothing above it still loading.
 *
 * This module has no imports, so that it can run outside the Paseo bundle as well.
 */

/** How often a jump looks where its file is. */
export const JUMP_STEP_MS = 50;
/** A file at the top that stays put this long, with nothing above it loading, ends the jump. */
export const JUMP_STILL_MS = 500;
/** And the jump ends this long after it started, wherever the file is. */
export const JUMP_LONGEST_MS = 5000;
/** Space left above the file, as the list's own padding leaves. */
export const JUMP_INSET = 10;

export type JumpState = { startedAt: number; tries: number; stillSince: number | null };

/** What the screen shows at a step. Places are in pixels from the top of the view. */
export type JumpLook = {
  now: number;
  /** False once the file is no longer in the list. */
  listed: boolean;
  /** Where the file is, when it is drawn. */
  target: { top: number } | null;
  /** The last drawn file, when every drawn file is above the picked one. */
  lastAbove: { bottom: number; height: number } | null;
  /** The first drawn file, when every drawn file is below the picked one. */
  firstBelow: { top: number; height: number } | null;
  /** Whether a drawn file above the picked one is still loading its diff, and so will grow. */
  loadingAbove: boolean;
};

/**
 * - stop: the file is gone, or the jump took too long.
 * - place: the file is drawn; scroll by `by` to put it at the top (0 when it is there).
 * - walk: the file is not drawn; scroll by `by`, past the drawn files, toward it.
 * - find: the file is not drawn; the list scrolls near it by its own measure.
 */
export type JumpMove = { kind: "stop" } | { kind: "place"; by: number } | { kind: "walk"; by: number } | { kind: "find" };

export const startJump = (now: number): JumpState => ({ startedAt: now, tries: 0, stillSince: null });

/** What to do at a step. */
export function jumpMove(state: JumpState, look: JumpLook): JumpMove {
  if (!look.listed || look.now - state.startedAt > JUMP_LONGEST_MS) return { kind: "stop" };
  if (look.target) {
    const by = look.target.top - JUMP_INSET;
    return { kind: "place", by: Math.abs(by) < 1 ? 0 : by };
  }
  // The list's own measure first; past the drawn files once that has fallen short. A walk goes at
  // least half a view, so it gets on even when the drawn files are already behind.
  if (state.tries > 0 && look.lastAbove) return { kind: "walk", by: Math.max(look.lastAbove.bottom, look.lastAbove.height / 2) };
  if (state.tries > 0 && look.firstBelow) return { kind: "walk", by: Math.min(look.firstBelow.top - look.firstBelow.height, -look.firstBelow.height / 2) };
  return { kind: "find" };
}

/**
 * The state after a step's move, `moved` being how far the view scrolled, and whether the jump is
 * done. A file that does not move, also because the view can scroll no further, counts as put.
 */
export function afterJumpMove(state: JumpState, move: JumpMove, moved: number, look: JumpLook): { state: JumpState; done: boolean } {
  if (move.kind === "stop") return { state, done: true };
  if (move.kind !== "place") return { state: { ...state, tries: state.tries + 1, stillSince: null }, done: false };
  if (Math.abs(moved) >= 1) return { state: { ...state, stillSince: null }, done: false };
  const stillSince = state.stillSince ?? look.now;
  return { state: { ...state, stillSince }, done: look.now - stillSince >= JUMP_STILL_MS && !look.loadingAbove };
}
