import { useWorkspace } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { BOARD_KEY, JOB_STATES, parseBoard, type Board, type JobState } from "../shared/board";

/**
 * The board of a workspace, read from the workspace metadata that the app already keeps in sync,
 * so it updates as agents change it without polling.
 */
export function useBoard(workspaceId: string | undefined): Board {
  const raw = useWorkspace(workspaceId ?? "", (workspace) => workspace.metadata[BOARD_KEY] ?? null);
  return useMemo(() => parseBoard(raw), [raw]);
}

export function countStates(board: Board): Record<JobState, number> {
  const counts = Object.fromEntries(JOB_STATES.map((state) => [state, 0])) as Record<JobState, number>;
  for (const job of board.jobs) counts[job.state] += 1;
  return counts;
}
