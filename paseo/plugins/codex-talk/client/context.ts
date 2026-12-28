import type { PluginClientContext } from "@getpaseo/plugin/client";
import { sanitize, allowedPath, type Frame } from "../shared/context";
import { activePage, chatExcerpt, fileExcerpt, reviewExcerpt, visibleDiff } from "./web";

type Layout = ReturnType<PluginClientContext["workspaceLayout"]>;
type ReviewNote = { label: string; path?: string; text: string };
type DoorFrame = Frame & { hostId: string; workspaceId?: string; notes?: ReviewNote[] };
type Door = { getVoiceList?(hostId: string): string | undefined; getVoiceContext?(readText?: typeof reviewExcerpt): DoorFrame | null };

function door(id: string) {
  const registry = (globalThis as { __paseoPluginDoors?: Record<string, Door> }).__paseoPluginDoors;
  return registry?.[id]?.getVoiceContext?.(id === "pr-review" ? reviewExcerpt : undefined);
}

// Host, route, foreground screen and focused pane must agree. Never fall back
// to a previously focused chat, a terminal title, or the text of the page.
export function readFrame(client: Pick<PluginClientContext, "workspaceLayout">, host: string): Frame | null {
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
      const pr = door("pr-review");
      if (pr === undefined) return { kind: "pr", number };
      if (!pr) return null;
      if (pr.hostId !== host || pr.kind !== "pr" || pr.number !== number) return null;
      return reviewFrame(pr, number);
    }
    if (!workspace) return null;
    return tabFrame(client.workspaceLayout(decodeURIComponent(id)).get());
  } catch {
    return null;
  }
}

function reviewFrame(pr: DoorFrame, number: number): Frame | null {
  const frame = sanitize({ kind: "pr", number, path: pr.path, line: pr.line, text: pr.text });
  if (!frame || !pr.notes?.length) return frame;
  // Keep the comment before the diff so a long code block cannot crowd it out.
  // Check each unabridged excerpt before budgeting room for the other comments.
  const notes = new Set<string>();
  const ordered = pr.notes.slice().sort((a, b) => Number(b.path === pr.path) - Number(a.path === pr.path));
  for (const { path, label, text } of ordered) {
    if (path && !allowedPath(path)) continue;
    const entry = `【${label}${path ? " " + path : ""}】\n${text}`;
    if (!sanitize({ kind: "pr", text: entry })) return null;
    notes.add(entry);
  }
  if (!notes.size) return frame;
  const shown = [...notes].slice(0, 6);
  const limit = Math.floor((frame.text ? 1350 : 1760) / shown.length) - 2;
  const lines = shown.map(note => note.length > limit ? note.slice(0, limit) + "…" : note);
  if (notes.size > shown.length) lines.push("ほかのコメントは省略");
  if (frame.text) lines.push(pr.path ? `【表示中の差分 ${pr.path}】\n${frame.text}` : frame.text);
  return sanitize({ ...frame, text: lines.join("\n") });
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
