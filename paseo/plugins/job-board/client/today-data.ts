/**
 * The day's list over every workspace: which section each job stands in, their order, and how far
 * the day has come. Nothing here draws or calls the app, so the tests load it as it is.
 */

import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { JOB_STATES, putOff, waitsOnUser, type Job, type JobState } from "../shared/board";
import { addDays, dayOf } from "../shared/day";
import { boardOfWorkspace } from "./board-data";

/**
 * The sections of the day's list.
 * - goal, quick, close, later: as the day's plan has them (`LANES`).
 * - open: waits on the user and has no place in the day's plan yet.
 * - off: put off until a later day.
 * - handled: the user ticked it done or replied to it that day.
 */
export const TODAY_SECTIONS = ["goal", "quick", "close", "later", "open", "off", "handled"] as const;
export type TodaySection = (typeof TODAY_SECTIONS)[number];

/** Whether the user ticked the job done or replied to it on a day, and nothing took that back. */
function handledOn(job: Job, day: string): boolean {
  const last = job.history?.findLast((entry) => entry.by === null);
  return last !== undefined && !last.undone && dayOf(new Date(last.at)) === day;
}

/**
 * The section a job stands in on a day, or null when it is not on the day's list. A proposal to close
 * a job or to put it off falls once an agent has moved the job on, as it was made for how it stood.
 */
export function sectionOf(job: Job, today: string): TodaySection | null {
  if (!waitsOnUser(job.state)) return handledOn(job, today) ? "handled" : null;
  if (putOff(job, today)) return "off";
  const { plan } = job;
  if (plan?.day !== today) return "open";
  const proposal = plan.lane === "close" || plan.lane === "later";
  return proposal && plan.moved ? "open" : plan.lane;
}

/** Why the AI put a job where it stands on a day, for as long as that holds: until an agent moves the job on. */
export function reasonOf(job: Job, today: string): string | null {
  const { plan } = job;
  return plan?.day === today && !plan.moved && waitsOnUser(job.state) ? (plan.why ?? null) : null;
}

/** A job on the day's list, as its workspace group's key carries it: see `todayKeys`. */
export type TodayEntry = {
  section: TodaySection;
  workspaceId: string;
  id: number;
  state: JobState;
  updatedAt: string;
  /** Position in its lane; 0 where the plan does not place it. */
  order: number;
  minutes: number | null;
  /** On how many days it has been a goal or a quick one, today included; 0 when on none. */
  days: number;
  /** True for a job that was on the list of an earlier day and was left over. */
  carried: boolean;
  /** The day a job the plan would put off is put off until; null for any other. */
  until: string | null;
};

/** One key per job of a workspace that is on the day's list, for a workspace query to group by. */
export function todayKeys(workspace: Pick<PluginWorkspaceSnapshot, "id" | "metadata">, today: string): string[] {
  return boardOfWorkspace(workspace).jobs.flatMap((job) => {
    const section = sectionOf(job, today);
    if (!section) return [];
    const { plan } = job;
    const wasOn = plan !== undefined && (plan.lane === "goal" || plan.lane === "quick");
    const carried = section === "open" && wasOn && plan.day < today;
    const until = section === "later" ? (plan?.until ?? addDays(today, 1)) : null;
    const place = [plan?.order ?? 0, plan?.minutes ?? null, wasOn ? plan.days : 0, carried, until];
    return [JSON.stringify([section, workspace.id, job.id, job.state, job.updatedAt, ...place])];
  });
}

/** The job a key of `todayKeys` stands for, or null for a key it did not make. */
export function todayEntryOf(key: string): TodayEntry | null {
  let parts: unknown;
  try {
    parts = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(parts) || parts.length !== 10) return null;
  const [section, workspaceId, id, state, updatedAt, order, minutes, days, carried, until] = parts;
  if (!(TODAY_SECTIONS as readonly unknown[]).includes(section) || !(JOB_STATES as readonly unknown[]).includes(state)) return null;
  return { section, workspaceId, id, state, updatedAt, order, minutes, days, carried, until } as TodayEntry;
}

export type TodayLists = Record<TodaySection, TodayEntry[]>;

const byTime = (a: TodayEntry, b: TodayEntry) => a.updatedAt.localeCompare(b.updatedAt) || a.id - b.id;
const byOrder = (a: TodayEntry, b: TodayEntry) => a.order - b.order || byTime(a, b);

/**
 * Unplaced jobs: those left over from an earlier day first, the longest carried at the top, then
 * those that wait on a decision, then the ones that have waited longest.
 */
const unplaced = (a: TodayEntry, b: TodayEntry) =>
  Number(b.carried) - Number(a.carried) || b.days - a.days || JOB_STATES.indexOf(a.state) - JOB_STATES.indexOf(b.state) || byTime(a, b);

/** The day's list, each section in its order. */
export function todayLists(entries: Iterable<TodayEntry>): TodayLists {
  const lists = Object.fromEntries(TODAY_SECTIONS.map((section) => [section, []])) as unknown as TodayLists;
  for (const entry of entries) lists[entry.section].push(entry);
  for (const section of ["goal", "quick", "close", "later"] as const) lists[section].sort(byOrder);
  lists.open.sort(unplaced);
  lists.off.sort(byTime);
  lists.handled.sort((a, b) => byTime(b, a));
  return lists;
}

/** How far the day has come: jobs handled, jobs left, and the minutes the goals and quick ones may take. */
export type Progress = { handled: number; left: number; minutes: number; untimed: number };

export function progressOf(lists: TodayLists): Progress {
  const timed = [...lists.goal, ...lists.quick];
  return {
    handled: lists.handled.length,
    left: lists.goal.length + lists.quick.length + lists.close.length + lists.later.length + lists.open.length,
    minutes: timed.reduce((sum, entry) => sum + (entry.minutes ?? 0), 0),
    untimed: timed.filter((entry) => entry.minutes === null).length,
  };
}

/** "45 分", "1 時間", "1 時間 25 分". */
export function minutesText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} 分`;
  return rest === 0 ? `${hours} 時間` : `${hours} 時間 ${rest} 分`;
}

/** The order that puts a job last in a lane. */
export const orderLast = (lane: readonly TodayEntry[]) => (lane.length === 0 ? 1 : Math.max(...lane.map((entry) => entry.order)) + 1);

/** The order that moves the job at `index` of a lane one up, or null when it is the first. */
export function orderUp(lane: readonly TodayEntry[], index: number): number | null {
  if (index <= 0) return null;
  const above = lane[index - 1].order;
  return index === 1 ? above - 1 : (lane[index - 2].order + above) / 2;
}

/** The order that moves the job at `index` of a lane one down, or null when it is the last. */
export function orderDown(lane: readonly TodayEntry[], index: number): number | null {
  if (index < 0 || index >= lane.length - 1) return null;
  const below = lane[index + 1].order;
  return index === lane.length - 2 ? below + 1 : (below + lane[index + 2].order) / 2;
}

/** A job by its workspace, as a day's list goes over several. */
export type JobRef = { workspaceId: string; id: number };
export const refKey = ({ workspaceId, id }: JobRef) => `${workspaceId}:${id}`;

/** Jobs gone through one after another: the one the user is at, and those left as they are, by `refKey`. */
export type Queue = { jobs: readonly JobRef[]; at: number; skipped: ReadonlySet<string> };

/**
 * The jobs the user goes through next: the day's goals and quick ones, or, when there are none, the
 * ones not placed yet, so that a day without a plan can be gone through as well.
 */
export function workOf(lists: TodayLists): readonly TodayEntry[] {
  const planned = [...lists.goal, ...lists.quick];
  return planned.length > 0 ? planned : lists.open;
}

/** The jobs of the day that still wait on the user, by `refKey`. */
const waitingOf = (lists: TodayLists) => new Set([...lists.goal, ...lists.quick, ...lists.close, ...lists.later, ...lists.open].map(refKey));

/** The queue at its next job, passing over those that no longer wait on the user, or null at its end. */
export function nextInQueue(queue: Queue, lists: TodayLists): Queue | null {
  const waiting = waitingOf(lists);
  const at = queue.jobs.findIndex((job, index) => index > queue.at && waiting.has(refKey(job)));
  return at < 0 ? null : { ...queue, at };
}

/** The queue back at the job before that still waits on the user, or null when there is none. */
export function previousInQueue(queue: Queue, lists: TodayLists): Queue | null {
  const waiting = waitingOf(lists);
  const at = queue.jobs.findLastIndex((job, index) => index < queue.at && waiting.has(refKey(job)));
  return at < 0 ? null : { ...queue, at };
}

/** Jobs of several workspaces, gathered per workspace. */
export function perWorkspace(jobs: readonly JobRef[]): { workspaceId: string; ids: number[] }[] {
  const ids = new Map<string, number[]>();
  for (const job of jobs) ids.set(job.workspaceId, [...(ids.get(job.workspaceId) ?? []), job.id]);
  return [...ids].map(([workspaceId, each]) => ({ workspaceId, ids: each }));
}
