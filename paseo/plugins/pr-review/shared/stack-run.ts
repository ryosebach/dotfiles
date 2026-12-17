/**
 * Which layers of a GitHub stack one pre-review covers, worked out the same way on the screen and in
 * the daemon.
 *
 * One agent reads the layers in one session, so what it read for one layer is at hand for the next:
 * the code they share, and the layers below. But the session grows with every layer, and every turn
 * sends all of it to the model again, so past a few layers, or a few large ones, one session costs
 * more than one per layer and nears the model's context window. One large pull request alone has
 * taken a session to 500k tokens. Hence a few small, neighboring layers at a time.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { Stack } from "./contracts";

/** The most layers one stack pre-review covers. */
export const MAX_STACK_LAYERS = 4;
/** The most changed lines (added and removed, as GitHub counts them) of its layers together. */
export const MAX_STACK_LINES = 2000;

type Layer = Stack["entries"][number];

/** The layers to review together, bottom first, and their changed lines; or why there are none. */
export type StackRunPlan = { layers: Layer[]; lines: number; reason: null } | { layers: null; lines: null; reason: string };

const linesOf = (layer: Layer) => (layer.additions ?? 0) + (layer.deletions ?? 0);

/**
 * The open layers next to each other, around the one at `position`: from it upwards, since a review
 * goes up the stack and the layers above build on it, then downwards while there is room. Merged and
 * closed layers are not reviewed, and the layers on either side of one are not taken together.
 */
export function stackRunLayers(stack: Stack, position: number): StackRunPlan {
  const layers = [...stack.entries].sort((a, b) => a.position - b.position);
  const at = layers.findIndex((layer) => layer.position === position);
  if (at < 0 || layers[at].state !== "OPEN") return none("この PR は、Stack の開いている層ではありません。");
  let from = at;
  let to = at;
  let lines = linesOf(layers[at]);
  const fits = (layer: Layer | undefined): layer is Layer =>
    layer !== undefined && layer.state === "OPEN" && to - from + 1 < MAX_STACK_LAYERS && lines + linesOf(layer) <= MAX_STACK_LINES;
  for (let above = layers[to + 1]; fits(above); above = layers[to + 1]) {
    to += 1;
    lines += linesOf(above);
  }
  for (let below = layers[from - 1]; fits(below); below = layers[from - 1]) {
    from -= 1;
    lines += linesOf(below);
  }
  if (to > from) return { layers: layers.slice(from, to + 1), lines, reason: null };
  if (layers[at - 1]?.state !== "OPEN" && layers[at + 1]?.state !== "OPEN") return none("この PR の上と下に、開いている PR がありません。");
  return none(`隣の層と合わせると変更が ${MAX_STACK_LINES} 行を超えるため、まとめません。層ごとに事前レビューしてください。`);
}

function none(reason: string): StackRunPlan {
  return { layers: null, lines: null, reason };
}
