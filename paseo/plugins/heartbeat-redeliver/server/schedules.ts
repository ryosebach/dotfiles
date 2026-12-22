import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

/** The daemon's home folder: PASEO_HOME, or ~/.paseo. */
export function paseoHome(): string {
  return process.env.PASEO_HOME || join(homedir(), ".paseo");
}

/** Paseo's error for a heartbeat that found its agent busy. Such a run is dropped (getpaseo/paseo#7531). */
export const BUSY_ERROR = "already has an active run";

/**
 * The parts of a schedule file (`<home>/schedules/<id>.json`) that this plugin reads. The format is
 * Paseo's own, not an API, so a heartbeat whose file does not match is skipped: a change to the format
 * stops the plugin instead of making it send something wrong.
 */
const runSchema = z.object({
  id: z.string().min(1),
  scheduledFor: z.string(),
  startedAt: z.string(),
  status: z.string(),
  error: z.string().nullish(),
});

const scheduleSchema = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  prompt: z.string().min(1),
  status: z.string(),
  cadence: z.object({ timezone: z.string().nullish() }).nullish(),
  target: z.object({ type: z.literal("agent"), agentId: z.string().min(1) }),
  runs: z.array(runSchema),
});

export type Schedule = z.output<typeof scheduleSchema>;
export type ScheduleRun = Schedule["runs"][number];

/** A heartbeat to deliver again, and the run of it that Paseo dropped. */
export interface Redelivery {
  schedule: Schedule;
  run: ScheduleRun;
}

/** Called with a heartbeat file that could not be read, and why. */
export type SkipReporter = (file: string, reason: string) => void;

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The heartbeats aimed at `agentId`: schedules whose target is that agent. Files of other schedules
 * are passed over without a word; a file aimed at the agent that cannot be read or parsed goes to
 * `skip` and is left out.
 */
export async function readHeartbeats(
  agentId: string,
  directory: string = join(paseoHome(), "schedules"),
  skip: SkipReporter = () => {},
): Promise<Schedule[]> {
  let files: string[];
  try {
    files = (await readdir(directory)).filter((file) => file.endsWith(".json")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const heartbeats: Schedule[] = [];
  for (const file of files) {
    let json: unknown;
    try {
      json = JSON.parse(await readFile(join(directory, file), "utf8"));
    } catch (error) {
      // Deleted since the listing, or caught halfway through a write: the next turn reads it again.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") skip(file, describe(error));
      continue;
    }
    const target = (json as { target?: { type?: unknown; agentId?: unknown } } | null)?.target;
    if (target?.type !== "agent" || target.agentId !== agentId) continue;
    const parsed = scheduleSchema.safeParse(json);
    if (parsed.success) heartbeats.push(parsed.data);
    else skip(file, parsed.error.issues.map((issue) => `${issue.path.join(".") || "(file)"}: ${issue.message}`).join("; "));
  }
  return heartbeats;
}

/**
 * The heartbeats to deliver again to `agentId` after a turn that ran from `since` to `until`
 * (milliseconds): runs that Paseo dropped because the agent was busy, started inside that span. Only the
 * latest such run of each heartbeat counts, and none when that run was delivered before (`sent` holds run
 * IDs). Paused heartbeats are left alone. Oldest first.
 */
export function pickRedeliveries(
  heartbeats: readonly Schedule[],
  agentId: string,
  since: number,
  until: number,
  sent: ReadonlySet<string>,
): Redelivery[] {
  const picks: { pick: Redelivery; at: number }[] = [];
  for (const schedule of heartbeats) {
    if (schedule.target.agentId !== agentId || schedule.status === "paused") continue;
    let latest: { run: ScheduleRun; at: number } | null = null;
    for (const run of schedule.runs) {
      if (run.status !== "failed" || !run.error?.includes(BUSY_ERROR)) continue;
      const at = Date.parse(run.startedAt);
      if (!(at >= since && at <= until)) continue;
      if (!latest || at > latest.at) latest = { run, at };
    }
    if (latest && !sent.has(latest.run.id)) picks.push({ pick: { schedule, run: latest.run }, at: latest.at });
  }
  return picks.sort((a, b) => a.at - b.at).map(({ pick }) => pick);
}

/** "19:30" in the heartbeat's time zone, or the stored time when it cannot be shown that way. */
function clock(iso: string, timeZone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(iso));
  } catch {
    return iso;
  }
}

/**
 * The message for the agent: the first line that Paseo itself sends with a heartbeat, a line on why it
 * comes late, and the heartbeat's prompt.
 */
export function redeliveryText({ schedule, run }: Redelivery): string {
  const heading = schedule.name
    ? `Schedule "${schedule.name}" fired (id=${schedule.id}, run=${run.id}).`
    : `Schedule fired (id=${schedule.id}, run=${run.id}).`;
  const due = clock(run.scheduledFor, schedule.cadence?.timezone ?? undefined);
  const late =
    `Delivered late: it was due at ${due}, while this agent was busy, and Paseo drops a heartbeat that finds its agent busy ` +
    "(getpaseo/paseo#7531). The heartbeat-redeliver plugin sends it now that the turn has ended.";
  return `${heading}\n${late}\n${schedule.prompt}`;
}
