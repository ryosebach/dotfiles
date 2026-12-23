/**
 * The places "戻る" and "進む" go between, read from the app's address.
 *
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

export type WorkspacePlace = {
  kind: "workspace";
  path: string;
  workspaceId: string;
  /** The chat with focus. Null while none has it, as when a diff or a terminal does. */
  agentId: string | null;
  /** Every chat on screen; more than one with panes side by side. */
  shownAgentIds: readonly string[];
  /** Whether the plugin's host has the workspace, or had it. One of another host cannot be looked up. */
  known: boolean;
};

export type ScreenPlace = {
  kind: "screen";
  /** With the query, which carries the screen's params. */
  path: string;
  pluginId: string;
  screenId: string;
  params: Record<string, string>;
};

/** The settings count as one place, which remembers the page it showed last. */
export type SettingsPlace = { kind: "settings"; path: string };

/** The page of schedules. The app's other pages are forms, or only lead on to somewhere else. */
export type SchedulesPlace = { kind: "schedules"; path: string };

export type Place = WorkspacePlace | ScreenPlace | SettingsPlace | SchedulesPlace;

/** What the address does not tell about a workspace: its chats, and whether the host has it. */
export type WorkspaceView = Pick<WorkspacePlace, "agentId" | "shownAgentIds" | "known">;

const WORKSPACE = /^\/h\/[^/]+\/workspace\/([^/]+)$/;
const SCREEN = /^\/h\/[^/]+\/plugin\/([^/]+)\/surface\/([^/]+)$/;
const SETTINGS = /^\/settings(\/|$)/;

/** The place at `address` (a path with its query), or null for a page that is not gone back to. */
export function placeAt(address: string, viewOf: (workspaceId: string) => WorkspaceView): Place | null {
  const [path, query] = address.split("?");
  const workspace = WORKSPACE.exec(path);
  if (workspace) {
    const workspaceId = decodeURIComponent(workspace[1]);
    return { kind: "workspace", path, workspaceId, ...viewOf(workspaceId) };
  }
  const screen = SCREEN.exec(path);
  if (screen) {
    const params: Record<string, string> = {};
    for (const [name, value] of new URLSearchParams(query)) {
      if (name.startsWith("param.")) params[name.slice("param.".length)] = value;
    }
    return { kind: "screen", path: address, pluginId: decodeURIComponent(screen[1]), screenId: decodeURIComponent(screen[2]), params };
  }
  if (SETTINGS.test(path)) return { kind: "settings", path };
  return path === "/schedules" ? { kind: "schedules", path } : null;
}

/** The paseo:// link to a place. A plugin's screen has none. */
export function linkTo(place: Exclude<Place, ScreenPlace>): string {
  if (place.kind !== "settings") return `paseo:/${place.path}`;
  // Settings links reach one level deep, so a page further down opens as the one above it. For the
  // page of a host, at /settings/device-hosts/<host>, that is the list of hosts.
  return `paseo:/${place.path.split("/").slice(0, 3).join("/").replace("device-hosts", "hosts")}`;
}

/**
 * Whether two places are the same one to the user. In a workspace that is the same chat; while no
 * chat has focus, the workspace still counts as the place it was before.
 */
export function samePlace(a: Place, b: Place): boolean {
  if (a.kind === "settings" || b.kind === "settings") return a.kind === b.kind;
  if (a.path !== b.path) return false;
  if (a.kind !== "workspace" || b.kind !== "workspace") return true;
  return a.agentId === b.agentId || a.agentId === null || b.agentId === null;
}
