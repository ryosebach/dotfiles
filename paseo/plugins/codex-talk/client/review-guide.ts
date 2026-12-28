import { reviewName } from "../shared/review-name";
import { spokenPath, type FileJump } from "./review-move";

type Range = { first: number; count: number; old: boolean; changes: { line: number; end: number; point: number }[] };
export type Locations = Map<string, Range[]>;

// Keep only hunk coordinates of transmitted patches, never their contents.
export function ranges(patch: string, firstPoint = 1): Range[] {
  const result: Range[] = [];
  let before: Range | undefined;
  let after: Range | undefined;
  let left = 0, right = 0;
  let removed = 0, added = 0;
  function flush() {
    if (!before || !after) return;
    // One stop per contiguous edit. For a replacement show the result;
    // for pure deletions keep the original line numbers.
    const span = added ? after : before;
    const next = added ? right : left;
    for (let line = next - (added || removed); line < next && line < span.first + span.count; line += 8) {
      if (line > 0) span.changes.push({ line, end: Math.min(line + 7, next - 1, span.first + span.count - 1), point: firstPoint++ });
    }
    removed = added = 0;
  }
  for (const row of patch.split("\n")) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (h) {
      flush();
      left = Number(h[1]);
      right = Number(h[3]);
      before = { first: left, count: Number(h[2] ?? 1), old: true, changes: [] };
      after = { first: right, count: Number(h[4] ?? 1), old: false, changes: [] };
      // Prefer the replacement over the removed line in the same hunk.
      result.push(after, before);
    } else if (before && after) {
      if (row.startsWith("+")) { added++; right++; }
      else if (row.startsWith("-")) { removed++; left++; }
      else if (row.startsWith(" ")) { flush(); left++; right++; }
    }
  }
  flush();
  return result;
}

export function guideRequest(text: string) {
  const phrase = text.normalize("NFKC").replace(/[\s、,。!？?]/g, "");
  if (phrase.length > 300 || /しない|せず|しません|なくていい|なしで|止め|やめ|停止|中止|動かさ|移動なし|不要|いらない|しなく|読まず|ほしくない|欲しくない|できない|始まらない/.test(phrase)) return false;
  const intent = /案内し|解説|案内|説明|ハイライト|読み上げ|見せながら|移動しながら|スクロールしながら|コードを?読|自動移動/.test(phrase);
  const verb = /(?:して|お願い|解説を|説明を|教えて|(?:案内|自動移動)を?開始|見せて|読んで|話して|しゃべって|喋って|進めて|たのむ|頼む)(?:ください|くれる|くれない|ほしい|欲しい|みて|もらえる|もらっても?いい|ほしいんだけど|します|くれますか|もらえますか)?(?:かな|か|ね|よ|な|けど|です|んだけど)?$/;
  return (intent && (verb.test(phrase) || /(?:解説|説明|案内|ハイライト)(?:を)?(?:して|お願い)(?:もら|くれ|ほし|欲し|いただ)/.test(phrase))) || /(?:コード|差分|実装|変更|ここ).*教えて(?:ください|くれる|ほしい)?$/.test(phrase);
}

// Parse a spoken citation, never an action. In particular, text from the model
// has no route to the job, chat, URL, capture or review submission commands.
export function citation(text: string, files: Locations) {
  const phrase = spokenPath(text).replace(/[\x60「」]/g, "");
  const pattern = /([\w./-]+\.[\w-]+)(?:の|、|,|:|は)?(変更前|削除前|変更後)?(?:の)?([1-9]\d{0,7})(?:(?:行目)?(?:[〜~\-]|から)([1-9]\d{0,7}))?行目/g;
  let result;
  for (const match of phrase.matchAll(pattern)) {
    const [, name, type, start, finish] = match;
    const paths = [...files.keys()].filter(path => {
      const candidate = name.includes("/") ? path : path.split("/").at(-1)!;
      return spokenPath(candidate) === name;
    });
    if (paths.length !== 1) continue;
    const path = paths[0];
    const line = Number(start);
    const end = Number(finish ?? start);
    const old = type === "変更前" || type === "削除前";
    if (end < line || end - line > 30) continue;
    if (!files.get(path)?.some(r => r.old === old && line >= r.first && end < r.first + r.count)) continue;
    result = { path, line, end, old };
  }
  return result;
}

type Position = { path: string; line: number; end: number; old: boolean };
export function points(path: string, spans: Range[]) {
  return spans.flatMap(span => span.changes.map(change => ({ ...change, path, old: span.old })))
    .sort((a, b) => a.point - b.point);
}

// Topic names need a boundary: mentioning the client in the middle of
// a server explanation must not switch files. Keep ambiguous aliases out.
function topics(paths: Iterable<string>) {
  const names = new Map<string, Set<string>>();
  for (const path of paths) {
    const label = reviewName(path);
    if (!label) continue;
    const name = spokenPath(label);
    const matches = names.get(name) ?? new Set<string>();
    matches.add(path);
    names.set(name, matches);
  }
  if (!names.size) return;
  const alternatives = [...names.keys()].sort((a, b) => b.length - a.length)
    .map(s => s.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&")).join("|");
  const pattern = new RegExp(
    "(?:^|[。！？!?、,：:]|まずは?|次は|次に|続いて|最後に|それから|一方で?)(" + alternatives + ")" +
    "(?:側|ファイル)?(?=では|は|で|から|について|に移|を見|の|です|[、,：:])", "gu");
  return (tail: string) => {
    const match = [...tail.matchAll(pattern)].at(-1);
    if (!match) return;
    return { index: match.index!, end: match.index! + match[0].length, paths: names.get(match[1])! };
  };
}

export function guide(review: number, key: string, headSha: string, files: Locations) {
  const scope = new AbortController();
  const topic = topics(files.keys());
  const stops = [...files].flatMap(([path, spans]) => points(path, spans));
  let previous = "";
  let prefix = "";
  let index = -1;
  function move(target?: Position): FileJump | undefined {
    if (!target || scope.signal.aborted) return;
    const id = JSON.stringify([target.path, target.line, target.end, target.old]);
    if (previous === id) return;
    previous = id;
    const { path, line, end, old } = target;
    const same = stops.findIndex(stop => stop.path === path && stop.old === old && line >= stop.line && line <= stop.end);
    index = same >= 0 ? same : stops.findIndex(stop => stop.path === path);
    return { path, line, headSha, guide: { end, old, signal: scope.signal, point: stops[same]?.point } };
  }
  return {
    review, key,
    close: () => scope.abort(),
    start(path?: string, line?: number, old = false) {
      if (path && line && files.get(path)?.some(r => r.old === old && line >= r.first && line < r.first + r.count)) {
        return move({ path, line, end: line, old });
      }
      const code = stops.find(s => !/\.(md|mdx|txt|rst)$/i.test(s.path));
      return move(stops.find(s => s.path === path) ?? code ?? stops[0]);
    },
    next(step = 1) { return move(stops[index + step]); },
    atPoint(n: number) { return move(stops.find(s => s.point === n)); },
    read(text: string, final = false): FileJump | undefined {
      if (scope.signal.aborted) return;
      // Replies arrive as cumulative fragments. A file name by itself can
      // identify a change, even when no line number is spoken.
      const tail = spokenPath(text.slice(-450)).replace(/[\x60「」]/g, "");
      const match = [...tail.matchAll(/([\w./-]+\.[\w-]+)(?=の|は|を|に|で|から|[、,。:]|$)/g)].at(-1);
      const name = topic?.(tail);
      const row = [...tail.matchAll(/(変更前|削除前|変更後)?の?([1-9]\d{0,7})行目/g)].at(-1);
      if (name && name.index > (match?.index ?? -1)) {
        const rest = tail.slice(name.end);
        // Wait for the entire line reference before moving. A streamed
        // "…の12" may turn into "…の1200行目" on the next fragment.
        if (!final && /^の(?:(?:変|変更|変更前|削|削除|削除前|変更後)の?)?\d*行?$/.test(rest)) return;
        if (row && row.index! >= name.end) {
          const line = Number(row[2]);
          const old = !!row[1] && row[1] !== "変更後";
          const targets = stops.filter(s => name.paths.has(s.path) && s.old === old && line >= s.line && line <= s.end);
          if (targets.length !== 1) return;
          return move({ ...targets[0], line, end: line });
        }
        if (name.paths.size !== 1 || name.paths.has(stops[index]?.path)) return;
        return move(stops.find(s => name.paths.has(s.path)));
      }
      if (!match) {
        const stop = stops[index];
        if (!row || !stop) return;
        const line = Number(row[2]);
        const old = !!row[1] && row[1] !== "変更後";
        if (files.get(stop.path)?.some(r => r.old === old && line >= r.first && line < r.first + r.count))
          return move({ path: stop.path, line, end: line, old });
        return;
      }
      const section = tail.slice(match.index);
      const last = section.lastIndexOf("行目");
      if (last < 0 && !final && /^(?:の|、|,|:|は)?(?:変更前|削除前|変更後)?の?\d*行?$/.test(section.slice(match[1].length))) return;
      const through = last < 0 ? match[1] : section.slice(0, last + 2);
      if (through === prefix) return;
      prefix = through;
      if (last >= 0) return move(citation(through, files));
      const filename = match[1];
      const found = stops.filter(stop => spokenPath(filename.includes("/") ? stop.path : stop.path.split("/").at(-1)!) === filename);
      if (found.length && found.every(s => s.path === found[0].path) && stops[index]?.path !== found[0].path) return move(found[0]);
    },
  };
}
