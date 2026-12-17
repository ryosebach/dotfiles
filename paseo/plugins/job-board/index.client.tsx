import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AttentionBadge } from "./client/attention-badge";
import { BoardPanel } from "./client/board-panel";
import { makeJobsPill } from "./client/jobs-pill";

const PANEL_ID = "board";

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
    client.addCommandCenterItem({
      id: "open-board",
      title: "ジョブボードを開く",
      icon: "ListTodo",
      context: "workspace",
      onSelect: ({ workspace }) => openBoard(workspace.id),
    }),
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
