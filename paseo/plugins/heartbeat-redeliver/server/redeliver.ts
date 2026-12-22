import type { PluginServerContext } from "@getpaseo/plugin/server";
import { setTimeout as delay } from "node:timers/promises";
import { pickRedeliveries, readHeartbeats, redeliveryText, type Schedule, type SkipReporter } from "./schedules";

/** How long to wait after a turn ends before reading the heartbeats, for one that fired right then. */
export const SETTLE_MS = 3_000;
/**
 * How long before the recorded start of a turn a dropped run still counts. The run takes the agent
 * before the turn hook arrives, and an agent that reopens first (after a plugin with an
 * `agent.open.before` hook reloads) can spend seconds on that.
 */
export const START_SLACK_MS = 60_000;
/** A recorded start of a turn that never ended, as when an agent crashes, is forgotten after this. */
const FORGET_START_MS = 24 * 60 * 60 * 1000;

export interface RedeliveryOptions {
  /** Reads the heartbeats aimed at an agent. Defaults to the daemon's schedule files. */
  readHeartbeats?: (agentId: string, skip: SkipReporter) => Promise<Schedule[]>;
  now?: () => number;
  settleMs?: number;
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * When an agent's turn ends, delivers again the heartbeats that Paseo dropped during it because the
 * agent was busy. Only runs that started inside that turn count, so heartbeats dropped before the plugin
 * started are never sent; each run is sent once, and only queued behind the agent's work.
 */
export function registerRedelivery(server: Pick<PluginServerContext, "addHook">, options: RedeliveryOptions = {}): () => void {
  const now = options.now ?? Date.now;
  const settleMs = options.settleMs ?? SETTLE_MS;
  const log = options.log ?? ((line: string) => console.log(`[heartbeat-redeliver] ${line}`));
  const warn = options.warn ?? ((line: string) => console.error(`[heartbeat-redeliver] ${line}`));
  const read = options.readHeartbeats ?? ((agentId: string, skip: SkipReporter) => readHeartbeats(agentId, undefined, skip));

  const loadedAt = now();
  /** When each running turn started, by agent and turn. */
  const starts = new Map<string, number>();
  /** Runs already sent, by run ID. Runs from before `loadedAt` never qualify, so this need not outlive the process. */
  const sent = new Set<string>();
  /** Problems with heartbeat files already reported, so each is logged once. */
  const reported = new Set<string>();
  const skip: SkipReporter = (file, reason) => {
    const key = `${file}\u0000${reason}`;
    if (reported.has(key)) return;
    reported.add(key);
    warn(`skipped ${file}: ${reason}`);
  };
  const turnKey = (agentId: string, turnId: string | null) => (turnId ? `${agentId}\u0000${turnId}` : agentId);

  const removeBefore = server.addHook("agent.turn.before", async ({ agent, turnId }) => {
    starts.set(turnKey(agent.id, turnId), now());
  });

  const removeAfter = server.addHook("agent.turn.after", async ({ agent, turnId }, { paseo, signal }) => {
    // Taken before any await: the agent's next turn can start while this one waits.
    const key = turnKey(agent.id, turnId);
    const started = starts.get(key) ?? starts.get(agent.id) ?? loadedAt;
    starts.delete(key);
    const endedAt = now();
    for (const [other, at] of starts) if (endedAt - at > FORGET_START_MS) starts.delete(other);
    const since = Math.max(started - START_SLACK_MS, loadedAt);

    try {
      await delay(settleMs, undefined, { signal });
    } catch {
      return; // The plugin is stopping.
    }
    let heartbeats: Schedule[];
    try {
      heartbeats = await read(agent.id, skip);
    } catch (error) {
      warn(`could not read the heartbeats of agent ${agent.id}: ${describe(error)}`);
      return;
    }
    const picks = pickRedeliveries(heartbeats, agent.id, since, now(), sent);
    // Marked before the first await, so a handler for another turn of this agent cannot pick them too.
    for (const { run } of picks) sent.add(run.id);
    for (const pick of picks) {
      const what = `"${pick.schedule.name ?? pick.schedule.id}" (schedule ${pick.schedule.id}, run ${pick.run.id}, due ${pick.run.scheduledFor})`;
      try {
        await paseo.agents.ref(agent.id).send(redeliveryText(pick), { activeTurnBehavior: "queue" });
        log(`delivered ${what} to agent ${agent.id}`);
      } catch (error) {
        // Not tried again: without "queue" a plugin's message would interrupt the agent.
        warn(`could not deliver ${what} to agent ${agent.id}: ${describe(error)}`);
      }
    }
  });

  return () => {
    removeBefore();
    removeAfter();
  };
}
