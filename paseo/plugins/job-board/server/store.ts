import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { BOARD_KEY, parseBoard, type Board } from "../shared/board";

type Paseo = PluginHandlerContext["paseo"];

/**
 * Writes are chained per workspace: each read-modify-write waits for the previous one, because
 * setMetadata replaces the whole board value and a parallel write would drop the other's change.
 */
const queues = new Map<string, Promise<void>>();

function inQueue<T>(workspaceId: string, work: () => Promise<T>): Promise<T> {
  const previous = queues.get(workspaceId) ?? Promise.resolve();
  const next = previous.then(work);
  const settled = next.then(
    () => undefined,
    () => undefined,
  );
  queues.set(workspaceId, settled);
  void settled.then(() => {
    if (queues.get(workspaceId) === settled) queues.delete(workspaceId);
  });
  return next;
}

/** Reads the board from the daemon, not from the cached handle, whose metadata can be stale or null. */
async function load(paseo: Paseo, workspaceId: string): Promise<Board> {
  const workspace = await paseo.workspaces.ref(workspaceId).refresh();
  if (!workspace) throw new Error(`Workspace ${workspaceId} was not found.`);
  return parseBoard(workspace.metadata?.[BOARD_KEY]);
}

export function readBoard(paseo: Paseo, workspaceId: string): Promise<Board> {
  return inQueue(workspaceId, () => load(paseo, workspaceId));
}

/**
 * Reads the board, applies `change`, and saves the board it returns. When `change` returns the
 * board it was given, nothing changed and nothing is saved.
 */
export function updateBoard<Result extends { board: Board }>(
  paseo: Paseo,
  workspaceId: string,
  change: (board: Board) => Result,
): Promise<Result> {
  return inQueue(workspaceId, async () => {
    const current = await load(paseo, workspaceId);
    const result = change(current);
    if (result.board !== current) await paseo.workspaces.ref(workspaceId).setMetadata({ [BOARD_KEY]: result.board });
    return result;
  });
}
