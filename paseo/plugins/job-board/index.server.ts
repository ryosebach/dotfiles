import { defineAgentTool, type PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { sendAnswer } from "./server/answer";
import { childJobsNote } from "./server/children";
import { makePlan, watchPlan } from "./server/planner";
import { applyChanges, boardText, checkItem, planJob, tickJobs, untickJobs } from "./server/reducer";
import { workspaceRepo } from "./server/repo";
import { readBoard, updateBoard } from "./server/store";
import {
  JOB_STATES,
  LIMITS,
  answerJobRpc,
  checkItemRpc,
  makePlanRpc,
  planJobRpc,
  planStatusSubscription,
  tickJobsRpc,
  untickJobsRpc,
  workspaceRepoRpc,
} from "./shared/board";
import { dayOf } from "./shared/day";

const TOOL_NAME = "job_board";

const jobBoardTool = defineAgentTool({
  name: TOOL_NAME,
  title: "Job board",
  description:
    "Read or change this workspace's job board, which the user follows in Paseo's side panel instead of scrolling the chat. " +
    "Each change updates the job with the given id (only the fields it carries) or, without an id, adds a job. " +
    "Send an empty list to read the board without changing it. Returns the whole board, including what the user ticked.",
  input: z.object({
    changes: z
      .array(
        z.object({
          id: z.number().int().positive().optional().describe("Number of the job to change. Leave it out to add a job."),
          title: z
            .string()
            .max(LIMITS.title)
            .optional()
            .describe("A few plain words that name the job. Required when adding one."),
          state: z
            .enum(JOB_STATES)
            .optional()
            .describe(
              "needs-you: blocked until the user decides or answers. to-check: finished; the user only needs to look at the result. " +
                "running: being worked on. parked: set aside for later. done: finished, nothing left for the user.",
            ),
          note: z
            .string()
            .max(LIMITS.note)
            .optional()
            .describe("One short line: the question for the user, what to look at, what is in progress, or the outcome."),
          detail: z
            .string()
            .max(LIMITS.detail)
            .optional()
            .describe(
              "Markdown shown when the user opens the job: context, decisions, what was done. Replaces the old text; an empty string removes it.",
            ),
          checks: z
            .array(z.string().max(LIMITS.checkText))
            .max(LIMITS.checks)
            .optional()
            .describe("What the user should verify, shown as a checklist. Replaces the list; items with unchanged text keep the user's ticks."),
          links: z
            .array(
              z.object({
                name: z.string().min(1).max(LIMITS.linkName).describe("A short label."),
                url: z
                  .string()
                  .max(LIMITS.linkUrl)
                  .describe("An http(s) URL, or agent:<id> or workspace:<id> to open another Paseo agent or a workspace."),
              }),
            )
            .max(LIMITS.links)
            .optional()
            .describe("Links shown on the job, replacing the old ones."),
        }),
      )
      .max(LIMITS.changesPerCall),
  }),
  async execute({ changes }, { agent, paseo }) {
    const workspaceId = agent.workspaceId;
    if (!workspaceId) return { text: "This agent has no workspace, so it has no job board.", isError: true };
    const now = new Date().toISOString();
    const today = dayOf(new Date());
    const actor = { id: agent.id, title: agent.title };
    const board =
      changes.length === 0
        ? await readBoard(paseo, workspaceId)
        : (await updateBoard(paseo, workspaceId, (current) => ({ board: applyChanges(current, changes, now, actor) }))).board;
    const children = await childJobsNote(paseo, workspaceId, today);
    return { text: children ? `${boardText(board, today)}\n${children}` : boardText(board, today) };
  },
});

/**
 * When to keep the board. It is appended to the system prompt of every agent in a workspace, so it
 * stays at a few sentences.
 */
const INSTRUCTIONS = [
  "Job board: this workspace has a job board in Paseo's side panel, kept with the job_board tool, so the user can follow every thread without scrolling the chat.",
  "Add a job when the user raises a request, problem or idea that takes more than the current reply; a quick question answered right away needs none.",
  "Before the final text of a reply, update the jobs you touched: running while in progress, needs-you when you cannot go on without the user's decision or answer (put the question in the note), to-check when it is finished and the user only needs to look at the result (say what to look at), parked when set aside, done when nothing is left for the user. Skip the call when nothing changed.",
  "For a job the user will review or come back to, add detail (context, what was done), checks (what to verify) and links (PRs, docs, other agents).",
  "Each call returns the whole board, including what the user ticked. Refer to jobs by number, like job 3, and do not list board changes in your reply.",
].join(" ");

function toolBlocked(disabledTools: readonly string[]): boolean {
  return disabledTools.some((name) => name === TOOL_NAME || name.endsWith(`__${TOOL_NAME}`));
}

export default function contribute(server: PluginServerContext) {
  server.handle(tickJobsRpc, async ({ workspaceId, ids }, { paseo }) => {
    const now = new Date().toISOString();
    const { ticked } = await updateBoard(paseo, workspaceId, (board) => tickJobs(board, ids, now));
    return { ticked };
  });

  server.handle(untickJobsRpc, async ({ workspaceId, ids }, { paseo }) => {
    const now = new Date().toISOString();
    const { restored, kept } = await updateBoard(paseo, workspaceId, (board) => untickJobs(board, ids, now));
    return { restored, kept };
  });

  server.handle(checkItemRpc, async ({ workspaceId, ...input }, { paseo }) => {
    const { changed } = await updateBoard(paseo, workspaceId, (board) => checkItem(board, input));
    return { changed };
  });

  server.handle(planJobRpc, async ({ workspaceId, id, day, move }, { paseo }) => {
    const { changed } = await updateBoard(paseo, workspaceId, (board) => planJob(board, id, day, move));
    return { changed };
  });

  server.handle(makePlanRpc, ({ day, note }, { paseo }) => makePlan(paseo, day, note));

  server.handle(planStatusSubscription, (_input, { push, signal }) => watchPlan(push, signal));

  server.handle(answerJobRpc, ({ workspaceId, id, text }, { paseo }) => sendAnswer(paseo, workspaceId, id, text));

  server.handle(workspaceRepoRpc, async ({ workspaceId }, { paseo }) => ({ repo: await workspaceRepo(paseo, workspaceId) }));

  server.addHook("agent.open.before", async ({ request }) => {
    // Helpers, history views and agents outside a workspace have no board to keep.
    if (request.background || request.purpose === "history" || !request.workspaceId) return undefined;
    const { capabilities } = request;
    if (!capabilities.tools || toolBlocked(capabilities.disabledTools)) return undefined;
    return {
      ...request,
      tools: [...request.tools, jobBoardTool],
      ...(capabilities.appendSystemPrompt
        ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), INSTRUCTIONS] }
        : {}),
    };
  });

  return () => {};
}
