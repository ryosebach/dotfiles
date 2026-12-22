import { randomUUID } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { type AutoplayStatus, SPEECH_ROW_KIND, SPEECH_ROW_VERSION } from "../shared/speech";

export type Paseo = PluginHandlerContext["paseo"];

/** How long a held row waits for its agent's turn to end before it is appended anyway. */
export const HOLD_LIMIT_MS = 10 * 60 * 1000;

interface HeldRow {
  paseo: Paseo;
  agentId: string;
  text: string;
  autoplay?: AutoplayStatus;
  /** Counts changes, so that a change made while the row is being appended is appended too. */
  revision: number;
  releasing: boolean;
  timer: ReturnType<typeof setTimeout>;
}

/** Rows waiting for their agent's turn to end, by row ID, in the order they were held. */
const held = new Map<string, HeldRow>();

async function append(paseo: Paseo, agentId: string, id: string, text: string, autoplay?: AutoplayStatus): Promise<void> {
  await paseo.agents.ref(agentId).timeline.append({
    type: "plugin",
    id,
    kind: SPEECH_ROW_KIND,
    version: SPEECH_ROW_VERSION,
    data: autoplay ? { text, autoplay } : { text },
  });
}

/**
 * Puts a speech row in the agent's chat and returns its ID. The row shows the text, a play button and, when
 * auto-play is on, what the Mac did about playing it. Posting again with the same `id` replaces the row, or, while
 * the row is still held (`holdSpeechRow`), changes what will be appended.
 */
export async function postSpeechRow(
  paseo: Paseo,
  agentId: string,
  text: string,
  autoplay?: AutoplayStatus,
  id: string = randomUUID(),
): Promise<string> {
  const row = held.get(id);
  if (row) {
    row.text = text;
    row.autoplay = autoplay;
    row.revision += 1;
    return id;
  }
  await append(paseo, agentId, id, text, autoplay);
  return id;
}

/**
 * Keeps a speech row until the agent's turn ends (`releaseHeldRows`) and returns its ID. When a turn has ended, Paseo
 * folds everything that came before the agent's last reply, plugin rows included, under the turn's summary; a row
 * appended after the reply stays in view, play button and all. A row still held after `limitMs` is appended anyway.
 */
export function holdSpeechRow(
  paseo: Paseo,
  agentId: string,
  text: string,
  autoplay?: AutoplayStatus,
  id: string = randomUUID(),
  limitMs: number = HOLD_LIMIT_MS,
): string {
  const timer = setTimeout(() => {
    releaseRow(id).catch((error) => report(id, error));
  }, limitMs);
  timer.unref?.();
  held.set(id, { paseo, agentId, text, autoplay, revision: 0, releasing: false, timer });
  return id;
}

function report(id: string, error: unknown): void {
  console.error(`[chibi-voice] could not append the held row ${id}: ${error instanceof Error ? error.stack : String(error)}`);
}

async function releaseRow(id: string, paseo?: Paseo): Promise<void> {
  const row = held.get(id);
  if (!row || row.releasing) return;
  row.releasing = true;
  clearTimeout(row.timer);
  try {
    for (;;) {
      const seen = row.revision;
      await append(paseo ?? row.paseo, row.agentId, id, row.text, row.autoplay);
      if (row.revision === seen) break;
    }
  } finally {
    held.delete(id);
  }
}

/** Appends the rows held for an agent, oldest first. Called when the agent's turn ends. */
export async function releaseHeldRows(paseo: Paseo, agentId: string): Promise<void> {
  const ids = [...held].filter(([, row]) => row.agentId === agentId).map(([id]) => id);
  for (const id of ids) await releaseRow(id, paseo).catch((error) => report(id, error));
}

/** Appends every held row, as the plugin stops. */
export async function releaseAllHeldRows(): Promise<void> {
  for (const id of [...held.keys()]) await releaseRow(id).catch((error) => report(id, error));
}
