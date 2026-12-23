/**
 * Decides which agent chat "チャットに戻る" goes to, from the layout of the workspace.
 *
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

/** Panel id of an agent's chat tab. */
export const AGENT_PANEL = "paseo/agent";

/** The parts of the workspace layout this module reads. Paseo's layout state satisfies them. */
export type LayoutTab = {
  readonly id: string;
  readonly paneId: string | null;
  readonly panelId: string;
  readonly params: Readonly<Record<string, string | number | undefined>>;
};

export type LayoutPane = {
  readonly id: string;
  readonly kind: "main" | "explorer";
  readonly tabIds: readonly string[];
  readonly activeTabId: string | null;
};

export type LayoutState = {
  readonly panes: readonly LayoutPane[];
  readonly tabs: readonly LayoutTab[];
  readonly focusedPaneId: string | null;
  readonly focusedTabId: string | null;
};

export type ChatTarget = { agentId: string; tabOpen: boolean };

/** The agent of a chat tab, or null for any other kind of tab. */
export function agentIdOf(tab: LayoutTab | undefined): string | null {
  if (!tab || tab.panelId !== AGENT_PANEL) return null;
  const agentId = tab.params.agentId;
  return typeof agentId === "string" && agentId !== "" ? agentId : null;
}

/** The agent whose chat is the focused tab, or null when another kind of tab has focus. */
export function focusedAgentId(state: LayoutState): string | null {
  return agentIdOf(state.tabs.find((tab) => tab.id === state.focusedTabId));
}

/** The agents whose chats are on screen; more than one with panes side by side. */
export function shownAgentIds(state: LayoutState): string[] {
  const active = new Set(state.panes.filter((pane) => pane.kind === "main").map((pane) => pane.activeTabId));
  return state.tabs.filter((tab) => active.has(tab.id)).map(agentIdOf).filter((agentId) => agentId !== null);
}

/**
 * The chat to go back to, tried in this order:
 * 1. the focused tab, when it is a chat already;
 * 2. the chat the user focused last in this workspace, when its tab is still open;
 * 3. the chat nearest to the focused tab in the focused pane, looking left first;
 * 4. any other open chat, with main panes before the Explorer;
 * 5. the chat the user focused last, although its tab was closed.
 */
export function chatToReturnTo(state: LayoutState, lastFocused: string | null): ChatTarget | null {
  const focused = focusedAgentId(state);
  if (focused) return { agentId: focused, tabOpen: true };

  const openChats = new Set(state.tabs.map(agentIdOf).filter((agentId): agentId is string => agentId !== null));
  if (lastFocused && openChats.has(lastFocused)) return { agentId: lastFocused, tabOpen: true };

  const tabsById = new Map(state.tabs.map((tab) => [tab.id, tab]));
  const pane = state.panes.find((candidate) => candidate.id === state.focusedPaneId);
  if (pane) {
    const at = state.focusedTabId === null ? -1 : pane.tabIds.indexOf(state.focusedTabId);
    const nearestFirst = at < 0 ? pane.tabIds : [...pane.tabIds.slice(0, at).reverse(), ...pane.tabIds.slice(at + 1)];
    for (const tabId of nearestFirst) {
      const agentId = agentIdOf(tabsById.get(tabId));
      if (agentId) return { agentId, tabOpen: true };
    }
  }

  // A hidden Explorer is not listed in `panes`, so any tab outside a main pane counts as the Explorer.
  const mainPanes = new Set(state.panes.filter((candidate) => candidate.kind === "main").map((candidate) => candidate.id));
  const inMainPane = (tab: LayoutTab) => tab.paneId !== null && mainPanes.has(tab.paneId);
  for (const tab of [...state.tabs.filter(inMainPane), ...state.tabs.filter((tab) => !inMainPane(tab))]) {
    const agentId = agentIdOf(tab);
    if (agentId) return { agentId, tabOpen: true };
  }

  return lastFocused ? { agentId: lastFocused, tabOpen: false } : null;
}
