/**
 * Reading boards for the views: boards from workspace metadata, what the overview shows, its order,
 * and the totals of open jobs. Nothing here draws or calls the app, so the tests load it as it is.
 */

import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { BOARD_KEY, JOB_STATES, parseBoard, putOff, shownState, waitsOnUser, type Board, type Job, type JobState } from "../shared/board";

/**
 * Boards read so far, by the stored value they were read from. The app hands out the same value
 * until the board changes, so a board is read once however many lists and counts look at it.
 */
const boards = new WeakMap<object, Board>();

/** The board stored in a workspace's metadata value, read once per value. */
export function boardOf(raw: unknown): Board {
  if (raw === null || typeof raw !== "object") return parseBoard(raw);
  let board = boards.get(raw);
  if (!board) {
    board = parseBoard(raw);
    boards.set(raw, board);
  }
  return board;
}

export const boardOfWorkspace = (workspace: Pick<PluginWorkspaceSnapshot, "metadata">) => boardOf(workspace.metadata[BOARD_KEY]);

/**
 * The workspaces the overview and its counts take in: not a helper's, and not being archived.
 * Archived workspaces are not in the app's list at all.
 */
export const listed = (workspace: Pick<PluginWorkspaceSnapshot, "background" | "archivingAt">) =>
  !workspace.background && !workspace.archivingAt;

/** Jobs by the state they are listed under: what the user put off counts among those set aside. */
export function countStates(jobs: readonly Job[], today: string): Record<JobState, number> {
  const counts = Object.fromEntries(JOB_STATES.map((state) => [state, 0])) as Record<JobState, number>;
  for (const job of jobs) counts[shownState(job, today)] += 1;
  return counts;
}

/** True when some text of the jobs may hold a `#123`, which needs the workspace's repository. */
export const mentionsReference = (jobs: readonly Job[]) => jobs.some((job) => /#\d/.test(job.note) || /#\d/.test(job.detail ?? ""));

/** Which jobs the overview's list shows: those that wait on the user now, or every open job. */
export type OverviewFilter = "waiting" | "all";

export const shownJobs = (board: Board, filter: OverviewFilter, today: string) =>
  board.jobs.filter((job) => (filter === "waiting" ? waitsOnUser(job.state) && !putOff(job, today) : job.state !== "done"));

/** Open jobs in the order of the board's sections, then by number. */
export const byState = (jobs: readonly Job[], today: string) => {
  const rank = (job: Job) => JOB_STATES.indexOf(shownState(job, today));
  return [...jobs].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
};

function attentionOf(board: Board, today: string) {
  let needsYou = 0;
  let toCheck = 0;
  let open = 0;
  let latest = "";
  for (const job of board.jobs) {
    if (job.state === "done") continue;
    open += 1;
    const state = shownState(job, today);
    if (state === "needs-you") needsYou += 1;
    if (state === "to-check") toCheck += 1;
    if (job.updatedAt > latest) latest = job.updatedAt;
  }
  return { needsYou, toCheck, open, latest };
}

/**
 * Workspaces that wait on the user most come first: more jobs waiting on a decision, then more
 * results to check, then more open jobs, then the latest change.
 */
export const byAttention =
  (today: string) =>
  (a: Pick<PluginWorkspaceSnapshot, "metadata">, b: Pick<PluginWorkspaceSnapshot, "metadata">): number => {
    const left = attentionOf(boardOfWorkspace(a), today);
    const right = attentionOf(boardOfWorkspace(b), today);
    return right.needsYou - left.needsYou || right.toCheck - left.toCheck || right.open - left.open || right.latest.localeCompare(left.latest);
  };

/**
 * One key per open job of a workspace, which names the state it is listed under first. A workspace
 * query puts the workspace in one group per key, so that counting the groups by state gives the
 * totals over every workspace (`totalsOf`).
 */
export const openJobKeys = (today: string) => (workspace: Pick<PluginWorkspaceSnapshot, "id" | "metadata">) =>
  boardOfWorkspace(workspace)
    .jobs.filter((job) => job.state !== "done")
    .map((job) => `${shownState(job, today)}|${workspace.id}|${job.id}`);

/** Totals of open jobs by state, from the keys of `openJobKeys`. */
export function totalsOf(keys: Iterable<string>): Record<JobState, number> {
  const totals = Object.fromEntries(JOB_STATES.map((state) => [state, 0])) as Record<JobState, number>;
  for (const key of keys) {
    const state = key.slice(0, key.indexOf("|"));
    if ((JOB_STATES as readonly string[]).includes(state)) totals[state as JobState] += 1;
  }
  return totals;
}

/** A job as the overview lays it out, from its group's key and title: see `jobEntryGroups`. */
export type JobEntry = {
  /** The state it is listed under. */
  state: JobState;
  updatedAt: string;
  projectId: string;
  projectName: string;
  workspaceId: string;
  id: number;
};

/**
 * One group per job of a workspace that the overview may show: every open job, and the done ones
 * when `done`. The overview lays jobs out across workspaces, by state, without reading each board:
 * the group's key carries what it sorts and groups them by, and the title the project's name.
 */
export function jobEntryGroups(
  workspace: Pick<PluginWorkspaceSnapshot, "id" | "projectId" | "projectDisplayName" | "metadata">,
  done: boolean,
  today: string,
): { key: string; title: string }[] {
  return boardOfWorkspace(workspace)
    .jobs.filter((job) => done || job.state !== "done")
    .map((job) => ({
      key: JSON.stringify([shownState(job, today), job.updatedAt, workspace.projectId ?? "", workspace.id, job.id]),
      title: workspace.projectDisplayName ?? "",
    }));
}

/** The job a group of `jobEntryGroups` stands for, or null for a key it did not make. */
export function entryOf(group: { key: string; title: string | null }): JobEntry | null {
  let parts: unknown;
  try {
    parts = JSON.parse(group.key);
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== 5) return null;
  const [state, updatedAt, projectId, workspaceId, id] = parts;
  if (!(JOB_STATES as readonly unknown[]).includes(state)) return null;
  if (typeof updatedAt !== "string" || typeof projectId !== "string" || typeof workspaceId !== "string" || typeof id !== "number") return null;
  return { state: state as JobState, updatedAt, projectId, projectName: group.title ?? "", workspaceId, id };
}

/** A project's open jobs on the overview, for its filter. */
export type ProjectCount = { projectId: string; name: string; count: number };

/** The projects with open jobs, those with the most first, then by name. */
export function projectCounts(entries: readonly JobEntry[]): ProjectCount[] {
  const counts = new Map<string, ProjectCount>();
  for (const entry of entries) {
    if (entry.state === "done") continue;
    const count = counts.get(entry.projectId) ?? { projectId: entry.projectId, name: entry.projectName, count: 0 };
    count.count += 1;
    counts.set(entry.projectId, count);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** How the overview's board groups the jobs in each column. */
export type Grouping = "none" | "workspace" | "project";

/** Jobs of one workspace or project in a column, or all of a column's jobs when they are not grouped. */
export type Lane = { key: string; entries: JobEntry[] };

/** A column of the overview's board: one state's jobs, in lanes. `hidden` counts the done jobs left out. */
export type Column = { state: JobState; count: number; hidden: number; lanes: Lane[] };

const latestFirst = (a: JobEntry, b: JobEntry) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id;

/**
 * The overview's board: a column for each of `states`, holding its jobs most recently changed first.
 * Grouped, a column holds a lane per workspace or project, in the order of `order` (workspace ids or
 * project ids; one not in it goes last). The done column holds the latest `doneLimit` jobs only.
 */
export function boardColumns(
  entries: readonly JobEntry[],
  states: readonly JobState[],
  grouping: Grouping,
  order: readonly string[],
  doneLimit: number,
): Column[] {
  const rank = new Map(order.map((key, index) => [key, index]));
  const laneOf = (entry: JobEntry) => (grouping === "workspace" ? entry.workspaceId : grouping === "project" ? entry.projectId : "");
  return states.map((state) => {
    const all = entries.filter((entry) => entry.state === state).sort(latestFirst);
    const kept = state === "done" ? all.slice(0, doneLimit) : all;
    const lanes = new Map<string, JobEntry[]>();
    for (const entry of kept) {
      const key = laneOf(entry);
      lanes.set(key, [...(lanes.get(key) ?? []), entry]);
    }
    const sorted = [...lanes.entries()]
      .map(([key, laneEntries]) => ({ key, entries: laneEntries }))
      .sort((a, b) => (rank.get(a.key) ?? order.length) - (rank.get(b.key) ?? order.length));
    return { state, count: all.length, hidden: all.length - kept.length, lanes: sorted };
  });
}
