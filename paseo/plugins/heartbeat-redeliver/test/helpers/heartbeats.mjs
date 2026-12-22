// Made-up heartbeat files in the shape Paseo 0.22 writes to <home>/schedules/<id>.json.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const AGENT = "11111111-2222-4333-8444-555555555555";
export const OTHER_AGENT = "99999999-8888-4777-8666-555555555555";

/** The ISO time `minutes` after 2030-01-07 10:00 UTC, and the same time in milliseconds. */
export const at = (minutes) => new Date(Date.UTC(2030, 0, 7, 10, 0) + minutes * 60_000).toISOString();
export const ms = (minutes) => Date.parse(at(minutes));

let runCount = 0;

/** A run of a heartbeat at `minutes`: dropped because the agent was busy, unless `status` or `error` say otherwise. */
export function run(minutes, { status = "failed", error = undefined, agentId = AGENT } = {}) {
  runCount += 1;
  const failed = status === "failed";
  return {
    id: `run-${runCount}`,
    scheduledFor: at(minutes),
    startedAt: new Date(ms(minutes) + 400).toISOString(),
    endedAt: new Date(ms(minutes) + 410).toISOString(),
    status,
    agentId: failed ? null : agentId,
    output: failed ? null : "done",
    error: failed ? (error ?? `Agent ${agentId} already has an active run`) : null,
  };
}

/** A heartbeat aimed at `agentId` (by default AGENT) with `runs`. */
export function heartbeat(id, runs, { name = `Check ${id}`, agentId = AGENT, status = "active", timezone = "Asia/Tokyo", prompt = `Prompt of ${id}.` } = {}) {
  return {
    id,
    name,
    prompt,
    cadence: { type: "cron", expression: "0 * * * *", timezone },
    target: { type: "agent", agentId },
    status,
    createdAt: at(-600),
    updatedAt: at(0),
    nextRunAt: null,
    lastRunAt: runs.at(-1)?.startedAt ?? null,
    pausedAt: status === "paused" ? at(0) : null,
    expiresAt: null,
    maxRuns: null,
    runs,
  };
}

/** A schedule that starts a new agent each time, which this plugin has nothing to do with. */
export function newAgentSchedule(id, runs) {
  return {
    id,
    name: `New agent ${id}`,
    prompt: "Start the day.",
    cadence: { type: "cron", expression: "0 9 * * 1-5", timezone: "Asia/Tokyo" },
    target: { type: "new-agent", config: { provider: "claude", cwd: "/tmp/project" } },
    status: "active",
    runs,
  };
}

/** Writes each schedule to `<dir>/<id>.json`. */
export function writeSchedules(dir, ...schedules) {
  for (const schedule of schedules) writeFileSync(join(dir, `${schedule.id}.json`), JSON.stringify(schedule));
}
