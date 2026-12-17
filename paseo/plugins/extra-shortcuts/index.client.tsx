import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AGENT_PANEL, chatToReturnTo } from "./client/chat-target";
import { ChatFocusTracker, lastFocusedChatIn } from "./client/chat-tracker";

const RETURN_TO_CHAT = "chat.return";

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
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
