import {
  JOB_STATES,
  LIMITS,
  type AgentRecord,
  type Board,
  type Check,
  type HistoryEntry,
  type Job,
  type JobState,
  type Link,
  type Plan,
  type PlanLane,
  type PlanMove,
  type UntickResult,
  putOff,
  tickedByUser,
  waitsOnUser,
} from "../shared/board";
import { linkTarget } from "../shared/links";

/**
 * One change from the tool. `detail`, `checks` and `links` replace what the job had; an empty value
 * removes it. The tool's input schema bounds the lengths and counts.
 */
export type JobChange = {
  id?: number;
  title?: string;
  state?: JobState;
  note?: string;
  detail?: string;
  checks?: readonly string[];
  links?: readonly Link[];
};

/** The agent that called the tool, as Paseo describes it. */
export type Actor = { id: string; title: string | null };

/**
 * Applies the changes in order and returns a new board; the input board is left as it was. A
 * change with an id updates only the fields it carries, and one without an id adds a job, which
 * needs a title. Every job a change touches records `agent` as the one that changed it last, and a
 * new state goes into the job's history. A new state or note is news for the user: it brings back a
 * job the user had put off, and marks the reason it was planned for as old. When a change cannot be
 * applied, this throws a message for the agent and none of the changes are kept.
 */
export function applyChanges(board: Board, changes: readonly JobChange[], now: string, agent: Actor): Board {
  let nextId = board.nextId;
  const jobs = board.jobs.map((job) => ({ ...job }));
  const by: AgentRecord = { id: agent.id, title: agent.title?.trim().slice(0, LIMITS.agentTitle) || null };
  for (const change of changes) {
    if (change.id !== undefined) {
      const job = jobs.find((candidate) => candidate.id === change.id);
      if (!job) throw new Error(`Job ${change.id} is not on the board.`);
      if (change.title !== undefined && change.title.trim() !== "") job.title = change.title.trim();
      const news = (change.state !== undefined && change.state !== job.state) || (change.note !== undefined && change.note.trim() !== job.note);
      if (news) {
        delete job.later;
        if (job.plan) job.plan = { ...job.plan, moved: true };
      }
      if (change.note !== undefined) job.note = change.note.trim();
      setExtras(job, change);
      if (change.state !== undefined) {
        if (change.state !== job.state) job.history = withEntry(job.history, { state: change.state, at: now, by: by.id });
        job.state = change.state;
        job.checkedByUser = false;
      }
      job.agent = by;
      job.updatedAt = now;
      continue;
    }
    const title = change.title?.trim();
    if (!title) throw new Error("A new job needs a title.");
    const state = change.state ?? "running";
    const job: Job = {
      id: nextId,
      title,
      state,
      note: change.note?.trim() ?? "",
      checkedByUser: false,
      updatedAt: now,
      agent: by,
      history: [{ state, at: now, by: by.id }],
    };
    setExtras(job, change);
    jobs.push(job);
    nextId += 1;
  }
  const open = jobs.filter((job) => job.state !== "done").length;
  if (open > LIMITS.openJobs) {
    throw new Error(
      `The board holds at most ${LIMITS.openJobs} open jobs. Mark finished jobs done or merge related ones.`,
    );
  }
  const fitted = fitSize({ nextId, jobs: trimDone(jobs) });
  if (fitted.bytes > LIMITS.boardBytes) {
    throw new Error(
      `The board would take ${kilobytes(fitted.bytes)} KB, over its ${kilobytes(LIMITS.boardBytes)} KB. Shorten details and checks, or merge related jobs.`,
    );
  }
  return fitted.board;
}

/** Sets the fields that replace what the job had: an empty value removes the field. */
function setExtras(job: Job, change: JobChange): void {
  if (change.detail !== undefined) {
    const detail = change.detail.trim();
    if (detail) job.detail = detail;
    else delete job.detail;
  }
  if (change.checks !== undefined) {
    const checks = mergeChecks(job.checks ?? [], change.checks);
    if (checks.length > 0) job.checks = checks;
    else delete job.checks;
  }
  if (change.links !== undefined) {
    const links = change.links.map(checkedLink);
    if (links.length > 0) job.links = links;
    else delete job.links;
  }
}

/** The new checklist. An item whose text the old list had keeps the user's tick; blank and repeated items go. */
function mergeChecks(old: readonly Check[], texts: readonly string[]): Check[] {
  const ticked = new Map(old.map((item) => [item.text, item.done]));
  const seen = new Set<string>();
  const checks: Check[] = [];
  for (const raw of texts) {
    const text = raw.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    checks.push({ text, done: ticked.get(text) ?? false });
  }
  return checks;
}

/** A link with its name and address trimmed, once its address is one the board opens. */
function checkedLink(link: Link): Link {
  const name = link.name.trim();
  const url = link.url.trim();
  if (!name) throw new Error(`The link to ${url} needs a name.`);
  if (!linkTarget(url)) {
    throw new Error(`The link "${name}" must be an http(s) URL, agent:<id> or workspace:<id>; got ${JSON.stringify(url)}.`);
  }
  return { name, url };
}

function withEntry(history: readonly HistoryEntry[] | undefined, entry: HistoryEntry): HistoryEntry[] {
  return [...(history ?? []), entry].slice(-LIMITS.history);
}

/** Marks the given jobs done for the user, and returns which. Unknown and already finished jobs are skipped. */
export function tickJobs(board: Board, ids: readonly number[], now: string): { board: Board; ticked: number[] } {
  const ticked: number[] = [];
  const jobs = board.jobs.map((job) => {
    if (!ids.includes(job.id) || job.state === "done") return job;
    ticked.push(job.id);
    return {
      ...job,
      state: "done" as const,
      checkedByUser: true,
      updatedAt: now,
      history: withEntry(job.history, { state: "done", at: now, by: null }),
    };
  });
  return { board: fitSize({ nextId: board.nextId, jobs: trimDone(jobs) }).board, ticked };
}

/**
 * The state a job had before the user ticked it done, from its history. A job ticked before jobs
 * had a history does not tell, and goes to be checked, so that the user looks at it again.
 */
function stateBeforeTick(job: Job): JobState {
  return job.history?.findLast((entry) => entry.state !== "done")?.state ?? "to-check";
}

/**
 * Takes back the user's ticks: puts the given jobs back in the state they had before, and records
 * that in their history. Only a job that is still done because the user ticked it goes back; one an
 * agent changed since stays as it is and is returned in `kept`. A job already put back counts as
 * restored, so that asking twice does no harm. When nothing goes back, the same board comes back,
 * so that nothing is saved. The message is for the user, who sees it in the app.
 */
export function untickJobs(board: Board, ids: readonly number[], now: string): UntickResult & { board: Board } {
  const restored: UntickResult["restored"] = [];
  const kept: UntickResult["kept"] = [];
  const back = new Map<Job, Job>();
  for (const id of new Set(ids)) {
    const job = board.jobs.find((candidate) => candidate.id === id);
    if (job && tickedByUser(job)) {
      const state = stateBeforeTick(job);
      back.set(job, {
        ...job,
        state,
        checkedByUser: false,
        updatedAt: now,
        history: withEntry(job.history, { state, at: now, by: null, undone: true }),
      });
      restored.push({ id, state });
    } else if (job?.history?.at(-1)?.undone) {
      restored.push({ id, state: job.state });
    } else {
      kept.push({ id, state: job?.state ?? null });
    }
  }
  if (back.size === 0) return { board, restored, kept };
  const jobs = board.jobs.map((job) => back.get(job) ?? job);
  if (jobs.filter((job) => job.state !== "done").length > LIMITS.openJobs) {
    throw new Error(`未完了のジョブは ${LIMITS.openJobs} 件までなので、戻せません。`);
  }
  return { board: fitSize({ nextId: board.nextId, jobs }).board, restored, kept };
}

/**
 * Ticks or unticks the item at `index` of a job's checklist for the user. `text` is the item the
 * user saw there; when the list has changed since, nothing is changed and the user is told. The
 * messages are for the user, who sees them in the app.
 */
export function checkItem(
  board: Board,
  input: { id: number; index: number; text: string; done: boolean },
): { board: Board; changed: boolean } {
  const job = board.jobs.find((candidate) => candidate.id === input.id);
  if (!job) throw new Error(`ジョブ ${input.id} はもうボードにありません。`);
  const item = job.checks?.[input.index];
  if (!item || item.text !== input.text) throw new Error("確かめることが書き換わりました。もう一度見てから印を付けてください。");
  if (item.done === input.done) return { board, changed: false };
  const checks = (job.checks ?? []).map((check, index) => (index === input.index ? { ...check, done: input.done } : check));
  return {
    board: { nextId: board.nextId, jobs: board.jobs.map((candidate) => (candidate === job ? { ...job, checks } : candidate)) },
    changed: true,
  };
}

/**
 * The job the user replies to from the board, and the agent the reply goes to: the one that last
 * added or changed the job, which is the one that asked. Only a job that waits on the user takes a
 * reply. The messages are for the user, who sees them in the app.
 */
export function answerTarget(board: Board, id: number): { job: Job; agentId: string } {
  const job = board.jobs.find((candidate) => candidate.id === id);
  if (!job) throw new Error(`ジョブ ${id} はもうボードにありません。`);
  if (!waitsOnUser(job.state)) throw new Error(`ジョブ ${id} は、もうあなたを待っていません。`);
  if (!job.agent) throw new Error(`ジョブ ${id} には、担当のエージェントの記録がありません。`);
  return { job, agentId: job.agent.id };
}

/**
 * The message that carries the user's reply to the job's agent. It names the job and quotes its
 * note, which holds the question or what to look at, so that the reply reads on its own in the chat.
 */
export function answerMessage(job: Pick<Job, "id" | "title" | "note">, text: string): string {
  const lines = [`（ジョブボードから）ジョブ ${job.id}「${job.title}」への返事です。`];
  if (job.note) lines.push(`> ${job.note.replace(/\s*\n\s*/g, " ")}`);
  lines.push("", text.trim());
  return lines.join("\n");
}

/**
 * Moves a job the user replied to back to running, as its agent picks the reply up, and records the
 * reply in its history. A job that is gone, or no longer waits on the user, stays as it is, and the
 * same board comes back, so that nothing is saved.
 */
export function answerJob(board: Board, id: number, now: string): Board {
  const job = board.jobs.find((candidate) => candidate.id === id);
  if (!job || !waitsOnUser(job.state)) return board;
  const answered: Job = {
    ...job,
    state: "running",
    checkedByUser: false,
    updatedAt: now,
    history: withEntry(job.history, { state: "running", at: now, by: null, answered: true }),
  };
  return { nextId: board.nextId, jobs: board.jobs.map((candidate) => (candidate === job ? answered : candidate)) };
}

/** On how many days the job will have been on the day's list, once it is planned for `day`. */
function daysOnList(plan: Plan | undefined, day: string): number {
  if (!plan) return 1;
  const wasOn = plan.lane === "goal" || plan.lane === "quick";
  return plan.day < day && wasOn ? plan.days + 1 : plan.days;
}

const replaced = (board: Board, job: Job, next: Job): Board => ({
  nextId: board.nextId,
  jobs: board.jobs.map((candidate) => (candidate === job ? next : candidate)),
});

/**
 * Moves a job in the plan of `day` for the user. The job's other fields, its time included, stay: it
 * is no news from the agent. When nothing changes, the same board comes back, so that nothing is
 * saved. The messages are for the user, who sees them in the app.
 */
export function planJob(board: Board, id: number, day: string, move: PlanMove): { board: Board; changed: boolean } {
  const job = board.jobs.find((candidate) => candidate.id === id);
  if (!job) throw new Error(`ジョブ ${id} はもうボードにありません。`);
  if (move.to === "out" || move.to === "now") {
    const key = move.to === "out" ? "plan" : "later";
    if (job[key] === undefined) return { board, changed: false };
    const { [key]: _, ...rest } = job;
    return { board: replaced(board, job, rest), changed: true };
  }
  if (!waitsOnUser(job.state)) throw new Error(`ジョブ ${id} は、もうあなたを待っていません。`);
  const { plan, later: _, ...rest } = job;
  if (move.to === "later") {
    if (move.until <= day) throw new Error("あとでにする日は、明日からの日付にしてください。");
    return { board: replaced(board, job, { ...rest, later: move.until }), changed: true };
  }
  const next: Plan = { day, lane: move.lane, order: move.order, days: daysOnList(plan, day), by: "user" };
  if (plan?.minutes !== undefined) next.minutes = plan.minutes;
  // The reason the AI gave still tells why the job matters, unless the job has moved on since.
  if (plan?.why !== undefined && !plan.moved) next.why = plan.why;
  return { board: replaced(board, job, { ...rest, plan: next }), changed: true };
}

/** A job's place in the plan the AI made, and the state and note the AI judged it by. */
export type PlannedJob = {
  id: number;
  lane: PlanLane;
  order: number;
  why: string;
  minutes?: number;
  until?: string;
  read: Pick<Job, "state" | "note">;
};

/**
 * Puts the AI's plan of `day` on the board. It touches only jobs that wait on the user and are not
 * put off, and leaves the ones the user placed that day where they are. A job of an earlier plan of
 * the AI for the day that this one leaves out goes back to the unplaced ones. One that an agent
 * changed while the AI was thinking counts as moved on since. `placed` counts the jobs that took
 * their place.
 */
export function applyPlan(board: Board, planned: readonly PlannedJob[], day: string): { board: Board; placed: number } {
  const places = new Map(planned.map((item) => [item.id, item]));
  let placed = 0;
  let changed = false;
  const jobs = board.jobs.map((job) => {
    if (!waitsOnUser(job.state) || putOff(job, day)) return job;
    const today = job.plan?.day === day ? job.plan : undefined;
    if (today?.by === "user") return job;
    const item = places.get(job.id);
    if (!item) {
      if (!today) return job;
      changed = true;
      const { plan: _, ...rest } = job;
      return rest;
    }
    placed += 1;
    changed = true;
    const plan: Plan = { day, lane: item.lane, order: item.order, days: daysOnList(job.plan, day), by: "ai", why: item.why };
    if (item.minutes !== undefined) plan.minutes = item.minutes;
    if (item.lane === "later" && item.until !== undefined) plan.until = item.until;
    if (job.state !== item.read.state || job.note !== item.read.note) plan.moved = true;
    return { ...job, plan };
  });
  return { board: changed ? { nextId: board.nextId, jobs } : board, placed };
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

const encoder = new TextEncoder();

/** The size of the board as Paseo stores it: JSON, in UTF-8 bytes. */
export function boardBytes(board: Board): number {
  return encoder.encode(JSON.stringify(board)).length;
}

const kilobytes = (bytes: number) => Math.ceil(bytes / 1024);

/**
 * Drops done jobs, the oldest first, while the board is over its size. Returns the board and its
 * size, which is still over when the open jobs alone are too large.
 */
function fitSize(board: Board): { board: Board; bytes: number } {
  let bytes = boardBytes(board);
  if (bytes <= LIMITS.boardBytes) return { board, bytes };
  const done = board.jobs.filter((job) => job.state === "done").sort(latestFirst);
  let jobs = board.jobs;
  while (bytes > LIMITS.boardBytes && done.length > 0) {
    const oldest = done.pop();
    jobs = jobs.filter((job) => job !== oldest);
    bytes = boardBytes({ nextId: board.nextId, jobs });
  }
  return { board: { nextId: board.nextId, jobs }, bytes };
}

/**
 * The board as text for the agent: open jobs in state order, then the latest done jobs. An open job
 * the user had ticked done and put back says so until its state changes, as the agent may have taken
 * it for finished; one the user put off says until when, so that the agent does not ask again before.
 */
export function boardText(board: Board, today: string): string {
  if (board.jobs.length === 0) return "The job board is empty.";
  const rank = (state: JobState) => JOB_STATES.indexOf(state);
  const lines = board.jobs
    .filter((job) => job.state !== "done")
    .sort((a, b) => rank(a.state) - rank(b.state) || a.id - b.id)
    .flatMap((job) => [
      `#${job.id} [${job.state}] ${job.title}${job.note ? ` (${job.note})` : ""}${userMarks(job, today)}`,
      ...extraLines(job),
    ]);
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

/** What the user did with an open job that its state does not tell. */
function userMarks(job: Job, today: string): string {
  const undone = job.history?.at(-1)?.undone ? " [the user ticked it done, then took that back]" : "";
  return putOff(job, today) ? `${undone} [the user put it off until ${job.later}]` : undone;
}

/** An open job's checklist, with the user's ticks, and its links. Its detail stays out, to keep the text short. */
function extraLines(job: Job): string[] {
  const lines: string[] = [];
  if (job.checks?.length) {
    lines.push(`  checks ([x] ticked by the user): ${job.checks.map((check) => `[${check.done ? "x" : " "}] ${check.text}`).join("; ")}`);
  }
  if (job.links?.length) lines.push(`  links: ${job.links.map((link) => `${link.name} (${link.url})`).join("; ")}`);
  return lines;
}
