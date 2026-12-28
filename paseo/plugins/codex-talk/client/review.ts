import { activePage, type ReplyMode } from "./web";
import type { createController } from "./controller";

type Controller = Pick<ReturnType<typeof createController>, "snapshot" | "subscribe" | "start">;
type Page = NonNullable<ReturnType<typeof activePage>>;
type ReviewEntry = { start(mode: ReplyMode): void; busy(): boolean };
type Realm = { __paseoPluginDoors?: Record<string, unknown> };

export function reviewHost(page: Page | null): string | undefined {
  if (!page || page.dialog) return;
  const match = /^\/h\/([^/]+)\/plugin\/pr-review\/surface\/(prs|pr)$/.exec(page.pathname);
  if (!match) return;
  if (match[2] === "pr") {
    const number = Number(new URLSearchParams(page.search).get("param.number"));
    if (!Number.isSafeInteger(number) || number <= 0) return;
  }
  try { return decodeURIComponent(match[1]); } catch { return; }
}

// The chat composer may never have been mounted. Resolve the installation's
// own host once, then publish a small entry point for the matching PR screen.
export function registerReview(resolveHost: () => Promise<string>, controller: Controller,
  openLink: (url: string) => Promise<void>, failure: (message: string) => void,
  realm: Realm = globalThis as Realm,
  changed = () => window.dispatchEvent(new Event("codex-talk-change"))) {
  let removed = false;
  let key: string | undefined;
  const doors = realm.__paseoPluginDoors ??= {};
  const entry: ReviewEntry = {
    busy: () => !!controller.snapshot(),
    start(mode) {
      if (removed || !key || doors[key] !== entry || controller.snapshot()) return;
      const host = reviewHost(activePage());
      if (!host || key !== "codex-talk:" + host || (mode !== "voice" && mode !== "text")) return;
      void controller.start("pr-review", host, "PR レビュー・一時通話", failure, mode, "", openLink);
    },
  };
  const unsubscribe = controller.subscribe(changed);
  void resolveHost().then(host => {
    if (removed || !host) return;
    key = "codex-talk:" + host;
    doors[key] = entry;
    changed();
  }).catch(() => console.warn("PR 通話の接続先を確認できませんでした"));
  return {
    start: entry.start,
    remove() {
      removed = true;
      unsubscribe();
      if (key && doors[key] === entry) {
        delete doors[key];
        changed();
      }
    },
  };
}

export function showReviewError(message: string) {
  const notice = document.createElement("div");
  notice.setAttribute("data-codex-talk", "");
  notice.setAttribute("role", "alert");
  notice.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:30000;background:#47232a;color:white;padding:12px 18px;border-radius:12px;font:14px/1.4 system-ui;max-width:80vw";
  notice.textContent = message;
  document.body.append(notice);
  setTimeout(() => notice.remove(), 6500);
}
