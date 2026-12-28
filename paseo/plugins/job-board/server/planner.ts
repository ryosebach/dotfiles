import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { BOARD_KEY, LIMITS, parseBoard, putOff, waitsOnUser, type Job, type PlanStatus } from "../shared/board";
import { pullRequestOf } from "../shared/links";
import { correctionText, planPrompt, readPlan, type Group, type Place, type Placed, type Reading } from "./plan-text";
import { pullStates } from "./pulls";
import { applyPlan, type PlannedJob } from "./reducer";
import { updateBoard } from "./store";
import { openWorkspaces } from "./workspaces";

type Paseo = PluginHandlerContext["paseo"];

/**
 * The AI's plan of a day. When the user asks for one, a helper agent reads every job that waits on
 * the user and answers with a place for each, which the plugin puts on the boards. The agent works in
 * a hidden workspace of its own, in an empty folder, and has no tool at all: all it can do is write
 * an answer, and all an answer can do is place jobs on the day's list, where the user takes or leaves
 * them. One plan is made at a time.
 */

/** How long the agent may take for an answer, in milliseconds. */
const ANSWER_MS = 5 * 60_000;
/** Jobs the agent is asked to place at most, those that changed last. The rest stays unplaced. */
const MOST = 80;
/** Workspace metadata key that marks the agent's workspace, so that one left behind is found again. */
const PLANNER_KEY = "job-board.planner";
const TITLE = "今日の案";

const IDLE: PlanStatus = { state: "idle", day: null, at: null, planned: 0, error: null };
let status = IDLE;
const watchers = new Set<(status: PlanStatus) => void>();

function say(next: PlanStatus): void {
  status = next;
  for (const watcher of watchers) watcher(next);
}

/** Tells the status as it is, then each time it changes, until `signal` aborts. */
export function watchPlan(push: (status: PlanStatus) => Promise<void>, signal: AbortSignal): void {
  // An app that is gone by the time it is told needs no word.
  const watcher = (next: PlanStatus) => void push(next).catch(() => undefined);
  watchers.add(watcher);
  signal.addEventListener("abort", () => watchers.delete(watcher), { once: true });
  watcher(status);
}

/** Starts a plan of `day`, unless one is being made, and returns at once. The errors are for the user. */
export function makePlan(paseo: Paseo, day: string, note: string): PlanStatus {
  if (status.state === "running") return status;
  const now = () => new Date().toISOString();
  say({ state: "running", day, at: now(), planned: 0, error: null });
  void plan(paseo, day, note).then(
    (planned) => say({ state: "done", day, at: now(), planned, error: null }),
    (error: unknown) => {
      console.error("[job-board] Could not plan the day", error);
      say({ state: "failed", day, at: now(), planned: 0, error: error instanceof Error ? error.message : String(error) });
    },
  );
  return status;
}

type Material = {
  /** The jobs to place, by workspace. */
  groups: Group[];
  /** The jobs the user has placed for the day. */
  placed: Placed[];
  /** The project of the first of those workspaces, under which the agent's own one goes. */
  projectId: string | null;
};

/** The jobs that wait on the user and are not put off, over every workspace. */
export async function materialOf(paseo: Paseo, day: string): Promise<Material> {
  const waiting: { workspaceId: string; title: string; project: string | null; projectId: string | null; job: Job }[] = [];
  const placed: Placed[] = [];
  for (const workspace of await openWorkspaces(paseo)) {
    for (const job of parseBoard(workspace.metadata?.[BOARD_KEY]).jobs) {
      if (!waitsOnUser(job.state) || putOff(job, day)) continue;
      if (job.plan?.day === day && job.plan.by === "user") placed.push({ title: job.title, lane: job.plan.lane, order: job.plan.order });
      else {
        const { id, title, name, projectDisplayName: project, projectId } = workspace;
        waiting.push({ workspaceId: id, title: title || name, project, projectId, job });
      }
    }
  }
  waiting.sort((a, b) => b.job.updatedAt.localeCompare(a.job.updatedAt));
  const groups = new Map<string, Group>();
  for (const { workspaceId, title, project, job } of waiting.slice(0, MOST)) {
    const group = groups.get(workspaceId) ?? { workspaceId, title, project, candidates: [] };
    groups.set(workspaceId, group);
    group.candidates.push({ key: "", job });
  }
  let next = 1;
  for (const { candidates } of groups.values()) for (const candidate of candidates) candidate.key = `k${next++}`;
  return { groups: [...groups.values()], placed, projectId: waiting[0]?.projectId ?? null };
}

/** The places as the boards take them, per workspace. In a lane, the jobs the user placed come first. */
export function plannedJobs(groups: readonly Group[], placed: readonly Placed[], places: readonly Place[]): Map<string, PlannedJob[]> {
  const jobs = new Map(groups.flatMap((group) => group.candidates.map(({ key, job }) => [key, { workspaceId: group.workspaceId, job }] as const)));
  const orders = new Map<string, number>();
  for (const { lane, order } of placed) orders.set(lane, Math.max(orders.get(lane) ?? 0, Math.ceil(order)));
  const planned = new Map<string, PlannedJob[]>(groups.map((group) => [group.workspaceId, []]));
  for (const { key, lane, why, minutes, until } of places) {
    const found = jobs.get(key);
    if (!found) continue;
    const { id, state, note } = found.job;
    const order = (orders.get(lane) ?? 0) + 1;
    orders.set(lane, order);
    planned.get(found.workspaceId)?.push({ id, lane, order, why, minutes, until, read: { state, note } });
  }
  return planned;
}

async function plan(paseo: Paseo, day: string, note: string): Promise<number> {
  const { groups, placed, projectId } = await materialOf(paseo, day);
  const candidates = groups.flatMap((group) => group.candidates);
  if (candidates.length === 0) {
    throw new Error(placed.length > 0 ? "待っているジョブは、すべてあなたが分けたあとです。" : "待っているジョブがありません。");
  }
  const goals = Math.max(0, LIMITS.goals - placed.filter(({ lane }) => lane === "goal").length);
  const refs = candidates.flatMap(({ job }) => (job.links ?? []).flatMap((link) => pullRequestOf(link.url) ?? []));
  const prompt = planPrompt({ day, now: new Date(), note, goals, groups, placed, pulls: await pullStates(refs) });
  const titles = new Map(candidates.map(({ key, job }) => [key, job.title]));
  const places = await askPlanner(paseo, projectId, prompt, (answer) => readPlan(answer, titles, day, goals));
  let count = 0;
  let failure: unknown = null;
  for (const [workspaceId, planned] of plannedJobs(groups, placed, places)) {
    try {
      count += (await updateBoard(paseo, workspaceId, (board) => applyPlan(board, planned, day))).placed;
    } catch (error) {
      // A workspace archived in the meantime takes its jobs along; the others keep their places.
      failure = error;
    }
  }
  if (count === 0 && failure) throw failure;
  return count;
}

/** The folder the agent works in, which holds its settings and nothing else. */
const folder = () => join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "job-board", "planner");

/**
 * The agent's Claude Code settings, written before it starts. Deny rules win over the allow rules of
 * the user's own settings, so no tool is left to it, whatever the user lets run unasked: a job's text
 * may quote someone who would have it do something else.
 */
export const PLANNER_SETTINGS = {
  disableAllHooks: true,
  disableClaudeAiConnectors: true,
  permissions: { defaultMode: "default", allow: [], deny: ["*"] },
};

async function prepareFolder(): Promise<string> {
  const path = folder();
  await mkdir(join(path, ".claude"), { recursive: true });
  await writeFile(join(path, ".claude", "settings.local.json"), `${JSON.stringify(PLANNER_SETTINGS, null, 2)}\n`);
  return path;
}

/** The model that plans when Paseo's list of models cannot be read. */
const FALLBACK_MODEL = "claude-sonnet-5-6";
/** With less thought, the goals differ from one plan to the next; with more, they come out the same in twice the time. */
const EFFORT = "medium";

type ListedModel = { id: string; legacy?: boolean; thinkingOptions?: readonly { id: string }[] | null };

/** The model that plans, of those Paseo lists for Claude, newest first: a Sonnet, as the user waits for the plan. */
export function plannerModel(listed: readonly ListedModel[]): { provider: string; thinkingOptionId?: string } {
  const model = listed.find(({ id, legacy }) => /^claude-sonnet-\d+(?:-\d+)*$/.test(id) && !legacy);
  if (!model) return { provider: `claude/${FALLBACK_MODEL}` };
  return { provider: `claude/${model.id}`, ...(model.thinkingOptions?.some(({ id }) => id === EFFORT) ? { thinkingOptionId: EFFORT } : {}) };
}

/** Archives the agent's workspaces left behind when the plugin was stopped while it planned. */
async function sweep(paseo: Paseo): Promise<void> {
  const { entries } = await paseo.workspaces.list({ includeBackground: true, filter: { includeBackground: true }, page: { limit: 200 } });
  for (const workspace of entries) {
    if (workspace.metadata?.[PLANNER_KEY] && !workspace.archivingAt) await paseo.workspaces.archive(workspace.id).catch(() => undefined);
  }
}

type Finished = { status: string; error: string | null; lastMessage: string | null };

function answerOf(result: Finished): string {
  if (result.status === "timeout") throw new Error("時間内に、AI の答えがありませんでした。");
  if (result.status !== "idle") throw new Error(result.error || "AI が、途中で止まりました。");
  return result.lastMessage ?? "";
}

/**
 * Asks the agent, and once more when its answer does not hold. What still does not hold is left out,
 * and its jobs stay unplaced. The agent and its workspace are gone afterwards, however it went.
 */
async function askPlanner(paseo: Paseo, projectId: string | null, prompt: string, read: (answer: string) => Reading): Promise<Place[]> {
  await sweep(paseo).catch(() => undefined);
  const path = await prepareFolder();
  const model = plannerModel(await paseo.providers.listModels("claude").then(({ models }) => models ?? [], () => []));
  const workspace = await paseo.workspaces.create({
    // Without a project, Paseo would make one of the folder, which stays in the sidebar once the agent is gone.
    source: { kind: "directory", path, projectId: projectId ?? undefined },
    title: TITLE,
    metadata: { [PLANNER_KEY]: true },
    background: true,
  });
  try {
    const agent = await workspace.agents.create({
      config: {
        ...model,
        modeId: "default",
        // Should a tool be left after all, it is refused as soon as it asks.
        toolPolicy: { preapproved: [], unmatched: "deny", denyMessage: "このエージェントは、道具を使えません。答えを文で書いてください。" },
      },
      prompt,
      title: TITLE,
      env: { ENABLE_CLAUDEAI_MCP_SERVERS: "false" },
      background: true,
    });
    let reading = read(answerOf(await agent.waitForFinish(ANSWER_MS)));
    if (reading.problems.length > 0) {
      const second = read(answerOf(await agent.run(correctionText(reading.problems), { timeoutMs: ANSWER_MS })));
      if (second.places.length >= reading.places.length) reading = second;
    }
    if (reading.places.length === 0) throw new Error("AI の答えを、案として読めませんでした。");
    return reading.places;
  } finally {
    await workspace.archive().catch((error: unknown) => console.error("[job-board] Could not archive the planner's workspace", error));
  }
}
