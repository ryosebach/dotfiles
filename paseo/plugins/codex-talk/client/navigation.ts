import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { FileJump } from "./review-move";
import { activePage, chatLinks } from "./web";

type JobAction = "board" | "overview" | "current" | "first" | "next" | "previous" | "close" | number;
type JobDoor = {
  openScreen(input: { screenId: "overview"; params: Record<string, string> }): void;
  openBoard?(workspaceId: string): void;
  navigateVoice?(hostId: string, workspaceId: string | null, action: JobAction): string | null;
};
type Action = { file: FileJump } | { job: JobAction } | "chat" | "list" | "open" | "next" | "previous";
type Target = { host: string; owner: string; repo: string; number: number };
type ReviewDoor = {
  openScreen(input: { screenId: "prs"; params: Record<string, string> }): void;
  openPullRequest(target: Target): void;
  navigateVoice?(hostId: string, action: "open" | "next" | "previous" | FileJump, target?: Target): string | null;
};
type Origin = { host: string; workspaceId: string; agentId: string };

export function command(text: string): Action | undefined {
  if (text.length > 100) return;
  const phrase = text.normalize("NFKC").replace(/[、,\s]/gu, "").replace(/[。.!]+$/u, "");
  if (/^ジョブ(?:の)?(?:一覧|モード)(?:を?開いて|にして|に切り替えて)(?:ください)?$/u.test(phrase)) return { job: "overview" };
  if (/^ジョブボードを?開いて(?:ください|みて)?$/u.test(phrase)) return { job: "board" };
  if (/^(?:この|その|選択中の)ジョブを?開いて(?:ください|みて)?$/u.test(phrase)) return { job: "current" };
  if (/^(?:一番上|1番上|最初)のジョブを?開いて(?:ください|みて)?$/u.test(phrase)) return { job: "first" };
  if (/^(?:この)?ジョブ(?:の詳細)?を?閉じて(?:ください)?$/u.test(phrase)) return { job: "close" };
  const numbered = /^(?:ジョブ(?:の|番号)?#?([1-9]\d*)番?|([1-9]\d*)番のジョブ)を?開いて(?:ください|みて)?$/u.exec(phrase);
  if (numbered) {
    const id = Number(numbered[1] || numbered[2]);
    if (Number.isSafeInteger(id)) return { job: id };
  }
  if (/^(?:元|通話元|通話中)のチャット(?:へ|[にへ]戻って(?:ください)?)$/u.test(phrase)) return "chat";
  if (/^(?:PR|ピーアール|プルリク(?:エスト)?)(?:の)?一覧を?開いて(?:ください)?$/iu.test(phrase)) return "list";
  if (/^(?:この|その|選択中の)(?:PR|ピーアール|プルリク(?:エスト)?)を?開いて(?:ください)?$/iu.test(phrase)) return "open";
  const step = /^(次|前)の(ファイル|ジョブ)(?:へ|を?開いて(?:ください|みて)?|[にへ](?:移って|行って|進んで|戻って)(?:ください)?)$/u.exec(phrase);
  if (step) {
    const direction = step[1] === "次" ? "next" : "previous";
    return step[2] === "ジョブ" ? { job: direction } : direction;
  }
}

// Only pass a structured PR reference to the review plugin. It validates the host
// and names. Never follow the URL itself or guess between several visible PRs.
export function singlePullRequest(links: string[]): Target | undefined {
  const targets = new Map<string, Target>();
  for (const href of links) {
    let url: URL;
    try { url = new URL(href); } catch { continue; }
    const match = /^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)(?:\/.*)?$/u.exec(url.pathname);
    if (!match || url.protocol !== "https:" || url.username || url.password || url.port) continue;
    const [, owner, repo, n] = match;
    if (!Number.isSafeInteger(Number(n))) continue;
    targets.set([url.hostname, owner, repo, n].join("/"), { host: url.hostname, owner, repo, number: Number(n) });
  }
  return targets.size === 1 ? [...targets.values()][0] : undefined;
}

const unavailable = "今の画面では移動できません";
export async function navigate(
  action: Action, origin: Origin, client: Pick<PluginClientContext, "workspaceLayout">, openLink: (url: string) => Promise<void>, signal?: AbortSignal,
): Promise<string> {
  const page = activePage();
  if (!page || signal?.aborted) return unavailable;
  const parts = page.pathname.split("/");
  const [, h, server, area, id, surface, screen] = parts;
  if (h !== "h" || !id || decodeURIComponent(server) !== origin.host) return unavailable;
  if (action === "chat" && origin.agentId === "pr-review") return "一時通話には通話元のチャットがありません";
  const workspace = area === "workspace" && parts.length === 5;
  const plugin = area === "plugin" && surface === "surface" && parts.length === 7;
  if (!workspace && !plugin) return unavailable;
  const jobs = plugin && id === "job-board" && screen === "overview";
  if (page.dialog || (typeof action === "object" && "job" in action)) {
    const board = (globalThis as { __paseoPluginDoors?: { "job-board"?: JobDoor } }).__paseoPluginDoors?.["job-board"];
    const ws = workspace ? decodeURIComponent(id) : null;
    if (page.dialog) {
      if (!workspace && !jobs) return unavailable;
      const move = action === "chat" ? "close" : typeof action === "object" && "job" in action ? action.job : null;
      if (move !== "next" && move !== "previous" && move !== "close") return unavailable;
      const result = board?.navigateVoice?.(origin.host, ws, move);
      if (!result) return unavailable;
      if (action !== "chat") return result;
    } else if (typeof action === "object" && "job" in action) {
      if (!board) return "ジョブボードを有効にしてください";
      const target = action.job;
      if (target === "overview" || (target === "board" && !ws)) {
        if (!jobs) board.openScreen({ screenId: "overview", params: {} });
        return "ジョブ一覧へ";
      }
      if (!workspace && !jobs) return "ジョブ一覧を開いてください";
      if (target === "close" || target === "next" || target === "previous") return "先にジョブの詳細を開いてください";
      if (ws && board.openBoard && target !== "current") {
        board.openBoard(ws);
        if (target === "board") return "ジョブボードへ";
      }
      if (target === "board" || !board.navigateVoice) return "ジョブボードを更新してください";
      // The Explorer can mount a frame after openBoard. Stop at a route change,
      // a new dialog, a call ending or a plugin reload.
      for (let attempt = 0; attempt < 10; attempt++) {
        const here = activePage();
        if (signal?.aborted || !here || here.dialog || page.pathname !== here.pathname || page.search !== here.search) break;
        const result = board.navigateVoice(origin.host, ws, target);
        if (result) return result;
        if (!ws) break;
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      return unavailable;
    }
  }
  if (action === "chat") {
    const { workspaceId, host, agentId } = origin;
    client.workspaceLayout(workspaceId).open({ panelId: "paseo/agent", params: { agentId } });
    if (!workspace || decodeURIComponent(id) !== workspaceId) {
      await openLink(`paseo://h/${encodeURIComponent(host)}/workspace/${encodeURIComponent(workspaceId)}`);
    }
    return "通話元のチャットへ";
  }
  const door = (globalThis as { __paseoPluginDoors?: { "pr-review"?: ReviewDoor } }).__paseoPluginDoors?.["pr-review"];
  if (!door) return "PR レビューを有効にしてください";
  if (action === "list") {
    if (!plugin || id !== "pr-review" || screen !== "prs") door.openScreen({ screenId: "prs", params: {} });
    return "PR 一覧へ";
  }
  if (workspace && action === "open") {
    const layout = client.workspaceLayout(decodeURIComponent(id)).get();
    const pane = layout.panes.find(p => p.kind === "main" && p.id === layout.focusedPaneId);
    const tab = layout.tabs.find(t => t.paneId === pane?.id && t.id === pane?.activeTabId && t.id === layout.focusedTabId);
    const agent = tab?.panelId === "paseo/agent" && tab.params.agentId;
    const target = typeof agent === "string" && singlePullRequest(chatLinks(agent));
    if (!target) return "PR リンクを一つだけ表示するか、PR 一覧で選んでください";
    door.openPullRequest(target);
    return `PR ${target.number} へ`;
  }
  if (!plugin || id !== "pr-review" || screen !== (action === "open" ? "prs" : "pr")) return unavailable;
  if (!door.navigateVoice) return "PR レビューを更新してください";
  if (action === "open") return door.navigateVoice(origin.host, action) ?? "一覧の選択行を表示してください";
  const params = new URLSearchParams(page.search);
  const owner = params.get("param.owner");
  const repo = params.get("param.repo");
  const number = Number(params.get("param.number"));
  const host = params.get("param.host") ?? "github.com";
  if (!owner || !repo || !Number.isSafeInteger(number) || number <= 0) return unavailable;
  if (typeof action === "object" && "job" in action) return unavailable;
  return door.navigateVoice(origin.host, typeof action === "object" ? action.file : action, { host, owner, repo, number }) ?? unavailable;
}
