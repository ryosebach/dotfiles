import type { AutoplayStatus, VoiceSettings } from "../shared/speech";
import { type Decision, decide } from "./conditions";
import { inCodexCall, play } from "./player";
import { holdSpeechRow, type Paseo, postSpeechRow } from "./rows";
import { synthesize, warmUp } from "./voice";

/**
 * Posts a speech row and, when the auto-play conditions hold, plays it on the Mac running the daemon. The play
 * button on the row works either way. Used by the read_aloud tool and by /chibi-voice.
 */

const WAIT_STEP_MS = 2_000;
const WAIT_LIMIT_MS = 60_000;
const CALL_REASON = "Codex と音声で会話中です";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function decided(values: VoiceSettings): Promise<Decision> {
  if (values.autoplay === "off") return { play: false, reason: "自動再生は切ってあります" };
  if (inCodexCall()) return { play: false, reason: CALL_REASON };
  try {
    return await decide(values.autoplay, values.homeRouters, values.meetingApps, values.dictationApps);
  } catch (error) {
    console.error(`[chibi-voice] could not read the Mac's audio state: ${message(error)}`);
    return { play: false, reason: `Mac の状態を確かめられませんでした（${message(error)}）` };
  }
}

const playedNote = (output: string): AutoplayStatus => ({ state: "played", note: `この Mac で自動で再生しました（${output}）` });
const skippedNote = (reason: string): AutoplayStatus => ({ state: "skipped", note: `自動では鳴らしませんでした：${reason}` });

/** Waits for the dictation app to let go of the microphone, then decides again. */
async function afterDictation(values: VoiceSettings): Promise<Decision> {
  const until = Date.now() + WAIT_LIMIT_MS;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
    const decision = await decided(values);
    if (!decision.play || !decision.waitForMic) return decision;
    if (Date.now() >= until) return { play: false, reason: "音声入力が 1 分たっても終わりませんでした" };
  }
}

async function playOnMac(
  paseo: Paseo,
  agentId: string,
  id: string,
  text: string,
  first: Extract<Decision, { play: true }>,
  values: VoiceSettings,
): Promise<void> {
  try {
    let decision: Decision = first;
    if (first.waitForMic) {
      decision = await afterDictation(values);
      if (!decision.play) {
        await postSpeechRow(paseo, agentId, text, skippedNote(decision.reason), id);
        return;
      }
      await postSpeechRow(paseo, agentId, text, playedNote(decision.output), id);
    }
    // A call can start while the row is being posted, synthesized, queued or played.
    const outcome = inCodexCall() ? "skipped" : await play((await synthesize(text, values)).wav);
    if (outcome === "skipped") await postSpeechRow(paseo, agentId, text, skippedNote(CALL_REASON), id);
    if (outcome === "interrupted") {
      await postSpeechRow(paseo, agentId, text, { state: "skipped", note: "Codex との通話が始まったので自動再生を止めました" }, id);
    }
  } catch (error) {
    console.error(`[chibi-voice] auto-play failed: ${error instanceof Error ? error.stack : String(error)}`);
    await postSpeechRow(paseo, agentId, text, skippedNote(`再生に失敗しました（${message(error)}）`), id).catch(() => {});
  }
}

/**
 * Posts the row with what the Mac will do about it, and returns that for the caller to report. With `hold`, the row
 * waits for the agent's turn to end (see holdSpeechRow) while the Mac plays it right away.
 */
export async function postReadout(
  paseo: Paseo,
  agentId: string,
  text: string,
  values: VoiceSettings,
  { hold = false }: { hold?: boolean } = {},
): Promise<{ id: string; autoplay: AutoplayStatus | null }> {
  warmUp();
  const post = async (status?: AutoplayStatus) =>
    hold ? holdSpeechRow(paseo, agentId, text, status) : await postSpeechRow(paseo, agentId, text, status);
  if (values.autoplay === "off") return { id: await post(), autoplay: null };
  const decision = await decided(values);
  const status: AutoplayStatus = !decision.play
    ? skippedNote(decision.reason)
    : decision.waitForMic
      ? { state: "waiting", note: "音声入力が終わったら、この Mac で自動で再生します" }
      : playedNote(decision.output);
  const id = await post(status);
  if (decision.play) void playOnMac(paseo, agentId, id, text, decision, values);
  return { id, autoplay: status };
}
