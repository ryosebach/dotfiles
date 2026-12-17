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

/** Bounds that keep the board readable and the stored metadata small. */
export const LIMITS = {
  title: 80,
  note: 200,
  changesPerCall: 20,
  openJobs: 50,
  doneJobs: 30,
} as const;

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
});
export type Job = z.infer<typeof jobSchema>;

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

/** Marks jobs done on behalf of the user, from the board. */
export const tickJobsRpc = defineRpc({
  name: "jobs.tick",
  input: z.object({
    workspaceId: z.string().min(1),
    ids: z.array(z.number().int().positive()).min(1).max(LIMITS.openJobs),
  }),
  output: z.object({ ticked: z.number().int() }),
});
