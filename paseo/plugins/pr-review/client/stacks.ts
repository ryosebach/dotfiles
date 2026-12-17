/**
 * Pull requests of one GitHub stack, kept together in a list, from the bottom layer, on the base
 * branch, up to the top: the order they were stacked in, and the order to review them in.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { PrSummary, Stack } from "../shared/contracts";

/** Where a row sits in its stack group: drawn as one connected run. */
export type StackPlace = { position: number; size: number; first: boolean; last: boolean };

export type StackedPr = { pr: PrSummary; stack: StackPlace | null };

/**
 * The list order with each stack's pull requests side by side, at the place of the stack's first
 * pull request in the given order, bottom layer first.
 */
export function withStacks(prs: readonly PrSummary[]): StackedPr[] {
  const groups = new Map<string, PrSummary[]>();
  for (const pr of prs) if (pr.stack) groups.set(pr.stack.id, [...(groups.get(pr.stack.id) ?? []), pr]);
  const placed = new Set<string>();
  const out: StackedPr[] = [];
  for (const pr of prs) {
    if (!pr.stack) {
      out.push({ pr, stack: null });
      continue;
    }
    if (placed.has(pr.stack.id)) continue;
    placed.add(pr.stack.id);
    const members = [...(groups.get(pr.stack.id) ?? [])].sort((a, b) => (a.stack?.position ?? 0) - (b.stack?.position ?? 0));
    members.forEach((member, index) =>
      out.push({
        pr: member,
        stack: { position: member.stack?.position ?? 0, size: member.stack?.size ?? 0, first: index === 0, last: index === members.length - 1 },
      }),
    );
  }
  return out;
}

/**
 * The layer `step` layers above (positive) or below (negative) a position, by the stack's own order.
 * Pull request numbers say nothing about the order, and positions are not assumed to be gapless.
 */
export function stackLayer(stack: Stack | null | undefined, position: number | null | undefined, step: number): Stack["entries"][number] | null {
  if (!stack || position == null) return null;
  const layers = [...stack.entries].sort((a, b) => a.position - b.position);
  const index = layers.findIndex((entry) => entry.position === position);
  return index < 0 ? null : (layers[index + step] ?? null);
}

/** The pull request one layer below (-1) or above (+1), if the stack has one. */
export function stackNeighbor(stack: Stack | null | undefined, position: number | null | undefined, step: 1 | -1): number | null {
  return stackLayer(stack, position, step)?.number ?? null;
}
