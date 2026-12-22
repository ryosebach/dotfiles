import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { answerJob, answerMessage, answerTarget } from "./reducer";
import { readBoard, updateBoard } from "./store";

type Paseo = PluginHandlerContext["paseo"];

/**
 * Sends the user's reply to a job to the agent that last changed it, then moves the job back to
 * running. The reply waits for the agent's running turn to end, if there is one, instead of cutting
 * into it, which is what a message from outside an agent does by default. The agent must still be
 * in the board's workspace and not archived. The errors are for the user.
 */
export async function sendAnswer(paseo: Paseo, workspaceId: string, id: number, text: string): Promise<{ agentId: string }> {
  const { job, agentId } = answerTarget(await readBoard(paseo, workspaceId), id);
  const agent = paseo.agents.ref(agentId);
  const found = await agent.refresh().catch(() => null);
  const elsewhere = typeof found?.agent.workspaceId === "string" && found.agent.workspaceId !== workspaceId;
  if (!found || elsewhere || found.agent.archivedAt) {
    throw new Error(`ジョブ ${id} の担当のエージェントが、このワークスペースに見当たりません。`);
  }
  await agent.send(answerMessage(job, text), { activeTurnBehavior: "queue" });
  await updateBoard(paseo, workspaceId, (board) => ({ board: answerJob(board, id, new Date().toISOString()) }));
  return { agentId };
}
