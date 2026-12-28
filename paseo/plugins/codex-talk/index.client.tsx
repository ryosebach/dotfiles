import { openExternalUrl, useAgent, type PluginClientContext, type PluginChatFooterItemProps, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { ComposerPill, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { View } from "react-native";
import { createController } from "./client/controller";
import { PictureSettings } from "./client/settings";
import { registerReview, showReviewError } from "./client/review";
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
  const review = registerReview(async () => (await client.paseo.hosts.list()).self.serverId,
    controller, openExternalUrl, showReviewError);
  const keys = registerKeys(client, controller, review.start);
  function TalkButton({ agentId, host, workspaceId }: PluginComposerPillItemProps) {
    const agent = useAgent(agentId);
    const current = useSyncExternalStore(controller.subscribe, controller.snapshot);
    const toast = useToast();
    const title = agent?.title || "Codex";
    const available = agent?.provider === "codex" && !agent.background;
    const begin = useCallback((mode: ReplyMode) =>
      controller.start(agentId, host.id, title, message => toast.error(message), mode, workspaceId, openExternalUrl),
      [agentId, host.id, title, toast, workspaceId]);
    useEffect(() => {
      if (available) return keys.bind(agentId, host.id, workspaceId, begin);
    }, [available, agentId, host.id, workspaceId, begin]);
    if (!available || (current && current !== agentId)) return null;
    if (current) return <ComposerPill icon="PhoneOff" label="通話を終了" onPress={controller.stop} />;
    return <>
      <ComposerPill icon="Mic" label="声で話す" title="声を OpenAI に送信し、音声で返答（設定に応じて画面の文字も OpenAI に共有）"
        onPress={() => begin("voice")} />
      <ComposerPill icon="Captions" label="文字で返答" title="声を OpenAI に送信し、通話バーに文字で返答（設定に応じて画面の文字も OpenAI に共有）"
        onPress={() => begin("text")} />
    </>;
  }
  const cleanups = [
    keys.remove, review.remove,
    client.addSettingsScreen({ id: "pictures", title: "画面共有と画像の読み取り", icon: "Image", Component: PictureSettings }),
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
