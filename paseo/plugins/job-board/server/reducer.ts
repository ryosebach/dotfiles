import { JOB_STATES, LIMITS, type Board, type Job, type JobState } from "../shared/board";

export type JobChange = { id?: number; title?: string; state?: JobState; note?: string };

/**
 * Applies the changes in order and returns a new board; the input board is left as it was. A
 * change with an id updates only the fields it carries, and one without an id adds a job, which
 * needs a title. When a change cannot be applied, this throws a message for the agent and none of
 * the changes are kept.
 */
export function applyChanges(board: Board, changes: readonly JobChange[], now: string): Board {
  let nextId = board.nextId;
  const jobs = board.jobs.map((job) => ({ ...job }));
  for (const change of changes) {
    if (change.id !== undefined) {
      const job = jobs.find((candidate) => candidate.id === change.id);
      if (!job) throw new Error(`Job ${change.id} is not on the board.`);
      if (change.title !== undefined && change.title.trim() !== "") job.title = change.title.trim();
      if (change.note !== undefined) job.note = change.note.trim();
      if (change.state !== undefined) {
        job.state = change.state;
        job.checkedByUser = false;
      }
      job.updatedAt = now;
      continue;
    }
    const title = change.title?.trim();
    if (!title) throw new Error("A new job needs a title.");
    jobs.push({
      id: nextId,
      title,
      state: change.state ?? "running",
      note: change.note?.trim() ?? "",
      checkedByUser: false,
      updatedAt: now,
    });
    nextId += 1;
  }
  const open = jobs.filter((job) => job.state !== "done").length;
  if (open > LIMITS.openJobs) {
    throw new Error(
      `The board holds at most ${LIMITS.openJobs} open jobs. Mark finished jobs done or merge related ones.`,
    );
  }
  return { nextId, jobs: trimDone(jobs) };
}

/** Marks the given jobs done for the user. Unknown and already finished jobs are skipped. */
export function tickJobs(board: Board, ids: readonly number[], now: string): { board: Board; ticked: number } {
  let ticked = 0;
  const jobs = board.jobs.map((job) => {
    if (!ids.includes(job.id) || job.state === "done") return job;
    ticked += 1;
    return { ...job, state: "done" as const, checkedByUser: true, updatedAt: now };
  });
  return { board: { nextId: board.nextId, jobs: trimDone(jobs) }, ticked };
}

function latestFirst(a: Job, b: Job): number {
  return b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id;
}

/** Drops the oldest done jobs beyond the limit, so the stored board stays small. */
function trimDone(jobs: Job[]): Job[] {
  const done = jobs.filter((job) => job.state === "done");
  if (done.length <= LIMITS.doneJobs) return jobs;
  const keep = new Set(done.sort(latestFirst).slice(0, LIMITS.doneJobs).map((job) => job.id));
  return jobs.filter((job) => job.state !== "done" || keep.has(job.id));
}

/** The board as text for the agent: open jobs in state order, then the latest done jobs. */
export function boardText(board: Board): string {
  if (board.jobs.length === 0) return "The job board is empty.";
  const rank = (state: JobState) => JOB_STATES.indexOf(state);
  const lines = board.jobs
    .filter((job) => job.state !== "done")
    .sort((a, b) => rank(a.state) - rank(b.state) || a.id - b.id)
    .map((job) => `#${job.id} [${job.state}] ${job.title}${job.note ? ` (${job.note})` : ""}`);
  const done = board.jobs.filter((job) => job.state === "done").sort(latestFirst);
  if (done.length > 0) {
    const shown = done
      .slice(0, 10)
      .map(
        (job) =>
          `#${job.id} ${job.title}${job.note ? ` (${job.note})` : ""}${job.checkedByUser ? " [ticked by the user]" : ""}`,
      );
    const count = done.length > shown.length ? ` (latest ${shown.length} of ${done.length})` : "";
    lines.push(`Done${count}: ${shown.join("; ")}`);
  }
  return lines.join("\n");
}
