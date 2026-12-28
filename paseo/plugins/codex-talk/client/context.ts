import type { PluginClientContext } from "@getpaseo/plugin/client";
import { sanitize, allowedPath, pathIssue, type Frame } from "../shared/context";
import type { Source } from "./review-diff";
import { activePage, chatExcerpt, fileExcerpt, reviewExcerpt, visibleDiff } from "./web";

type Layout = ReturnType<PluginClientContext["workspaceLayout"]>;
type ReviewNote = { label: string; path?: string; text: string };
type DoorFrame = Frame & { old?: boolean; hostId: string; workspaceId?: string; source?: Source; notes?: ReviewNote[] };
type Door = { getVoiceList?(hostId: string): string | undefined; getVoiceContext?(readText?: typeof reviewExcerpt, positionOnly?: boolean): DoorFrame | null };

function door(id: string, positionOnly = false) {
  const registry = (globalThis as { __paseoPluginDoors?: Record<string, Door> }).__paseoPluginDoors;
  return registry?.[id]?.getVoiceContext?.(id === "pr-review" && !positionOnly ? reviewExcerpt : undefined, positionOnly);
}

// Host, route, foreground screen and focused pane must agree. Never fall back
// to a previously focused chat, a terminal title, or the text of the page.
export function readFrame(client: Pick<PluginClientContext, "workspaceLayout">, host: string,
  waiting?: (message: string) => void, source?: (value: Source) => void, positionOnly = false): Frame | null {
  try {
    const page = activePage();
    if (!page) return null;
    const parts = page.pathname.split("/");
    const [, h, server, area, id, surface, screen] = parts;
    if (h !== "h" || decodeURIComponent(server) !== host || !id) return null;
    const workspace = area === "workspace" && parts.length === 5;
    const plugin = area === "plugin" && surface === "surface" && parts.length === 7;
    const jobs = plugin && id === "job-board" && screen === "overview";
    if (page.dialog) {
      if (!jobs && !workspace) return null;
      const job = door("job-board");
      if (job?.hostId !== host || job.kind !== "job" || !job.number || (workspace && job.workspaceId !== decodeURIComponent(id))) return null;
      return sanitize({ kind: "job", number: job.number, text: job.text });
    }
    if (jobs) {
      const registry = (globalThis as { __paseoPluginDoors?: Record<string, Door> }).__paseoPluginDoors;
      const text = registry?.["job-board"]?.getVoiceList?.(host);
      return text ? sanitize({ kind: "jobs", text }) : { kind: "jobs" };
    }
    if (plugin && id === "pr-review") {
      if (screen === "prs") return { kind: "prs" };
      const number = Number(new URLSearchParams(page.search).get("param.number"));
      if (screen !== "pr" || !Number.isSafeInteger(number) || number <= 0) return null;
      const pr = door("pr-review", positionOnly);
      if (pr === undefined) return { kind: "pr", number };
      if (!pr || pr.hostId !== host || pr.kind !== "pr" || pr.number !== number) {
        waiting?.("前面の PR を確認できません");
        return null;
      }
      if (pr.source) {
        const params = new URLSearchParams(page.search);
        const ref = pr.source.ref;
        if (ref.number !== number || ref.host !== (params.get("param.host") ?? "github.com") ||
            ref.owner !== params.get("param.owner") || ref.repo !== params.get("param.repo")) return null;
      }
      const frame = reviewFrame(pr, number, waiting);
      if (frame && pr.source) source?.(pr.source);
      return frame;
    }
    if (!workspace) return null;
    return tabFrame(client.workspaceLayout(decodeURIComponent(id)).get());
  } catch {
    return null;
  }
}

function reviewFrame(pr: DoorFrame, number: number, report?: (reason: string) => void): Frame | null {
  // The active path gates the whole sample. A rejected excerpt must not
  // replace that check with a comment from an unrelated file.
  const reasons = new Set<string>();
  const skip = (reason: string) => reasons.add(reason);
  const location = sanitize({ kind: "pr", number, path: pr.path, line: pr.line }, skip);
  if (!location) {
    report?.("PR 共有停止 · " + ([...reasons][0] ?? "位置を確認できません"));
    return null;
  }
  const visible = sanitize({ ...location, text: pr.text }, skip);
  const frame: Frame = visible ?? { kind: "pr", number };
  if (visible && pr.old) frame.old = true;
  if (visible && pr.pointed) frame.pointed = true;

  // A review body and each comment are independent units. Check the full
  // text of each unit before budgeting it, including off-budget comments.
  const notes = new Set<string>();
  let omitted = 0;
  const ordered = (pr.notes ?? []).slice().sort((a, b) => Number(b.path === pr.path) - Number(a.path === pr.path));
  for (const { path, label, text } of ordered) {
    const issue = path !== undefined && pathIssue(path, true);
    if (issue) {
      skip(issue);
      omitted++;
      continue;
    }
    const entry = `【${label}${path ? " " + path : ""}】\n${text}`;
    const note = sanitize({ kind: "pr", text: entry }, skip);
    if (!note?.text) { omitted++; continue; }
    notes.add(note.text);
  }
  const removed = [!visible && "表示中の抜粋", omitted && "コメント" + omitted + "件"].filter(Boolean);
  const reason = [...reasons].join("・");
  if (!visible && !notes.size) {
    report?.("PR 共有停止 · " + reason);
    return null;
  }
  if (removed.length) report?.(removed.join("と") + "を除外（" + reason + "）");
  if (!notes.size) return frame;
  const shown = [...notes].slice(0, 6);
  const limit = Math.floor((frame.text ? 1350 : 1760) / shown.length) - 2;
  const lines = shown.map(note => note.length > limit ? note.slice(0, limit) + "…" : note);
  if (notes.size > shown.length) lines.push("ほかのコメントは省略");
  if (frame.text) lines.push(pr.path ? `【表示中の差分 ${pr.path}】\n${frame.text}` : frame.text);
  // Recheck the composed, clipped text as well as the original units.
  const result = sanitize({ ...frame, text: lines.join("\n") }, skip);
  if (!result) report?.("PR 共有停止 · 結合後の抜粋を保護");
  return result;
}

export function tabFrame(layout: ReturnType<Layout["get"]>): Frame | null {
  const pane = layout.panes.find(p => p.kind === "main" && p.id === layout.focusedPaneId);
  if (!pane || !pane.activeTabId || pane.activeTabId !== layout.focusedTabId) return null;
  const tab = layout.tabs.find(t => t.id === pane.activeTabId && t.paneId === pane.id);
  if (!tab || tab.modified) return null;
  const alone = layout.panes.filter(p => p.kind === "main").length === 1;
  switch (tab.panelId) {
    case "paseo/agent": {
      const id = tab.params.agentId;
      if (typeof id !== "string" || !id) return null;
      const text = chatExcerpt(id);
      return sanitize({ kind: "chat", text: [tab.title, text].filter(Boolean).join("\n") });
    }
    case "paseo/file": {
      const path = tab.params.path;
      if (typeof path !== "string" || !allowedPath(path)) return null;
      return sanitize({ kind: "file", path, text: alone ? fileExcerpt() : undefined });
    }
    case "paseo/commit-diff":
    case "paseo/diff":
      return alone ? visibleDiff() : { kind: "diff" };
    default: return null;
  }
}

type Poster = (value: Frame | null) => Promise<void>;

// Read only while explicitly enabled. Keep at most one request in flight and
// require a fresh, stable reading before sending anything after a transition.
export function shareScreen(read: () => Frame | null, post: Poster, display: (frame: Frame | null) => void, failed: () => void) {
  let generation = 0;
  let busy = false;
  let enabled = false;
  let previous = "";
  let sent = "null";
  let timer: ReturnType<typeof setInterval> | undefined;
  async function send(value: Frame | null) {
    const turn = generation;
    busy = true;
    try {
      await post(value);
      sent = JSON.stringify(value);
      if (generation === turn && enabled) display(value);
    } catch {
      if (timer) failed();
    } finally {
      busy = false;
      if (generation !== turn && !enabled && sent !== "null" && timer) void send(null);
    }
  }
  function tick() {
    if (busy) return;
    if (!enabled) {
      if (sent !== "null") void send(null);
      return;
    }
    const value = read();
    const key = JSON.stringify(value);
    if (key !== previous) {
      previous = key;
      display(key === sent ? value : null);
      if (value) return;
    }
    if (key !== sent) void send(value);
  }
  return {
    set(on: boolean) {
      enabled = on;
      generation++;
      previous = "";
      display(null);
      clearInterval(timer);
      timer = setInterval(tick, 360);
      tick();
    },
    close() {
      enabled = false;
      generation++;
      clearInterval(timer);
      timer = undefined;
      previous = sent = "";
    },
  };
}
