/**
 * Links to pages of an enterprise's own GitHub, `<name>.ghe.com`, and what a card shows of one.
 *
 * Every page there asks for a sign-in, so its HTML says nothing of what it is about. The card is made
 * of what GitHub's API says of the thing the link names instead: this module reads the link and shapes
 * the answers, and server/github.ts does the asking.
 *
 * This module has no imports, so that it can run outside the Paseo bundle as well.
 */

const ENTERPRISE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ghe\.com$/;
const NAME = /^[A-Za-z0-9_.-]+$/;
const NUMBER = /^[1-9]\d{0,17}$/;
const FULL_SHA = /^[0-9a-f]{40}$/i;

/** The first and the last of some lines, counted from 1. */
export type Lines = [number, number];

/**
 * The thing a link names. `at` is what follows `blob/` or `tree/` in the address: the name of a
 * branch, a tag or a commit, which may have slashes in it, and then a path.
 */
export type GitHubPage = { host: string; owner: string; repo: string } & (
  | { type: "repo" }
  | { type: "commit"; sha: string }
  | { type: "file"; at: string[]; lines: Lines | null; anchor: string | null }
  | { type: "folder"; at: string[] }
  | { type: "run"; run: string; job: string | null }
  | { type: "discussion"; number: number }
);

/**
 * What a link to an enterprise's GitHub names, or null when it is something no card is made of. Pull
 * requests and issues are among those: pr-review shows them.
 */
export function githubPageOf(href: string): GitHubPage | null {
  let url: URL;
  let parts: string[];
  try {
    url = new URL(href);
    parts = url.pathname
      .split("/")
      .filter((part) => part !== "")
      .map(decodeURIComponent);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "" || !ENTERPRISE_HOST.test(url.hostname)) return null;
  const [owner, name, section, ...rest] = parts;
  if (!owner || !name || !NAME.test(owner) || !NAME.test(name)) return null;
  const repository = { host: url.hostname, owner, repo: name.replace(/\.git$/, "") };
  switch (section) {
    case undefined:
      return { ...repository, type: "repo" };
    case "commit":
      return rest.length === 1 && /^[0-9a-f]{7,40}$/i.test(rest[0]) ? { ...repository, type: "commit", sha: rest[0] } : null;
    case "blob":
    case "blame":
      return rest.length >= 2 ? { ...repository, type: "file", at: rest, ...fragmentOf(url.hash) } : null;
    case "tree":
      return rest.length >= 1 ? { ...repository, type: "folder", at: rest } : null;
    case "actions": {
      const [runs, run, ...more] = rest;
      if (runs !== "runs" || !NUMBER.test(run ?? "")) return null;
      const job = more[0] === "job" && NUMBER.test(more[1] ?? "") ? more[1] : null;
      return { ...repository, type: "run", run, job };
    }
    case "discussions":
      return rest.length === 1 && NUMBER.test(rest[0]) ? { ...repository, type: "discussion", number: Number(rest[0]) } : null;
    default:
      return null;
  }
}

/** The lines (`#L10`, `#L10-L20`, `#L10C5-L12C8`) or the heading a link to a file ends in. */
function fragmentOf(hash: string): { lines: Lines | null; anchor: string | null } {
  const raw = hash.replace(/^#/, "");
  if (raw === "") return { lines: null, anchor: null };
  const match = /^L(\d{1,7})(?:C\d+)?(?:-L?(\d{1,7})(?:C\d+)?)?$/.exec(raw);
  if (match) {
    const from = Math.max(1, Number(match[1]));
    const to = Math.max(1, Number(match[2] ?? match[1]));
    return { lines: [Math.min(from, to), Math.max(from, to)], anchor: null };
  }
  try {
    return { lines: null, anchor: decodeURIComponent(raw) };
  } catch {
    return { lines: null, anchor: raw };
  }
}

/** Whether a file is prose, shown by its heading and first paragraph unless the link points at lines. */
export const isMarkdown = (path: string): boolean => /\.(?:md|mdx|markdown)$/i.test(path);

/** Whether a card shows lines of code, and so needs more room than others. */
export const showsCode = (page: GitHubPage): boolean => page.type === "file" && (page.lines !== null || !isMarkdown(page.at[page.at.length - 1]));

/** The most parts the name of a branch is taken to have. */
const MAX_REF_PARTS = 5;

/**
 * The ways to split `at` into the name of a branch, tag or commit and a path in it. The address does
 * not say where the name ends: `feat/x/README.md` can be on `feat` or on `feat/x`. Git lets only one
 * of the two exist, so the one GitHub finds is the one meant.
 */
export function splitsOf({ type, at }: Extract<GitHubPage, { type: "file" | "folder" }>): { ref: string; path: string }[] {
  if (FULL_SHA.test(at[0])) return [{ ref: at[0], path: at.slice(1).join("/") }];
  const most = Math.min(MAX_REF_PARTS, type === "folder" ? at.length : at.length - 1);
  return Array.from({ length: most }, (_, index) => ({ ref: at.slice(0, index + 1).join("/"), path: at.slice(index + 1).join("/") }));
}

/** A commit by its first characters, as GitHub writes it; any other name as it is. */
export const shortRef = (ref: string): string => (FULL_SHA.test(ref) ? ref.slice(0, 7) : ref);

/** The most lines of code a card shows. */
export const MAX_LINES = 12;
/** Lines shown before and after the ones linked, while there is room. */
const AROUND = 2;
const MAX_COLUMNS = 160;

/**
 * Lines of a file for a card. `first` is the number of the first one. `linked` are the ones the link
 * points at, null when it points at none and the start of the file is shown. `rest` is how many more
 * there are of what is shown: of the lines linked, or of the file.
 */
export type Code = { first: number; lines: string[]; linked: Lines | null; rest: number };

/** The lines a link points at with a few around them, or the start of the file. Null when the file has no such lines. */
export function codeOf(text: string, linked: Lines | null): Code | null {
  const all = text.split(/\r?\n/);
  if (all[all.length - 1] === "") all.pop();
  const from = linked ? linked[0] : 1;
  const to = linked ? Math.min(linked[1], all.length) : all.length;
  if (from > to) return null;
  const spare = linked ? Math.max(0, MAX_LINES - (to - from + 1)) : 0;
  const first = from - Math.min(AROUND, spare, from - 1);
  const last = Math.min(all.length, linked ? to + AROUND : to, first + MAX_LINES - 1);
  return { first, lines: outdented(all.slice(first - 1, last)), linked: linked ? [from, to] : null, rest: Math.max(0, to - last) };
}

/** Lines without the indentation they share, tabs made two spaces, each cut to what a card could show. */
function outdented(lines: readonly string[]): string[] {
  const spaced = lines.map((line) => line.replace(/\t/g, "  ").trimEnd());
  const shared = Math.min(...spaced.filter((line) => line !== "").map((line) => line.length - line.trimStart().length));
  return spaced.map((line) => line.slice(Number.isFinite(shared) ? shared : 0).slice(0, MAX_COLUMNS));
}

/** A commit message: its first line, and the rest without the trailers (`Co-authored-by: …`) it ends in. */
export function messageOf(message: string): { title: string; body: string } {
  const [title = "", ...rest] = message.trim().split(/\r?\n/);
  const paragraphs = rest.join("\n").trim().split(/\n\s*\n/);
  while (paragraphs.length > 0 && paragraphs[paragraphs.length - 1].split("\n").every((line) => /^[A-Za-z][A-Za-z-]*: \S/.test(line.trim()))) paragraphs.pop();
  return { title, body: paragraphs.join("\n\n") };
}

/** How something stands, for a mark on the card: `good` and `bad` are over, `busy` is not yet. */
export type State = { tone: "good" | "bad" | "busy" | "quiet"; label: string };

/** The checks of a commit, taken together. */
export function checksState(state: string | null): State | null {
  switch (state) {
    case "SUCCESS":
      return { tone: "good", label: "CI 成功" };
    case "FAILURE":
    case "ERROR":
      return { tone: "bad", label: "CI 失敗" };
    case "PENDING":
    case "EXPECTED":
      return { tone: "busy", label: "CI 実行中" };
    default:
      return null;
  }
}

/** A run of GitHub Actions, or a job of one, by the names GitHub's REST API has for it. */
export function runState(status: string | null, conclusion: string | null): State {
  if (status !== "completed") return { tone: "busy", label: status === "in_progress" ? "実行中" : "待機中" };
  switch (conclusion) {
    case "success":
      return { tone: "good", label: "成功" };
    case "failure":
    case "startup_failure":
      return { tone: "bad", label: "失敗" };
    case "timed_out":
      return { tone: "bad", label: "時間切れ" };
    case "action_required":
      return { tone: "busy", label: "操作待ち" };
    case "cancelled":
      return { tone: "quiet", label: "キャンセル" };
    case "skipped":
      return { tone: "quiet", label: "スキップ" };
    default:
      return { tone: "quiet", label: "終了" };
  }
}

/** 「3 分前」, or the date for anything older than a month. Null for no time. */
export function agoOf(iso: string | null | undefined, now: number = Date.now()): string | null {
  const time = Date.parse(iso ?? "");
  if (Number.isNaN(time)) return null;
  const minutes = Math.floor(Math.max(0, now - time) / 60_000);
  if (minutes < 1) return "たった今";
  if (minutes < 60) return `${minutes} 分前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 時間前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 日前`;
  const date = new Date(time);
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`;
}

/** How long something took: 「48 秒」, 「3 分 12 秒」 or 「1 時間 5 分」. Null when either end is missing. */
export function tookOf(from: string | null | undefined, to: string | null | undefined): string | null {
  const seconds = Math.round((Date.parse(to ?? "") - Date.parse(from ?? "")) / 1000);
  if (Number.isNaN(seconds) || seconds < 0) return null;
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 時間 ${minutes % 60} 分`;
}
