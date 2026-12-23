import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useRpc, useWorkspace, useWorkspaces, type WorkspaceRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useMemo } from "react";
import { BOARD_KEY, tickJobsRpc, type Board, type JobState } from "../shared/board";
import { boardOf, byAttention, entryOf, jobEntryGroups, listed, openJobKeys, totalsOf, type JobEntry } from "./board-data";

/**
 * The board of a workspace, read from the workspace metadata that the app already keeps in sync,
 * so it updates as agents change it without polling.
 */
export function useBoard(workspaceId: string | undefined): Board {
  const raw = useWorkspace(workspaceId ?? "", (workspace) => workspace.metadata[BOARD_KEY] ?? null);
  return useMemo(() => boardOf(raw), [raw]);
}

export type Tick = { run: (ids: number[]) => void; pending: readonly number[] };

/** Marks jobs done through the daemon, which saves the board; the views then update from the metadata. */
export function useTick(workspaceId: string): Tick {
  const tickJobs = useRpc(tickJobsRpc);
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: (ids: number[]) => tickJobs({ workspaceId, ids }),
    onError: (error) => toast.error(error instanceof Error ? error.message : String(error)),
  });
  return { run: (ids) => mutation.mutate(ids), pending: mutation.isPending ? (mutation.variables ?? []) : [] };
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
