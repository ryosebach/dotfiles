import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ACTIONS, type ActionSpec } from "./client/actions";
import { AutoPrereviewSettings } from "./client/auto-settings";
import { openDoor } from "./client/door";
import { PrLinkPreview } from "./client/link-preview";
import { PrListScreen } from "./client/list-screen";
import { PrReviewScreen } from "./client/review-screen";
import { PrSidebarItem } from "./client/sidebar-item";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addScreen({ id: "prs", title: "PR", Component: PrListScreen }),
    client.addScreen({
      id: "pr",
      title: (params) => (params.repo && params.number ? `${params.repo} #${params.number}` : "PR"),
      Component: PrReviewScreen,
    }),
    client.addSidebarHeaderItem({ id: "prs", title: "PR", Component: PrSidebarItem }),
    client.addSettingsScreen({ id: "auto-prereview", title: "事前レビュー", icon: "Sparkles", Component: AutoPrereviewSettings }),
    client.addAction({
      id: ACTIONS.openList.id,
      title: ACTIONS.openList.title,
      icon: "GitPullRequest",
      context: "global",
      run: ({ openScreen }) => openScreen({ screenId: "prs" }),
    }),
    // The Command Center row shows the action's keys.
    client.addCommandCenterItem({ id: "open-prs", action: ACTIONS.openList.id, keywords: ["pull request", "review"] }),
  ];

  // The door the other plugins of this setup, such as the job board, open a pull request's screen
  // through (client/door.ts). Paseo gives a plugin no way to open another plugin's screen.
  cleanups.push(openDoor(globalThis, (input) => client.openScreen(input)));

  // Cards for links to pull requests in chats. An app without chat footer items goes without them.
  if (typeof client.addChatFooterItem === "function") {
    cleanups.push(client.addChatFooterItem({ id: "pr-link-preview", Component: PrLinkPreview }));
  }

  // A key string the app refuses costs only that key, not the screens and the sidebar row.
  const bind = (action: ActionSpec) => {
    const when = action.scope ? { scope: action.scope } : undefined;
    const bindings = [{ combo: action.combo }, ...(action.extra ?? [])];
    for (const binding of bindings) {
      try {
        // The first keys are saved under the action's id; more keys need an id of their own.
        const id = "id" in binding ? { id: binding.id } : {};
        cleanups.push(client.addKeybinding({ action: action.id, combo: binding.combo, ...id, when }));
      } catch (error) {
        console.error(`[pr-review] The keys "${binding.combo}" for ${action.id} were refused`, error);
      }
    }
  };
  bind(ACTIONS.openList);

  // The screens handle these with a mounted handler; without one open, the keys do nothing.
  // An action the app refuses costs only that action, like a refused key.
  const screenActions: ActionSpec[] = Object.values(ACTIONS).filter((action) => action.id !== ACTIONS.openList.id);
  for (const action of screenActions) {
    try {
      cleanups.push(client.addAction({ id: action.id, title: action.title, context: "global" }));
    } catch (error) {
      console.error(`[pr-review] The action ${action.id} was refused`, error);
      continue;
    }
    bind(action);
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
