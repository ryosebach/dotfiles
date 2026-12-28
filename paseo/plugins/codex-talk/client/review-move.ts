import { allowedPath } from "../shared/context";
import type { Source } from "./review-diff";

export type FileRequest = { name: string; line?: number };
export type FileJump = { path: string; headSha: string; line?: number; draft?: { old: boolean; text: string }; guide?: { point?: number; end: number; old: boolean; signal: AbortSignal } };

export const spokenPath = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s/g, "")
  .replace(/ドット/g, ".").replace(/スラッシュ/g, "/").replace(/\.ティー?エスエックス/g, ".tsx").replace(/\.ティー?エス/g, ".ts")
  .replace(/\.ジェー?エス/g, ".js");

// Recognition alone must never cause a move. Only complete, affirmative user
// requests can select a member of the foreground PR's changed-file list.
export function fileRequest(text: string): FileRequest | undefined {
  if (text.length > 360) return;
  const match = /^(.+?)(?:の?([1-9]\d{0,7})行目)?(?:を?(?:開いて|見て|表示して)|[にへ](?:移動して|飛んで|スクロールして|行って))(?:ください|みて)?[。.!]*$/u.exec(spokenPath(text));
  if (!match) return;
  const name = match[1].replace(/^ファイルの/, "");
  if (!/^(?:この|その|さっきの|今の)ファイル$|^[1-9]\d{0,3}番目のファイル$|^[\w./-]+\.[\w-]+$/u.test(name) || name.includes("..")) return;
  return { name, ...(match[2] ? { line: Number(match[2]) } : {}) };
}

function leaf(path: string) { return path.split("/").at(-1)!; }

// Prefer full paths. Do not treat a mention of src/a.ts as a second mention
// of lib/a.ts, or of a.ts inside data.ts.
function mentioned(text: string, paths: string[]) {
  const tokens = spokenPath(text).match(/[\w./-]+\.[\w-]+/g) ?? [];
  const matches = new Set<string>();
  for (const token of tokens) {
    const name = token.replace(/^\.\//, "");
    for (const path of paths) if (spokenPath(name.includes("/") ? path : leaf(path)) === name) matches.add(path);
  }
  return [...matches];
}

export function resolveFile(request: FileRequest, source: Source, current?: string, reference = ""): FileJump | string {
  const paths = source.files.map(file => file.path);
  const { name, line } = request;
  let candidates: string[];
  const index = /^(\d+)番目のファイル$/.exec(name);
  if (index) candidates = paths.slice(Number(index[1]) - 1, Number(index[1]));
  else if (name.endsWith("ファイル")) {
    candidates = name === "今のファイル" ? [] : mentioned(reference, paths);
    if (!candidates.length && current && paths.includes(current) && !/^(その|さっきの)/.test(name)) candidates = [current];
  } else candidates = mentioned(name, paths);
  if (candidates.length > 1) return "候補が複数あります。フォルダ名から指定してください";
  const [path] = candidates;
  if (!path || !allowedPath(path, true)) return "変更ファイルの名前を指定してください";
  return { path, headSha: source.headSha, ...(line ? { line } : {}) };
}
