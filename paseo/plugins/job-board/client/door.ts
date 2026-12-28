/**
 * The door through which the other plugins of this setup open this plugin's page.
 *
 * Paseo gives a plugin no way to open another plugin's screen, but every plugin's client code runs in
 * one JavaScript realm. So this plugin puts an object on `globalThis.__paseoPluginDoors["job-board"]`,
 * whose `openScreen({ screenId, params })` opens the page with every workspace's jobs. extra-shortcuts
 * goes back to the page through it. The name and the shape are what that plugin looks for, and the PR
 * Review plugin's door has the same `openScreen`.
 *
 * This module imports nothing, so that the tests can load it.
 */

export const DOORS = "__paseoPluginDoors";
export const DOOR = "job-board";

export type ScreenTarget = { screenId: string; params: Record<string, string> };
export type VoiceContext = { hostId: string; kind: "job"; number: number; workspaceId: string; text?: string };
type DetailAction = "next" | "previous" | "close";
type Board = {
  hostId: string;
  workspaceId: string | null;
  open(id: number | "current" | "first"): string | null;
  titles?(): string;
};
type Detail = {
  hostId: string;
  workspaceId: string;
  move(action: DetailAction): boolean;
};
export type JobBoardDoor = {
  openScreen(target: ScreenTarget): void;
  openBoard?(workspaceId: string): void;
  getVoiceContext(): VoiceContext | null;
  getVoiceList(hostId: string): string | undefined;
  navigateVoice(hostId: string, workspaceId: string | null, action: number | "current" | "first" | DetailAction): string | null;
};

const boards = new Set<Board>();
export function registerVoiceBoard(board: Board) {
  boards.add(board);
  return () => { boards.delete(board); };
}

function boardFor(hostId: string, workspaceId: string | null) {
  const found = [...boards].filter(b => b.hostId === hostId && b.workspaceId === workspaceId);
  return found.length === 1 ? found[0] : undefined;
}

// Only the detail dialog, never the cursor or the board behind it. Read on demand.
const dialogs = new Map<() => VoiceContext | null, Detail | undefined>();
export function registerVoiceJob(read: () => VoiceContext | null, detail?: Detail): () => void {
  dialogs.set(read, detail);
  return () => {
    dialogs.delete(read);
  };
}

/**
 * Puts the door on `realm` (globalThis in the app), beside the doors of other plugins. The cleanup
 * takes it away again, unless a newer one took its place, as when the plugin is loaded again before
 * the old one's cleanup runs. The door opens the plugin's one screen, and refuses any other id with an
 * error.
 */
export function openDoor(realm: object, ownScreenId: string, openScreen: (target: ScreenTarget) => void, openBoard?: (workspaceId: string) => void): () => void {
  const holder = realm as Record<string, unknown>;
  const found = holder[DOORS];
  const doors = (found !== null && typeof found === "object" ? found : (holder[DOORS] = {})) as Record<string, unknown>;
  const door: JobBoardDoor = {
    openBoard,
    getVoiceList(hostId) {
      if (doors[DOOR] !== door || dialogs.size) return;
      return boardFor(hostId, null)?.titles?.();
    },
    navigateVoice(hostId, workspaceId, action) {
      if (doors[DOOR] !== door) return null;
      if (action === "next" || action === "previous" || action === "close") {
        const detail = dialogs.size === 1 ? [...dialogs.values()][0] : undefined;
        if (!detail || detail.hostId !== hostId || (workspaceId !== null && workspaceId !== detail.workspaceId)) return null;
        if (!detail.move(action)) return null;
        return action === "close" ? "ジョブを閉じました" : action === "next" ? "次のジョブへ" : "前のジョブへ";
      }
      if (dialogs.size || (action !== "current" && action !== "first" && !(Number.isSafeInteger(action) && action > 0))) return null;
      return boardFor(hostId, workspaceId)?.open(action) ?? null;
    },
    getVoiceContext() {
      if (doors[DOOR] !== door || dialogs.size !== 1) return null;
      return [...dialogs.keys()][0]();
    },
    openScreen({ screenId, params }) {
      if (screenId !== ownScreenId) throw new Error(`Job Board: no screen "${screenId}" to open`);
      openScreen({ screenId, params });
    },
  };
  doors[DOOR] = door;
  return () => {
    if (doors[DOOR] === door) delete doors[DOOR];
  };
}
