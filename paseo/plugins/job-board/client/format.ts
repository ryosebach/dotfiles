import type { UntickResult } from "../shared/board";
import { STATE_STYLES } from "./palette";

/** A time as the board shows it: "12/22 18:04", with the year in front when it is not this year. */
export function shortTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return date.getFullYear() === now.getFullYear() ? day : `${date.getFullYear()}/${day}`;
}

/**
 * What went wrong, as this plugin says it. Around the message of a call that failed, Paseo puts words
 * of its own: "Request failed: … requestType=… code=…".
 */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Request failed: /, "").replace(/(?: requestType=\S+)?(?: code=\S+)?$/, "");
}

/** What the user is told after taking back ticks: where the jobs went, and why others stayed. */
export function untickText({ restored, kept }: UntickResult): string {
  const sentences: string[] = [];
  if (restored.length === 1) sentences.push(`ジョブ ${restored[0].id} を${STATE_STYLES[restored[0].state].label}に戻しました`);
  if (restored.length > 1) sentences.push(`${restored.length} 件のジョブを元に戻しました`);
  if (kept.length === 1) sentences.push(keptText(kept[0]));
  if (kept.length > 1) sentences.push(`${kept.length} 件は、そのあいだにエージェントが変えたので、戻していません`);
  return sentences.length > 1 ? `${sentences.join("。")}。` : (sentences[0] ?? "");
}

function keptText({ id, state }: UntickResult["kept"][number]): string {
  if (state === null) return `ジョブ ${id} は、もうボードにないので、戻せません`;
  if (state === "done") return `ジョブ ${id} は、エージェントが完了にしたので、戻していません`;
  return `ジョブ ${id} は、エージェントが${STATE_STYLES[state].label}に変えたので、戻していません`;
}

/** What an agent is doing, in the board's words. */
export const AGENT_STATUS_LABELS: Record<string, string> = {
  initializing: "準備中",
  idle: "待機中",
  running: "作業中",
  error: "エラー",
  closed: "閉じた",
};
