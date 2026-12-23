import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AGENT_PANEL, focusedAgentId, shownAgentIds } from "./chat-target";
import { openThroughDoor } from "./doors";
import { linkTo, placeAt, type WorkspacePlace, type WorkspaceView } from "./places";
import { createTrail, type Direction, type Stop } from "./trail";
import type { BrowserHistory } from "./web";

/** A place counts once the app has stayed there this long, not when it only passes through. */
const SETTLE_MS = 300;
/** A move that has not got there by now is taken to have failed. */
const MOVE_MS = 1000;

type App = {
  client: Pick<PluginClientContext, "workspaceLayout" | "composers">;
  history: BrowserHistory;
  openLink(url: string): Promise<void>;
  lastFocusedChatIn(workspaceId: string): string | null;
};

/**
 * Follows where the user goes in the app, for "戻る" and "進む".
 *
 * The browser's own history cannot do this alone. Paseo rewrites the current entry when it goes from
 * one workspace to another, and it opens a workspace by dropping the screens above it. So the plugin
 * keeps its own trail and opens each place again: a workspace the way a press in the sidebar does,
 * and a screen through the history entry that still shows it, or else anew. The entry also brings a
 * screen that is still open under the one on top back as it was, scroll position and all. Pushing
 * entries of its own would make the app build its screens, chats included, again.
 */
export function followPlaces({ client, history, openLink, lastFocusedChatIn }: App) {
  const trail = createTrail();
  let movedAt = 0;
  let settling: ReturnType<typeof setTimeout> | undefined;
  let chats: { workspaceId: string; unsubscribe: () => void } | null = null;

  /** Whether the plugin's host has the workspace; once archived, it does not. */
  function isKnown(workspaceId: string): boolean {
    try {
      // Does nothing without a tab of that id, but throws for a workspace that is not known.
      client.workspaceLayout(workspaceId).focus("");
      return true;
    } catch {
      return false;
    }
  }

  function viewOf(workspaceId: string): WorkspaceView {
    const layout = client.workspaceLayout(workspaceId).get();
    return { agentId: focusedAgentId(layout), shownAgentIds: shownAgentIds(layout), known: isKnown(workspaceId) };
  }

  function onScreen(): Stop | null {
    const entry = history.current();
    const place = entry && placeAt(entry.address, viewOf);
    return place && { place, entry };
  }

  /** Records the place on screen, and returns whether it is one that is recorded. */
  function look(): boolean {
    clearTimeout(settling);
    const stop = onScreen();
    followChatsOf(stop?.place.kind === "workspace" ? stop.place.workspaceId : null);
    if (stop) trail.see(stop);
    return stop !== null;
  }

  /** Where a move leads counts at once, because the user may go on from there right away. */
  function lookForArrival(): void {
    const stop = trail.moving() ? onScreen() : null;
    if (stop) trail.arrive(stop);
  }

  /** The address, or the chats on screen, changed. */
  function noteChange(): void {
    lookForArrival();
    clearTimeout(settling);
    settling = setTimeout(look, SETTLE_MS);
  }

  /** Switching between chats leaves the address as it is, so the layout has to tell. */
  function followChatsOf(workspaceId: string | null): void {
    if (chats?.workspaceId === workspaceId) return;
    chats?.unsubscribe();
    chats = null;
    if (workspaceId === null) return;
    const layout = client.workspaceLayout(workspaceId);
    const chatsOf = () => [focusedAgentId(layout.get()), ...shownAgentIds(layout.get())].join();
    let before = chatsOf();
    const unsubscribe = layout.subscribe(() => {
      // The layout also changes with every new title, as of a terminal that shows its progress there.
      const now = chatsOf();
      if (now === before) return;
      before = now;
      noteChange();
    });
    chats = { workspaceId, unsubscribe };
  }

  /** Opens a place again, or returns false when it is gone. */
  function open({ place, entry }: Stop): boolean {
    if (place.kind === "workspace") return openWorkspace(place);
    if (history.goTo(entry)) return true;
    if (place.kind === "screen") return openThroughDoor(place);
    void openLink(linkTo(place));
    return true;
  }

  function openWorkspace(place: WorkspacePlace): boolean {
    const { workspaceId, agentId, known } = place;
    if (known && !isKnown(workspaceId)) return false;
    if (known && agentId !== null) {
      if (client.composers({ agentId }).length === 0) return false;
      const layout = client.workspaceLayout(workspaceId);
      // A diff or a file in front of the chat stays there, as the user left it.
      const chat = focusedAgentId(layout.get()) ?? lastFocusedChatIn(workspaceId);
      if (chat !== agentId) layout.open({ panelId: AGENT_PANEL, params: { agentId } });
    }
    if (history.current()?.address !== place.path) void openLink(linkTo(place));
    return true;
  }

  const stopListening = history.onChange(noteChange);
  noteChange();

  return {
    go(direction: Direction): void {
      const onTrail = look();
      // One move at a time: with the keys held down, the app is still on its way to the last place.
      if (trail.moving() && Date.now() - movedAt < MOVE_MS) return;
      movedAt = Date.now();
      trail.go(direction, onTrail, open);
      // Another chat of the same workspace is on screen by now.
      lookForArrival();
    },
    stop(): void {
      clearTimeout(settling);
      chats?.unsubscribe();
      stopListening();
    },
  };
}
