/**
 * Pull requests of one GitHub stack, kept together in a list. A stack reads as GitHub draws it:
 * the top layer first, the layer on the base branch last.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { PrSummary, Stack } from "../shared/contracts";

/** Where a row sits in its stack group: drawn as one connected run. */
export type StackPlace = { position: number; size: number; first: boolean; last: boolean };

export type StackedPr = { pr: PrSummary; stack: StackPlace | null };

/**
 * The list order with each stack's pull requests side by side, at the place of the stack's first
 * pull request in the given order, top layer first.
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
    const members = [...(groups.get(pr.stack.id) ?? [])].sort((a, b) => (b.stack?.position ?? 0) - (a.stack?.position ?? 0));
    members.forEach((member, index) =>
      out.push({
        pr: member,
        stack: { position: member.stack?.position ?? 0, size: member.stack?.size ?? 0, first: index === 0, last: index === members.length - 1 },
      }),
    );
  }
  return out;
}

/** The pull request one layer below (-1) or above (+1), if the stack has one. */
export function stackNeighbor(stack: Stack | null | undefined, position: number | null | undefined, step: 1 | -1): number | null {
  if (!stack || position == null) return null;
  return stack.entries.find((entry) => entry.position === position + step)?.number ?? null;
}
