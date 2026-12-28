import { allowedPath, safePatch } from "../shared/context";
import { points, ranges, type Locations } from "./review-guide";
import { partSize, type ReviewPart } from "../shared/review";

export type Source = {
  ref: { host: string; owner: string; repo: string; number: number };
  headSha: string;
  files: readonly { path: string; previousPath: string | null; generated: boolean; hasPatch: boolean }[];
  truncated: boolean;
  ask?: { label: string; send(text: string): Promise<void> };
  load(path: string): Promise<{ patch: string | null; stale: boolean }>;
};

export function sourceKey({ ref, headSha }: Source) {
  return JSON.stringify([ref.host, ref.owner, ref.repo, ref.number, headSha]);
}

// Bound a single PR's cost. Never cut an unchecked patch at the budget boundary.
// Keep the count honest when the file list, UI or model cannot hold the whole PR.
const budget = 96_000;
type Entry = ReviewPart["files"][number];
export async function collect(source: Source, review: number, current: () => boolean) {
  const locations: Locations = new Map();
  const groups: Entry[][] = [[]];
  let size = 0;
  let remaining = budget;
  let included = 0;
  let nextPoint = 1;
  let masked = 0;
  const add = (file: Entry) => {
    const cost = file.path.length + (file.patch?.length ?? 0) + 45;
    if (size + cost > partSize || groups.at(-1)!.length >= 100) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(file);
    size += cost;
    remaining -= cost;
  };
  const files = source.files.slice(0, 250).filter(f => allowedPath(f.path, true) &&
    (!f.previousPath || allowedPath(f.previousPath, true)));
  for (let start = 0; start < files.length && remaining > 0; start += 4) {
    if (!current()) return;
    const rows = await Promise.all(files.slice(start, start + 4).map(async f => {
      const path = f.path;
      if (f.generated) return { path, note: "生成物" } as const;
      if (!f.hasPatch) return { path, note: "差分なし" } as const;
      try {
        const { patch, stale } = await source.load(path);
        if (stale) return { path, stale };
        if (patch) return { path, patch };
      } catch { /* A single missing file must not suppress the rest. */ }
      return { path, note: "取得失敗" } as const;
    }));
    if (!current()) return;
    for (const row of rows) {
      if (row.stale) throw new Error("PR を再読み込みしてください");
      const { path, patch } = row;
      if (remaining < path.length + 45) continue;
      if (!patch) { add({ path, note: row.note }); continue; }
      const step = partSize - path.length - 46;
      if (patch.length + Math.ceil(patch.length / step) * (path.length + 45) > remaining) {
        add({ path, note: "上限" });
        continue;
      }
      const text = safePatch(patch);
      if (!text) continue;
      if (text !== patch) masked++;
      const spans = ranges(text, nextPoint);
      locations.set(path, spans);
      const stops = points(path, spans);
      nextPoint += stops.length;
      // Bound the spoken index separately. Every stop stays reachable locally.
      const cues = stops.filter((_, i) => i % Math.ceil(stops.length / 40) === 0)
        .map(({ point, line, end, old }) => [point, old ? -line : line, end] as [number, number, number]);
      included++;
      for (let at = 0; at < text.length;) {
        let end = Math.min(at + step, text.length);
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
        add({ path, patch: text.slice(at, end), cues: at || !cues.length ? undefined : cues, note: at ? "続き" : undefined });
        at = end;
      }
    }
  }
  const total = source.files.length;
  const parts: ReviewPart[] = groups.map((files, index) => ({
    files, review, number: source.ref.number, total, included, truncated: source.truncated,
    part: index + 1, parts: groups.length,
  }));
  const label = included + "/" + total + (source.truncated ? "+" : "") + " 件";
  return { parts, label, masked, locations };
}

// Only a confirmed, stable screen starts a read. A fresh foreground check follows
// every asynchronous batch and precedes each send, including queued sends.
export function reviewDiff(post: (part: ReviewPart, current: () => boolean) => Promise<void>,
  foreground: () => Source | undefined, render: () => void) {
  type Active = { key: string; id: number; source: Source; title: string; detail: string; locations?: Locations; started: boolean };
  // A focus change invalidates the current position, not the documents already
  // delivered. Retain only delivery metadata, never a patch or screen closure.
  const sent = new Map<string, Pick<Active, "id" | "title" | "detail" | "locations">>();
  let active: Active | undefined;
  let next = 0;
  async function publish(item: Active) {
    const current = () => {
      if (active !== item) return false;
      const here = foreground();
      return !!here && sourceKey(here) === item.key;
    };
    try {
      const result = await collect(item.source, item.id, current);
      if (!result || !current()) { if (active === item) active = undefined; return; }
      for (const part of result.parts) {
        if (!current()) { if (active === item) active = undefined; return; }
        await post(part, current);
      }
      if (item !== active) return;
      item.title = "PR 差分 " + result.label;
      const entries = result.parts.flatMap(p => p.files).filter(f => f.note !== "続き");
      item.detail = [item.title + " を共有。画面外の変更を含みます。",
        ...entries.map(f => f.path + (f.note ? "（" + f.note + "）" : "")),
        item.source.files.length > entries.length ? "安全チェックや上限で省略したファイルがあります。" : "",
        item.source.truncated ? "取得できたファイル一覧は一部です。" : "",
        result.masked ? "長い文字列を伏せた差分が " + result.masked + " 件あります。" : "",
      ].filter(Boolean).join("\n");
      item.locations = result.locations;
      sent.set(item.key, { id: item.id, title: item.title, detail: item.detail, locations: item.locations });
    } catch {
      item.title = "PR 差分の共有が未完了";
      item.detail = "「ここ」と指すと表示中の抜粋を送れます。PR を更新するか、共有を入れ直してください。";
    }
    if (active === item) render();
  }
  return {
    clear() { active = undefined; sent.clear(); },
    observe(source?: Source) {
      if (!source) { active = undefined; return; }
      const key = sourceKey(source);
      if (active?.key !== key) {
        const done = sent.get(key);
        active = done ? { ...done, key, source, started: true }
          : { key, id: ++next, source, title: "PR 差分を準備中", detail: "", started: false };
      }
      return active.id;
    },
    confirm(id?: number) {
      if (active && active.id === id && !active.started) {
        active.started = true;
        void publish(active);
      }
    },
    current() { return active; },
    status(id?: number) { return active?.id === id ? active : undefined; },
  };
}
