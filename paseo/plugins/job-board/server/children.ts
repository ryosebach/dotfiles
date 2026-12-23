import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { BOARD_KEY, JOB_STATES, parseBoard, waitsOnUser, type Job } from "../shared/board";

type Paseo = PluginHandlerContext["paseo"];

/** Workspaces asked for at a time, the most the daemon hands out. */
const PAGE = 200;
/** Jobs shown over all child workspaces, so that a large family keeps the tool's text short. */
const SHOWN = 10;

/** A child workspace and its jobs that wait on the user. */
export type ChildJobs = { id: string; title: string; jobs: Job[] };

/**
 * The child workspaces of a workspace, which are those its agents created, each with the jobs that
 * wait on the user. Children of a child are left to it. Helpers' workspaces and those being archived
 * are left out, as on the overview page; the daemon does not list archived ones.
 */
export async function childJobs(paseo: Paseo, workspaceId: string): Promise<ChildJobs[]> {
  const children: ChildJobs[] = [];
  let cursor: string | null = null;
  do {
    const page: { limit: number; cursor?: string } = { limit: PAGE, ...(cursor ? { cursor } : {}) };
    const { entries, pageInfo } = await paseo.workspaces.list({ page });
    for (const workspace of entries) {
      if (workspace.parentWorkspaceId !== workspaceId || workspace.background || workspace.archivingAt) continue;
      const { jobs } = parseBoard(workspace.metadata?.[BOARD_KEY]);
      children.push({ id: workspace.id, title: workspace.title || workspace.name, jobs: jobs.filter((job) => waitsOnUser(job.state)) });
    }
    cursor = pageInfo.hasMore ? pageInfo.nextCursor : null;
  } while (cursor);
  return children;
}

/** Text of another board on one line, so that it cannot pass for lines of this board. */
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

const byState = (a: Job, b: Job) => JOB_STATES.indexOf(a.state) - JOB_STATES.indexOf(b.state) || a.id - b.id;

/**
 * The jobs of child workspaces as text for the agent, under its own board; empty without child
 * workspaces. When there are too many, the jobs that wait on a decision are shown before the
 * results to check. Job numbers repeat between boards, so the text says whose they are: an agent
 * that took a child's number for its own would change the wrong job.
 */
export function childJobsText(children: readonly ChildJobs[]): string {
  if (children.length === 0) return "";
  const waiting = children.flatMap((child) => child.jobs).sort(byState);
  if (waiting.length === 0) return "Child workspaces: no job there waits on the user.";
  const shown = new Set(waiting.slice(0, SHOWN));
  const lines = [
    "Jobs in child workspaces that wait on the user (each board has its own numbers; this tool changes only your own board):",
  ];
  for (const child of children) {
    const jobs = child.jobs.filter((job) => shown.has(job)).sort(byState);
    if (jobs.length === 0) continue;
    lines.push(`${oneLine(child.title)} (workspace:${child.id})`);
    for (const job of jobs) {
      const note = oneLine(job.note);
      lines.push(`  #${job.id} [${job.state}] ${oneLine(job.title)}${note ? ` (${note})` : ""}`);
    }
  }
  if (waiting.length > shown.size) lines.push(`and ${waiting.length - shown.size} more`);
  return lines.join("\n");
}

/**
 * What the tool adds under the board about child workspaces. It never fails the call: the board may
 * just have been changed, and an agent told that the call failed would make the change again.
 */
export async function childJobsNote(paseo: Paseo, workspaceId: string): Promise<string> {
  try {
    return childJobsText(await childJobs(paseo, workspaceId));
  } catch {
    return "Child workspaces could not be read, so their jobs are not shown.";
  }
}
