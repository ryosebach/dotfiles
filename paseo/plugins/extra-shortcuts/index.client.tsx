import { openExternalUrl, type PluginClientContext } from "@getpaseo/plugin/client";
import { followPlaces } from "./client/back-forward";
import { AGENT_PANEL, chatToReturnTo } from "./client/chat-target";
import { ChatFocusTracker, lastFocusedChatIn } from "./client/chat-tracker";
import { browserHistory } from "./client/web";

const RETURN_TO_CHAT = "chat.return";
const GO_BACK = "history.back";
const GO_FORWARD = "history.forward";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addComposerPillItem({ id: "chat-focus", title: "チャットに戻る", Component: ChatFocusTracker }),
    client.addAction({
      id: RETURN_TO_CHAT,
      title: "チャットに戻る",
      icon: "MessageSquare",
      context: "workspace",
      async run({ workspace, workspaceLayout, composers }) {
        const target = chatToReturnTo(workspaceLayout.get(), lastFocusedChatIn(workspace.id));
        if (!target) return;
        const [composer] = composers({ agentId: target.agentId });
        // A chat whose tab was closed is opened again only while its agent still exists.
        if (!target.tabOpen && !composer) return;
        workspaceLayout.open({ panelId: AGENT_PANEL, params: { agentId: target.agentId } });
        // The chat is on screen by now, so an input that refuses focus (dictation on a phone) is fine.
        await composer?.focus().catch(() => undefined);
      },
    }),
    // In Paseo, ⌘⇧ and a letter jumps to a kind of tab (⌘⇧E Files, ⌘⇧G Changes); C is for chat.
    // Cmd instead of Mod, because Ctrl+Shift+C copies in terminals on Windows and Linux.
    client.addKeybinding({ action: RETURN_TO_CHAT, combo: "Cmd+Shift+C" }),
    client.addCommandCenterItem({ id: "return-to-chat", action: RETURN_TO_CHAT, keywords: ["chat", "agent", "back"] }),
  ];

  // Phones have no such history, so the two actions are not offered there.
  if (browserHistory) {
    const places = followPlaces({ client, history: browserHistory, openLink: openExternalUrl, lastFocusedChatIn });
    cleanups.push(
      places.stop,
      client.addAction({ id: GO_BACK, title: "戻る", icon: "ArrowLeft", context: "global", run: () => places.go("back") }),
      client.addAction({ id: GO_FORWARD, title: "進む", icon: "ArrowRight", context: "global", run: () => places.go("forward") }),
      // The keys of browsers on macOS. Paseo's own default for them on a Mac is the previous and the
      // next workspace, which has to be moved to other keys in Settings → Shortcuts first.
      client.addKeybinding({ action: GO_BACK, combo: "Cmd+[" }),
      client.addKeybinding({ action: GO_FORWARD, combo: "Cmd+]" }),
      client.addCommandCenterItem({ id: "go-back", action: GO_BACK, keywords: ["back", "history", "previous"] }),
      client.addCommandCenterItem({ id: "go-forward", action: GO_FORWARD, keywords: ["forward", "history", "next"] }),
    );
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
