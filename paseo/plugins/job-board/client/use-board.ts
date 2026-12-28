import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useRpc, useSubscription, useWorkspace, useWorkspaces, type WorkspaceRef } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMutation } from "@tanstack/react-query";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import {
  BOARD_KEY,
  makePlanRpc,
  planJobRpc,
  planStatusSubscription,
  tickJobsRpc,
  tickedByUser,
  untickJobsRpc,
  type Board,
  type JobState,
  type PlanMove,
  type PlanStatus,
  type UntickResult,
} from "../shared/board";
import { dayLabel, dayOf } from "../shared/day";
import { boardOf, boardOfWorkspace, byAttention, entryOf, jobEntryGroups, listed, openJobKeys, totalsOf, type JobEntry } from "./board-data";
import { errorText, untickText } from "./format";
import { perWorkspace, refKey, todayEntryOf, todayKeys, todayLists, type JobRef, type TodayLists } from "./today-data";

/**
 * The board of a workspace, read from the workspace metadata that the app already keeps in sync,
 * so it updates as agents change it without polling.
 */
export function useBoard(workspaceId: string | undefined): Board {
  const raw = useWorkspace(workspaceId ?? "", (workspace) => workspace.metadata[BOARD_KEY] ?? null);
  return useMemo(() => boardOf(raw), [raw]);
}

/**
 * Today, as the board counts days (`dayOf`). One clock serves every badge, card and page that asks,
 * and they draw again only when the day turns.
 */
let day = dayOf(new Date());
const dayListeners = new Set<() => void>();
let dayClock: ReturnType<typeof setInterval> | null = null;

function onDay(listener: () => void): () => void {
  dayListeners.add(listener);
  dayClock ??= setInterval(readDay, 60_000);
  return () => {
    dayListeners.delete(listener);
    if (dayListeners.size === 0 && dayClock !== null) {
      clearInterval(dayClock);
      dayClock = null;
    }
  };
}

function readDay(): string {
  const now = dayOf(new Date());
  if (now !== day) {
    day = now;
    for (const listener of dayListeners) listener();
  }
  return day;
}

export const useToday = (): string => useSyncExternalStore(onDay, () => day);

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
  const onError = (error: unknown) => toast.error(errorText(error));
  const tick = useMutation({
    // The workspace comes back with the jobs, as the view may be on another one's job by then.
    mutationFn: async (ids: number[]): Promise<Ticked> => ({ workspaceId, ids: (await tickJobs({ workspaceId, ids })).ticked }),
    onSuccess: (ticked) => {
      if (ticked.ids.length > 0) onTicked?.(ticked);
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
 * Marks jobs of several workspaces done at once, one call per workspace. `onTicked` is told the jobs
 * that became done, also when some workspace's call failed, which the user is told as well.
 */
export function useTickAll(onTicked: (ticked: Ticked[]) => void): { run: (jobs: readonly Ticked[]) => void; pending: boolean } {
  const tickJobs = useRpc(tickJobsRpc);
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: async (jobs: readonly Ticked[]) => {
      const results = await Promise.allSettled(
        jobs.map(async ({ workspaceId, ids }) => ({ workspaceId, ids: (await tickJobs({ workspaceId, ids: [...ids] })).ticked })),
      );
      const done = results.flatMap((result) => (result.status === "fulfilled" && result.value.ids.length > 0 ? [result.value] : []));
      const failed = results.find((result) => result.status === "rejected");
      return { done, error: failed ? errorText(failed.reason) : null };
    },
    onSuccess: ({ done, error }) => {
      if (done.length > 0) onTicked(done);
      if (error) toast.error(error);
    },
  });
  return { run: mutation.mutate, pending: mutation.isPending };
}

/** What the user ticked done on a page, which goes back the latest first. */
export type Undo = {
  /** Takes in the jobs ticked done at once. */
  add: (ticked: readonly Ticked[]) => void;
  /** Forgets every tick, as when the page no longer offers to take them back. */
  clear: () => void;
  /** The jobs `undo` puts back: the last ones ticked at once that are still done by the user's tick. */
  jobs: readonly (JobRef & { title: string })[];
  undo: () => void;
  pending: boolean;
};

export function useUndo(): Undo {
  const untickJobs = useRpc(untickJobsRpc);
  const toast = useToast();
  const [ticks, setTicks] = useState<readonly (readonly Ticked[])[]>([]);
  const add = useCallback((ticked: readonly Ticked[]) => setTicks((before) => [...before, ticked]), []);
  const clear = useCallback(() => setTicks((before) => (before.length === 0 ? before : [])), []);
  const groups = useWorkspaces({
    where: (workspace) => ticks.some((ticked) => ticked.some((jobs) => jobs.workspaceId === workspace.id)),
    groupBy: (workspace) => {
      const ids = ticks.flat().flatMap((jobs) => (jobs.workspaceId === workspace.id ? jobs.ids : []));
      return boardOfWorkspace(workspace)
        .jobs.filter((job) => ids.includes(job.id) && tickedByUser(job))
        .map((job) => ({ key: refKey({ workspaceId: workspace.id, id: job.id }), title: job.title }));
    },
  });
  const jobs = useMemo(() => {
    const titles = new Map(groups.map((group) => [group.key, group.title ?? ""]));
    const refs = ticks.map((ticked) => ticked.flatMap(({ workspaceId, ids }) => ids.map((id) => ({ workspaceId, id }))));
    const last = refs.map((each) => each.filter((ref) => titles.has(refKey(ref)))).findLast((each) => each.length > 0);
    return (last ?? []).map((ref) => ({ ...ref, title: titles.get(refKey(ref)) ?? "" }));
  }, [groups, ticks]);
  const mutation = useMutation({
    mutationFn: async () => {
      const results = await Promise.all(perWorkspace(jobs).map((each) => untickJobs(each)));
      return results.reduce<UntickResult>(
        (all, one) => ({ restored: [...all.restored, ...one.restored], kept: [...all.kept, ...one.kept] }),
        { restored: [], kept: [] },
      );
    },
    onSuccess: (result) => {
      if (result.kept.length === 0) toast.show(untickText(result), { variant: "success" });
      else toast.show(untickText(result), { variant: "warning", durationMs: 6000 });
    },
    onError: (error: unknown) => toast.error(errorText(error)),
  });
  return { add, clear, jobs, undo: () => mutation.mutate(), pending: mutation.isPending };
}

/**
 * Open jobs by state over every workspace the app lists (`listed`). The workspace
 * query puts each workspace in one group per open job (`openJobKeys`); the groups' keys give the
 * totals. The query hands back the same groups until they change, so the totals are counted again
 * only then.
 */
export function useJobTotals(): Record<JobState, number> {
  const today = useToday();
  const groups = useWorkspaces({ where: listed, groupBy: openJobKeys(today) });
  return useMemo(() => totalsOf(groups.map((group) => group.key)), [groups]);
}

/** The day's list over every workspace the app lists, and each workspace's ref. */
export function useTodayLists(): { today: string; lists: TodayLists; workspaces: Map<string, WorkspaceRef> } {
  const today = useToday();
  const groups = useWorkspaces({ where: listed, groupBy: (workspace) => todayKeys(workspace, today) });
  return useMemo(() => {
    const entries = [];
    const workspaces = new Map<string, WorkspaceRef>();
    for (const group of groups) {
      const entry = todayEntryOf(group.key);
      if (!entry) continue;
      entries.push(entry);
      if (!workspaces.has(entry.workspaceId)) workspaces.set(entry.workspaceId, group.items[0]);
    }
    return { today, lists: todayLists(entries), workspaces };
  }, [groups, today]);
}

/**
 * Moves a job in the day's plan for the user, through the daemon. `pending` while one is under way.
 * A job put off leaves the list, so the user is told until when.
 */
export function usePlanMove(workspaceId: string, id: number): { move: (move: PlanMove) => void; pending: boolean } {
  const planJob = useRpc(planJobRpc);
  const toast = useToast();
  const today = useToday();
  const mutation = useMutation({
    mutationFn: (move: PlanMove) => planJob({ workspaceId, id, day: today, move }),
    onSuccess: (_, move) => {
      if (move.to === "later") toast.show(`ジョブ ${id} を、${dayLabel(move.until, today)}まであとでにしました`, { variant: "success" });
    },
    onError: (error: unknown) => toast.error(errorText(error)),
  });
  return { move: mutation.mutate, pending: mutation.isPending };
}

/** Puts several jobs off, each until its own day. The user is told how many, and of the first failure. */
export function usePutOffAll(): { run: (jobs: readonly (JobRef & { until: string })[]) => void; pending: boolean } {
  const planJob = useRpc(planJobRpc);
  const toast = useToast();
  const today = useToday();
  const mutation = useMutation({
    mutationFn: async (jobs: readonly (JobRef & { until: string })[]) => {
      const results = await Promise.allSettled(
        jobs.map(({ workspaceId, id, until }) => planJob({ workspaceId, id, day: today, move: { to: "later", until } })),
      );
      const failed = results.find((result) => result.status === "rejected");
      return {
        moved: results.filter((result) => result.status === "fulfilled").length,
        error: failed ? errorText(failed.reason) : null,
      };
    },
    onSuccess: ({ moved, error }) => {
      if (error) toast.error(error);
      else toast.show(`${moved} 件をあとでにしました`, { variant: "success" });
    },
  });
  return { run: mutation.mutate, pending: mutation.isPending };
}

/**
 * The AI's plan of the day: how it is coming along, which the daemon tells as it changes, and a
 * function that asks for one, with what the user has to say about the day. The jobs it places reach
 * the lists by themselves, as any change of a board does.
 */
export function usePlanMaker(): { status: PlanStatus | null; make: (note: string) => void; starting: boolean } {
  const makePlan = useRpc(makePlanRpc);
  const toast = useToast();
  const today = useToday();
  const [status, setStatus] = useState<PlanStatus | null>(null);
  useSubscription(planStatusSubscription, {}, setStatus);
  const mutation = useMutation({
    mutationFn: (note: string) => makePlan({ day: today, note }),
    onError: (error: unknown) => toast.error(errorText(error)),
  });
  return { status: status?.day === today ? status : null, make: mutation.mutate, starting: mutation.isPending };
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
  const today = useToday();
  const groups = useWorkspaces({ where, orderBy: byAttention(today), groupBy: (workspace) => jobEntryGroups(workspace, done, today) });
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
