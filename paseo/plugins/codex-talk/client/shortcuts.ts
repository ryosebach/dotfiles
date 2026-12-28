import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { createController } from "./controller";
import { reviewHost } from "./review";
import { activePage, keyHeld, type ReplyMode } from "./web";

type Start = (mode: ReplyMode) => Promise<void>;
type Controller = Pick<ReturnType<typeof createController>, "shortcut" | "snapshot">;

const bindings = [
  { id: "voice", title: "Codex と話す（音声で返答・もう一度で終了）", icon: "Mic", combo: "Cmd+Shift+U" },
  { id: "text", title: "Codex と話す（文字で返答・もう一度で終了）", icon: "Captions", combo: "Cmd+Alt+U" },
] as const;

// Global bindings continue to control an existing call on PRs and job screens.
// A PR starts a temporary call. Other routes still require a focused Codex composer.
export function registerKeys(client: PluginClientContext, controller: Controller, review?: (mode: ReplyMode) => void) {
  const targets = new Map<string, { host: string; workspace: string; start: Start }>();
  function run(mode: ReplyMode) {
    if (keyHeld()) return;
    if (controller.snapshot()) return controller.shortcut(mode);
    const page = activePage();
    if (!page || page.dialog) return;
    if (reviewHost(page)) return review?.(mode);
    const match = /^\/h\/([^/]+)\/workspace\/([^/]+)$/.exec(page.pathname);
    if (!match) return;
    let host: string, workspace: string;
    try {
      host = decodeURIComponent(match[1]);
      workspace = decodeURIComponent(match[2]);
    } catch {
      return;
    }
    if (![...targets.values()].some(t => t.host === host && t.workspace === workspace)) return;
    const layout = client.workspaceLayout(workspace).get();
    const pane = layout.panes.find(p => p.kind === "main" && p.id === layout.focusedPaneId);
    if (!pane || !pane.activeTabId || pane.activeTabId !== layout.focusedTabId) return;
    const tab = layout.tabs.find(t => t.id === pane.activeTabId && t.paneId === pane.id);
    if (tab?.panelId !== "paseo/agent" || typeof tab.params.agentId !== "string") return;
    const target = targets.get(tab.params.agentId);
    if (target?.host === host && target.workspace === workspace) return target.start(mode);
  }
  const cleanups: Array<() => void> = [];
  for (const { id, title, icon, combo } of bindings) {
    cleanups.push(
      client.addAction({ id, title, context: "global", icon, run: () => run(id) }),
      client.addCommandCenterItem({ id, action: id, keywords: ["voice", "talk", id] }),
    );
    try {
      cleanups.push(client.addKeybinding({ action: id, combo }));
    } catch {
      // A rejected binding should leave the buttons and Command Center usable.
      console.warn("Codex と話すのキーを登録できませんでした", combo);
    }
  }
  return {
    bind(agentId: string, host: string, workspace: string, start: Start) {
      const target = { host, workspace, start };
      targets.set(agentId, target);
      return () => { if (targets.get(agentId) === target) targets.delete(agentId); };
    },
    remove() {
      targets.clear();
      for (const cleanup of cleanups.reverse()) cleanup();
    },
  };
}
