import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AttentionBadge } from "./client/attention-badge";
import { BoardPanel } from "./client/board-panel";
import { makeJobsPill } from "./client/jobs-pill";

const PANEL_ID = "board";
const OPEN_ACTION = "board.open";

export default function contribute(client: PluginClientContext) {
  /** Shows the board tab in the Explorer, then reveals the Explorer in case it was hidden. */
  function openBoard(workspaceId: string) {
    const layout = client.workspaceLayout(workspaceId);
    layout.open({ panelId: PANEL_ID }, { placement: { type: "explorer" } });
    layout.explorer.show();
  }

  const cleanups = [
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "ジョブ",
      icon: "ListTodo",
      locations: ["explorer"],
      Component: BoardPanel,
    }),
    client.addComposerPillItem({ id: "jobs", title: "ジョブ", Component: makeJobsPill(openBoard) }),
    // An action can be bound to keys, and the user can change them in Settings → Shortcuts.
    client.addAction({
      id: OPEN_ACTION,
      title: "ジョブボードを開く",
      icon: "ListTodo",
      context: "workspace",
      run: ({ workspace }) => openBoard(workspace.id),
    }),
    // Next to Paseo's own Explorer keys: ⌘⇧E opens Files and ⌘⇧G opens Changes.
    client.addKeybinding({ action: OPEN_ACTION, combo: "Mod+Shift+J" }),
    // The row takes its title and icon from the action and shows its keys.
    client.addCommandCenterItem({ id: "open-board", action: OPEN_ACTION, keywords: ["jobs", "job board"] }),
  ];
  // Apps older than the row badge API do not have the method.
  if (client.addWorkspaceRowBadgeItem) {
    cleanups.push(
      client.addWorkspaceRowBadgeItem({
        id: "attention",
        title: "ジョブの判断待ちと確認待ち",
        icon: "ListTodo",
        Component: AttentionBadge,
      }),
    );
  }
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
