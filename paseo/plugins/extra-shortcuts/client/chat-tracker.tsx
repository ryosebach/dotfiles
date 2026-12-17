import { useWorkspaceLayout, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { useEffect } from "react";
import { focusedAgentId } from "./chat-target";

/** The chat the user focused last, per workspace on this client. Starts empty after a reload. */
const lastFocusedChat = new Map<string, string>();

export function lastFocusedChatIn(workspaceId: string): string | null {
  return lastFocusedChat.get(workspaceId) ?? null;
}

/**
 * Registered as a composer pill so that Paseo mounts it while a chat is on screen. It draws nothing:
 * it only records which chat has focus, so "チャットに戻る" can go back to it from a diff or a file.
 */
export function ChatFocusTracker({ workspaceId }: PluginComposerPillItemProps) {
  const agentId = useWorkspaceLayout(workspaceId, focusedAgentId);
  useEffect(() => {
    if (agentId) lastFocusedChat.set(workspaceId, agentId);
  }, [workspaceId, agentId]);
  return null;
}
