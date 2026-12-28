import { useAgent, type PluginClientContext, type PluginChatFooterItemProps, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { View } from "react-native";
import { createController } from "./client/controller";
import { registerKeys } from "./client/shortcuts";
import { supported, trackChat, type ReplyMode } from "./client/web";

function ChatAnchor({ agentId }: PluginChatFooterItemProps) {
  const ref = useRef<View>(null);
  useEffect(() => trackChat(agentId, ref.current), [agentId]);
  return <View ref={ref} pointerEvents="none" style={{ height: 0 }} />;
}

export default function contribute(client: PluginClientContext) {
  if (!supported()) return () => {};
  const controller = createController(client);
  const keys = registerKeys(client, controller);
  function TalkButton({ agentId, host, workspaceId }: PluginComposerPillItemProps) {
    const agent = useAgent(agentId);
    const current = useSyncExternalStore(controller.subscribe, controller.snapshot);
    const toast = useToast();
    const title = agent?.title || "Codex";
    const available = agent?.provider === "codex" && !agent.background;
    const begin = useCallback((mode: ReplyMode) =>
      controller.start(agentId, host.id, title, message => toast.error(message), mode),
      [agentId, host.id, title, toast]);
    useEffect(() => {
      if (available) return keys.bind(agentId, host.id, workspaceId, begin);
    }, [available, agentId, host.id, workspaceId, begin]);
    if (!available || (current && current !== agentId)) return null;
    if (current) return <ComposerPill icon="PhoneOff" label="通話を終了" onPress={controller.stop} />;
    return <>
      <ComposerPill icon="Mic" label="声で話す" title="声を OpenAI に送信し、音声で返答（画面共有はオフ）"
        onPress={() => begin("voice")} />
      <ComposerPill icon="Captions" label="文字で返答" title="声を OpenAI に送信し、通話バーに文字で返答（画面共有はオフ）"
        onPress={() => begin("text")} />
    </>;
  }
  const cleanups = [
    keys.remove,
    client.addComposerPillItem({ id: "talk", title: "Codex と話す", Component: TalkButton }),
    client.addChatFooterItem({ id: "anchor", Component: ChatAnchor }),
    client.addAction({ id: "hangup", title: "Codex との通話を終了", context: "global", icon: "PhoneOff", run: controller.stop }),
    client.addCommandCenterItem({ id: "hangup", action: "hangup", keywords: ["voice", "stop"] }),
  ];
  return () => {
    controller.stop();
    for (const cleanup of cleanups.reverse()) cleanup();
  };
}
