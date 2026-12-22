/** A time as the board shows it: "12/22 18:04", with the year in front when it is not this year. */
export function shortTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return date.getFullYear() === now.getFullYear() ? day : `${date.getFullYear()}/${day}`;
}

/** What an agent is doing, in the board's words. */
export const AGENT_STATUS_LABELS: Record<string, string> = {
  initializing: "準備中",
  idle: "待機中",
  running: "作業中",
  error: "エラー",
  closed: "閉じた",
};
