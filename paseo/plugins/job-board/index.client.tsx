import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ACTIONS, type ActionSpec } from "./client/actions";
import { AttentionBadge } from "./client/attention-badge";
import { BoardPanel } from "./client/board-panel";
import { openDoor } from "./client/door";
import { makeJobsPill } from "./client/jobs-pill";
import { JobsSidebarItem } from "./client/jobs-sidebar-item";
import { OVERVIEW_SCREEN, OverviewScreen } from "./client/overview";

const PANEL_ID = "board";
const OPEN_ACTION = "board.open";
const OVERVIEW_ACTION = "overview.open";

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
    // Every workspace's jobs on one page, opened from the sidebar, the Command Center, or its keys.
    client.addScreen({ id: OVERVIEW_SCREEN, title: "ジョブ一覧", Component: OverviewScreen }),
    client.addSidebarHeaderItem({ id: "jobs", title: "ジョブ", Component: JobsSidebarItem }),
    client.addAction({
      id: OVERVIEW_ACTION,
      title: "ジョブ一覧を開く",
      icon: "ListTodo",
      context: "global",
      run: ({ openScreen }) => openScreen({ screenId: OVERVIEW_SCREEN }),
    }),
    // Paseo's own keys, its menus and the other plugins here leave Mod+J free; ⌘⇧J opens the panel.
    client.addKeybinding({ action: OVERVIEW_ACTION, combo: "Mod+J" }),
    client.addCommandCenterItem({ id: "open-overview", action: OVERVIEW_ACTION, keywords: ["jobs", "job list", "overview", "tasks"] }),
    // The door the other plugins of this setup, such as extra-shortcuts, open the page through.
    openDoor(globalThis, OVERVIEW_SCREEN, (input) => client.openScreen(input), openBoard),
  ];
  // The keys of that page and of a job's detail view, which answer them while they are in front.
  for (const action of Object.values<ActionSpec>(ACTIONS)) {
    cleanups.push(client.addAction({ id: action.id, title: action.title, context: "global" }));
    const when = { scope: action.scope };
    for (const keys of [{ combo: action.combo }, ...(action.extra ?? [])]) {
      // Keys the app refuses must not take the rest of the plugin with them.
      try {
        cleanups.push(client.addKeybinding({ action: action.id, ...keys, when }));
      } catch (error) {
        console.error(`[job-board] The keys "${keys.combo}" for ${action.id} were refused`, error);
      }
    }
  }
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
