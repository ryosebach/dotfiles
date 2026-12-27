import type { PluginClientContext } from "@getpaseo/plugin/client";
import { makeVoiceSettingsScreen } from "./client/settings-screen";
import { makeSpeechRow } from "./client/speech-row";
import { postSpeechRpc, SAMPLE_TEXT, SPEECH_ROW_KIND, SPEECH_ROW_VERSION, speechRowSchema } from "./shared/speech";

export default function contribute(client: PluginClientContext) {
  const cleanups = [
    client.addSettingsScreen({ id: "voice", title: "読み上げ", icon: "Volume2", Component: makeVoiceSettingsScreen(client) }),
    client.addTimelineRenderer({
      kind: SPEECH_ROW_KIND,
      version: SPEECH_ROW_VERSION,
      schema: speechRowSchema,
      Component: makeSpeechRow(client),
    }),
    // For trying the row by hand: it posts a row to this chat and sends nothing to the agent.
    client.addSlashCommand({
      name: "chibi-voice",
      description: "読み上げの行をこのチャットに出す（試し用。押すまで鳴りません）",
      argumentHint: "読み上げる文章（省略すると試しの 1 文）",
      context: "agent",
      async onSubmit({ agent, args, rpc }) {
        await rpc(postSpeechRpc, { agentId: agent.id, text: args.trim() || SAMPLE_TEXT });
      },
    }),
  ];
  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
