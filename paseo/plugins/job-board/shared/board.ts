import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

/** Workspace metadata key that holds the board. Prefixed with the plugin id, as Paseo asks. */
export const BOARD_KEY = "job-board.board";

/**
 * Job states. The panel draws one section per state in this order, so the states that wait on the
 * user come first.
 * - needs-you: blocked until the user decides or answers.
 * - to-check: finished; the user only needs to look at the result.
 * - running: an agent is working on it.
 * - parked: set aside for later.
 * - done: finished, nothing left for the user.
 */
export const JOB_STATES = ["needs-you", "to-check", "running", "parked", "done"] as const;
export type JobState = (typeof JOB_STATES)[number];

/** True for the states that wait on the user: a job in them can be ticked done, or replied to. */
export const waitsOnUser = (state: JobState) => state === "needs-you" || state === "to-check";

/**
 * Bounds that keep the board readable and the stored metadata small. The board travels with the
 * workspace to every app that shows it, so the whole of it has a bound too.
 */
export const LIMITS = {
  title: 80,
  note: 200,
  changesPerCall: 20,
  openJobs: 50,
  doneJobs: 30,
  /** Markdown shown when the user opens a job. */
  detail: 1000,
  /** Items of a job's checklist, and the length of each. */
  checks: 8,
  checkText: 100,
  /** Links of a job, and the length of each name and address. */
  links: 5,
  linkName: 40,
  linkUrl: 500,
  /** State changes kept per job, the latest ones. */
  history: 5,
  /** An agent's title, as recorded on the jobs it changed. */
  agentTitle: 80,
  /** A reply the user sends to a job's agent from the board. It is sent, not stored. */
  answer: 4000,
  /** The whole board as JSON, in UTF-8 bytes. */
  boardBytes: 128 * 1024,
} as const;

/**
 * An optional list on a stored job. An item that does not fit is dropped, and a value that is not a
 * list leaves the field out, so a bad item never empties the board.
 */
function lenientList<Item extends z.ZodType>(item: Item) {
  return z
    .array(z.unknown())
    .transform((values) =>
      values.flatMap((value) => {
        const parsed = item.safeParse(value);
        return parsed.success ? [parsed.data as z.output<Item>] : [];
      }),
    )
    .optional()
    .catch(undefined);
}

export const checkSchema = z.object({
  text: z.string(),
  /** True when the user ticked the item in the job's detail view. */
  done: z.boolean(),
});
export type Check = z.infer<typeof checkSchema>;

export const linkSchema = z.object({
  name: z.string(),
  /** An http(s) address, `agent:<id>` or `workspace:<id>`; see `linkTarget`. */
  url: z.string(),
});
export type Link = z.infer<typeof linkSchema>;

/** An agent that changed the board, with its title at the time, for when the agent is gone. */
export const agentSchema = z.object({ id: z.string().min(1), title: z.string().nullable() });
export type AgentRecord = z.infer<typeof agentSchema>;

export const historySchema = z.object({
  state: z.enum(JOB_STATES),
  at: z.string(),
  /** The id of the agent that set the state, or null when the user did: ticked the job done, took that back, or replied. */
  by: z.string().nullable(),
  /** True when the user's reply from the board set the state. */
  answered: z.boolean().optional().catch(undefined),
  /** True when the user took back ticking the job done, which put it back in the state. */
  undone: z.boolean().optional().catch(undefined),
});
export type HistoryEntry = z.infer<typeof historySchema>;

export const jobSchema = z.object({
  /** Taken from `nextId` when the job is added, and never changed afterwards. */
  id: z.number().int().positive(),
  title: z.string(),
  state: z.enum(JOB_STATES),
  /** Free text from the agent, drawn under the title. The tool description says what goes here. */
  note: z.string(),
  /** True when the user ticked the job done on the board, until an agent changes its state again. */
  checkedByUser: z.boolean(),
  updatedAt: z.string(),
  // The fields below came later. Each is optional, and one that does not fit is left out.
  /** Markdown from the agent, drawn in the job's detail view. */
  detail: z.string().optional().catch(undefined),
  /** What the user should verify, with the user's ticks. */
  checks: lenientList(checkSchema),
  links: lenientList(linkSchema),
  /** The agent that last added or changed the job with the tool. */
  agent: agentSchema.optional().catch(undefined),
  /** The latest state changes, oldest first. */
  history: lenientList(historySchema),
});
export type Job = z.infer<typeof jobSchema>;

/** True for a job that is done because the user ticked it, which the user can take back. */
export const tickedByUser = (job: Pick<Job, "state" | "checkedByUser">) => job.state === "done" && job.checkedByUser;

export const boardSchema = z.object({
  /** Number for the next new job. Never reused, even after old done jobs are dropped. */
  nextId: z.number().int().positive(),
  jobs: z.array(jobSchema),
});
export type Board = z.infer<typeof boardSchema>;

export const EMPTY_BOARD: Board = { nextId: 1, jobs: [] };

/** Reads a stored board. Missing or malformed data gives an empty board. */
export function parseBoard(raw: unknown): Board {
  const parsed = boardSchema.safeParse(raw);
  return parsed.success ? parsed.data : EMPTY_BOARD;
}

/** Marks jobs done on behalf of the user, from the board. Returns the jobs that were not done yet. */
export const tickJobsRpc = defineRpc({
  name: "jobs.tick",
  input: z.object({
    workspaceId: z.string().min(1),
    ids: z.array(z.number().int().positive()).min(1).max(LIMITS.openJobs),
  }),
  output: z.object({ ticked: z.array(z.number().int()) }),
});

/** What came of taking back the user's ticks. */
export const untickResultSchema = z.object({
  /** The jobs put back, each with the state it is in again. */
  restored: z.array(z.object({ id: z.number().int(), state: z.enum(JOB_STATES) })),
  /**
   * The jobs left as they are, because an agent changed them since the tick, each with the state it
   * is in now, or null when it is gone from the board.
   */
  kept: z.array(z.object({ id: z.number().int(), state: z.enum(JOB_STATES).nullable() })),
});
export type UntickResult = z.infer<typeof untickResultSchema>;

/** Takes back the user's ticks: puts jobs the user marked done back in the state they had before. */
export const untickJobsRpc = defineRpc({
  name: "jobs.untick",
  input: z.object({
    workspaceId: z.string().min(1),
    ids: z.array(z.number().int().positive()).min(1).max(LIMITS.openJobs),
  }),
  output: untickResultSchema,
});

/**
 * Ticks or unticks an item of a job's checklist for the user. `text` is the item as the user saw
 * it, so that a list the agent changed in the meantime is not ticked at the wrong place.
 */
export const checkItemRpc = defineRpc({
  name: "jobs.check",
  input: z.object({
    workspaceId: z.string().min(1),
    id: z.number().int().positive(),
    index: z.number().int().min(0),
    text: z.string(),
    done: z.boolean(),
  }),
  output: z.object({ changed: z.boolean() }),
});

/**
 * Sends the user's reply to a job that waits on the user to the agent that last changed it, and
 * moves the job back to running. Returns the agent the reply went to.
 */
export const answerJobRpc = defineRpc({
  name: "jobs.answer",
  input: z.object({
    workspaceId: z.string().min(1),
    id: z.number().int().positive(),
    text: z.string().trim().min(1).max(LIMITS.answer),
  }),
  output: z.object({ agentId: z.string() }),
});

/** The GitHub repository of the workspace's checkout, which a bare `#123` refers to, named as `githubRepoOf` names it. */
export const workspaceRepoRpc = defineRpc({
  name: "workspace.repo",
  input: z.object({ workspaceId: z.string().min(1) }),
  output: z.object({ repo: z.string().nullable() }),
});
