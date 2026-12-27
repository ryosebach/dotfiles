import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useRpc, useWorkspace, useWorkspaces, type WorkspaceRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useMemo } from "react";
import { BOARD_KEY, tickJobsRpc, untickJobsRpc, type Board, type JobState } from "../shared/board";
import { boardOf, byAttention, entryOf, jobEntryGroups, listed, openJobKeys, totalsOf, type JobEntry } from "./board-data";
import { untickText } from "./format";

/**
 * The board of a workspace, read from the workspace metadata that the app already keeps in sync,
 * so it updates as agents change it without polling.
 */
export function useBoard(workspaceId: string | undefined): Board {
  const raw = useWorkspace(workspaceId ?? "", (workspace) => workspace.metadata[BOARD_KEY] ?? null);
  return useMemo(() => boardOf(raw), [raw]);
}

/** The jobs of a workspace that the user ticked done at once. */
export type Ticked = { workspaceId: string; ids: readonly number[] };

export type Tick = {
  /** Marks jobs done. */
  run: (ids: number[]) => void;
  /** Puts jobs the user marked done back in the state they had before. */
  undo: (ids: number[]) => void;
  /** The jobs either is under way for. */
  pending: readonly number[];
};

/**
 * Marks jobs done for the user, and takes that back, through the daemon, which saves the board; the
 * views then update from the metadata. `onTicked` is told the jobs once they are done, also when the
 * card they were ticked on is gone by then, so the page can offer to put them back (`UndoBar`).
 */
export function useTick(workspaceId: string, onTicked?: (ticked: Ticked) => void): Tick {
  const tickJobs = useRpc(tickJobsRpc);
  const untickJobs = useRpc(untickJobsRpc);
  const toast = useToast();
  const onError = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error));
  const tick = useMutation({
    mutationFn: (ids: number[]) => tickJobs({ workspaceId, ids }),
    onSuccess: ({ ticked }) => {
      if (ticked.length > 0) onTicked?.({ workspaceId, ids: ticked });
    },
    onError,
  });
  const untick = useMutation({
    mutationFn: (ids: number[]) => untickJobs({ workspaceId, ids }),
    onSuccess: (result) => {
      if (result.kept.length === 0) toast.show(untickText(result), { variant: "success" });
      else toast.show(untickText(result), { variant: "warning", durationMs: 6000 });
    },
    onError,
  });
  return {
    run: (ids) => tick.mutate(ids),
    undo: (ids) => untick.mutate(ids),
    pending: [...(tick.isPending ? tick.variables : []), ...(untick.isPending ? untick.variables : [])],
  };
}

/**
 * Open jobs by state over every workspace the app lists (`listed`). The workspace
 * query puts each workspace in one group per open job (`openJobKeys`); the groups' keys give the
 * totals. The query hands back the same groups until they change, so the totals are counted again
 * only then.
 */
export function useJobTotals(): Record<JobState, number> {
  const groups = useWorkspaces({ where: listed, groupBy: openJobKeys });
  return useMemo(() => totalsOf(groups.map((group) => group.key)), [groups]);
}

/**
 * The jobs of the workspaces `where` takes in, laid out by `jobEntryGroups`: every open job, and
 * the done ones when `done`. `entries` go workspace by workspace, those that wait on the user most
 * first; `workspaces` holds each workspace's ref, in that order.
 */
export function useJobEntries(
  where: (workspace: PluginWorkspaceSnapshot) => boolean,
  done: boolean,
): { entries: JobEntry[]; workspaces: Map<string, WorkspaceRef> } {
  const groups = useWorkspaces({ where, orderBy: byAttention, groupBy: (workspace) => jobEntryGroups(workspace, done) });
  return useMemo(() => {
    const entries: JobEntry[] = [];
    const workspaces = new Map<string, WorkspaceRef>();
    for (const group of groups) {
      const entry = entryOf(group);
      if (!entry) continue;
      entries.push(entry);
      if (!workspaces.has(entry.workspaceId)) workspaces.set(entry.workspaceId, group.items[0]);
    }
    return { entries, workspaces };
  }, [groups]);
}
