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
 * The group of layers the one at `position` is in. The open layers next to each other are cut into
 * groups from the bottom, by the stack alone, so a group is the same from any of its layers and two
 * groups never share a layer: the groups of a large stack can each be started, one after another.
 * Merged and closed layers are not reviewed, and the layers on either side of one are not grouped.
 */
export function stackRunLayers(stack: Stack, position: number): StackRunPlan {
  const layers = [...stack.entries].sort((a, b) => a.position - b.position);
  const at = layers.findIndex((layer) => layer.position === position);
  if (at < 0 || layers[at].state !== "OPEN") return none("この PR は、Stack の開いている層ではありません。");
  let from = at;
  while (from > 0 && layers[from - 1].state === "OPEN") from -= 1;
  let to = at;
  while (to + 1 < layers.length && layers[to + 1].state === "OPEN") to += 1;
  const group = groupsOf(layers.slice(from, to + 1)).find((members) => members.includes(layers[at])) ?? [];
  if (group.length >= 2) return { layers: group, lines: group.reduce((sum, layer) => sum + linesOf(layer), 0), reason: null };
  if (from === to) return none("この PR の上と下に、開いている PR がありません。");
  if (linesOf(layers[at]) > MAX_STACK_LINES) return none(`この PR だけで変更が ${MAX_STACK_LINES} 行を超えるため、まとめません。`);
  return none(`隣の層と合わせると変更が ${MAX_STACK_LINES} 行を超えるため、まとめません。層ごとに事前レビューしてください。`);
}

/**
 * Open layers next to each other, cut into as few groups as the cap on layers allows, as even as
 * can be (ten layers make groups of 4, 3 and 3), so no layer is left on its own for the count alone.
 * A group over the budget of lines is cut again where it would pass it.
 */
function groupsOf(open: Layer[]): Layer[][] {
  const count = Math.ceil(open.length / MAX_STACK_LAYERS);
  const groups: Layer[][] = [];
  for (let index = 0, next = 0; index < count; index += 1) {
    const size = Math.floor(open.length / count) + (index < open.length % count ? 1 : 0);
    groups.push(open.slice(next, next + size));
    next += size;
  }
  return groups.flatMap(withinLines);
}

function withinLines(group: Layer[]): Layer[][] {
  const out: Layer[][] = [];
  let lines = 0;
  for (const layer of group) {
    const last = out[out.length - 1];
    if (last && lines + linesOf(layer) <= MAX_STACK_LINES) {
      last.push(layer);
      lines += linesOf(layer);
    } else {
      out.push([layer]);
      lines = linesOf(layer);
    }
  }
  return out;
}

function none(reason: string): StackRunPlan {
  return { layers: null, lines: null, reason };
}
