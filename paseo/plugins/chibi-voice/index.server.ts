import type { PluginServerContext } from "@getpaseo/plugin/server";
import { audioState, currentRouter, prepareConditions } from "./server/conditions";
import { stopPlayback } from "./server/player";
import { postReadout } from "./server/readout";
import { releaseAllHeldRows, releaseHeldRows } from "./server/rows";
import { offerReadAloudTool } from "./server/tool";
import { checkWord, listVoices, synthesize, warmUp } from "./server/voice";
import {
  autoplayStatusRpc,
  checkWordRpc,
  currentPlaceRpc,
  listVoicesRpc,
  postSpeechRpc,
  synthesizeRpc,
  type VoiceSettings,
  voiceSettings,
} from "./shared/speech";

/** Logs a failure, which otherwise only reaches the app that called, and passes it on. */
function logged(what: string) {
  return (error: unknown): never => {
    console.error(`[chibi-voice] ${what} failed: ${error instanceof Error ? error.stack : String(error)}`);
    throw error;
  };
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(voiceSettings);

  /** The settings as saved, or their defaults when the document cannot be read. */
  async function readSettings(): Promise<VoiceSettings> {
    const state = await settings.read();
    if (state.status === "ready") return state.values;
    console.error(`[chibi-voice] settings are invalid, using the defaults: ${state.error}`);
    return voiceSettings.schema.parse({});
  }

  server.handle(postSpeechRpc, async ({ agentId, text }, { paseo }) => {
    const { id } = await readSettings()
      .then((values) => postReadout(paseo, agentId, text, values))
      .catch(logged(`posting a row to agent ${agentId}`));
    return { id };
  });

  server.handle(synthesizeRpc, async ({ text }) => {
    const { wav, seconds } = await readSettings()
      .then((values) => synthesize(text, values))
      .catch(logged("speaking a row"));
    return { base64: wav.toString("base64"), mimeType: "audio/wav" as const, seconds };
  });

  server.handle(listVoicesRpc, async () => ({ voices: await listVoices().catch(logged("listing the voices")) }));

  server.handle(checkWordRpc, async (word) => await checkWord(word).catch(logged("checking a word")));

  server.handle(currentPlaceRpc, async () => ({ router: await currentRouter().catch(logged("reading the router")) }));

  server.handle(autoplayStatusRpc, async () => {
    try {
      const [state, values, router] = await Promise.all([audioState(), readSettings(), currentRouter()]);
      return {
        output: state.output,
        microphoneApps: state.mic,
        atHome: values.homeRouters.length > 0 ? router !== null && values.homeRouters.includes(router) : null,
        error: null,
      };
    } catch (error) {
      return { output: null, microphoneApps: [], atHome: null, error: error instanceof Error ? error.message : String(error) };
    }
  });

  // Gives read_aloud to agents in the tool's folders. Agents whose tools this changes reopen before their next prompt.
  offerReadAloudTool(server, readSettings);

  // read_aloud holds its row until the turn ends, so that the row comes after the agent's reply and stays in view.
  server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
    await releaseHeldRows(paseo, agent.id);
  });

  // Load chibi-tts and compile the audio-state helper shortly after the plugin starts, so that a failure shows in
  // the plugin logs right away and the first row does not wait for either.
  const timer = setTimeout(() => {
    warmUp();
    prepareConditions();
  }, 1000);
  return async () => {
    clearTimeout(timer);
    stopPlayback();
    // Rows of turns that have not ended yet still reach their chats.
    await releaseAllHeldRows();
  };
}
