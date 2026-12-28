/// <reference lib="dom" />
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { allowedPath, sanitize } from "../shared/context";
import { readFrame } from "./context";
import { activePage } from "./web";

export type Picture = "image" | "window";
export type Preview = { kind: Picture; data: string; page: string };

export function pictureCommand(text: string): Picture | "send" | "cancel" | "repeat" | "astra" | undefined {
  if (text.length > 100) return;
  const words = text.normalize("NFKC").replace(/[、,\s]/gu, "").replace(/[。.!]+$/u, "");
  const again = /^(?:(?:さっき|先ほど|直前)の|前の|同じ)(?:画像|静止画|画面|写真)を?(?:(Astra|アストラ)で)?(?:もう(?:1|一)回|もう一度|再度)(?:見て|読んで|読み取って|送って)?(?:ください)?$/iu.exec(words);
  if (again) return again[1] ? "astra" : "repeat";
  if (/^(?:この|今の|いまの)(?:画像|イラスト|写真)を?見て(?:ください|みて)?$/u.test(words)) return "image";
  if (/^(?:この|今の|いまの|Paseoの|パセオの)?(?:画面全体|ウィンドウ全体|ウインドウ全体|画面)を?見て(?:ください|みて)?$/iu.test(words)) return "window";
  if (/^(?:この)?(?:画像|画面|プレビュー)を?送って(?:ください)?$/u.test(words)) return "send";
  if (/^(?:(?:画像の送信を?|プレビューを?)?(?:キャンセル|取り消して|閉じて|中止)|通常の共有に戻して)$/u.test(words)) return "cancel";
}

type Client = Pick<PluginClientContext, "workspaceLayout">;
const excluded = 'input,textarea,select,[contenteditable="true"],[role="textbox"],[data-codex-talk],iframe,video,webview,script,style,template,.xterm,[data-testid*="terminal-"]';
const blocked = "設定・ターミナル・未保存のファイルなどを閉じてください";

// Identify the visible tabs, including panes other than the focused one. A
// preview belongs to this exact view, not the next page at the same host.
export function picturePage(client: Client, host: string): string {
  const page = activePage();
  if (!page) throw new Error("Paseo の画面を前面にしてください");
  const [, h, server, area, id, surface, screen, extra] = page.pathname.split("/");
  if (h !== "h" || decodeURIComponent(server) !== host || !id || extra !== undefined) throw new Error(blocked);
  const dialog = page.dialog ? readFrame(client, host) : undefined;
  if (page.dialog && dialog?.kind !== "job") throw new Error(blocked);
  const tabs: string[] = [];
  if (area === "workspace" && surface === undefined) {
    const layout = client.workspaceLayout(decodeURIComponent(id)).get();
    for (const pane of layout.panes) {
      if (!pane.activeTabId) continue;
      const tab = layout.tabs.find(t => t.id === pane.activeTabId && t.paneId === pane.id);
      if (!tab || tab.modified || /terminal|settings/i.test(tab.panelId)) throw new Error(blocked);
      const path = tab.params.path;
      if (typeof path === "string" && !allowedPath(path)) throw new Error(blocked);
      tabs.push(tab.id);
    }
    if (!tabs.length) throw new Error(blocked);
  } else if (area !== "plugin" || surface !== "surface" ||
    !((id === "pr-review" && (screen === "pr" || screen === "prs")) || (id === "job-board" && screen === "overview"))) {
    throw new Error(blocked);
  }
  return JSON.stringify([page.pathname, page.search, dialog?.number, tabs]);
}

function visible(box: DOMRect) {
  return box.width > 0 && box.height > 0 && box.left < innerWidth && box.right > 0 && box.top < innerHeight && box.bottom > 0;
}

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1.5, 2048 / Math.max(width, height));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const pen = canvas.getContext("2d", { alpha: false });
  if (!pen) throw new Error("画像を準備できません");
  pen.scale(scale, scale);
  pen.fillStyle = "white";
  pen.fillRect(0, 0, width, height);
  return pen;
}

// Never fetch an image URL. Read only an already decoded, origin-clean image.
// Testing on a separate canvas keeps one cross-origin image from tainting the window.
function pixels(img: HTMLImageElement, width: number, height: number) {
  if (!img.complete || !img.naturalWidth || !img.naturalHeight) return;
  try {
    const canvas = document.createElement("canvas");
    const ratio = Math.min(1, 2048 / Math.max(width, height));
    canvas.width = Math.ceil(width * ratio);
    canvas.height = Math.ceil(height * ratio);
    const pen = canvas.getContext("2d");
    if (!pen) return;
    pen.drawImage(img, 0, 0, canvas.width, canvas.height);
    pen.getImageData(0, 0, 1, 1);
    return canvas;
  } catch { return; }
}

function singleImage() {
  const images = Array.from(document.images).filter(img => {
    if (img.closest(excluded) || !img.complete || !img.naturalWidth) return false;
    const box = img.getBoundingClientRect();
    return visible(box) && box.width >= 80 && box.height >= 60 && onTop(img, box);
  });
  if (images.length !== 1) throw new Error("画像を一枚だけ大きく表示するか「この画面を見て」と言ってください");
  const img = images[0];
  const bitmap = pixels(img, img.naturalWidth, img.naturalHeight);
  if (!bitmap) throw new Error("この画像はブラウザから読み取れません");
  const pen = surface(bitmap.width, bitmap.height);
  pen.drawImage(bitmap, 0, 0);
  return pen.canvas;
}

function onTop(element: Element, box: DOMRect) {
  const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2;
  const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
  return element.contains(document.elementFromPoint(x, y));
}

// Repaint visible text runs at their browser positions. No desktop capture,
// offscreen DOM serialization, stylesheet loading or permission to read other apps.
function paintWindow() {
  const pen = surface(innerWidth, innerHeight);
  pen.fillStyle = getComputedStyle(document.body).backgroundColor;
  pen.fillRect(0, 0, innerWidth, innerHeight);
  const range = document.createRange();
  let inspected = 0;
  const runs: string[] = [];
  const check = (text: string) => {
    if (!sanitize({ kind: "chat", text })) throw new Error("秘密情報の可能性があるため画像を作成しませんでした");
  };
  const drawText = (node: Text, element: Element, css: CSSStyleDeclaration) => {
    const text = node.data;
    if (!text.trim()) return;
    range.selectNodeContents(node);
    if (!visible(range.getBoundingClientRect())) return;
    check(text);
    runs.push(text);
    pen.font = `${css.fontStyle} ${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
    pen.textBaseline = "middle";
    pen.fillStyle = css.color;
    // A single text node may wrap across several lines or scroll past the viewport.
    function line(start: number, end: number) {
      if (++inspected > 30000) throw new Error("画面の要素が多すぎます。表示範囲を絞ってください");
      range.setStart(node, start);
      range.setEnd(node, end);
      const rect = range.getBoundingClientRect();
      if (!visible(rect)) return;
      if (end - start > 1 && range.getClientRects().length > 1) {
        let mid = (start + end) >> 1;
        if (/[\uDC00-\uDFFF]/.test(text[mid])) mid++;
        if (mid < end) { line(start, mid); line(mid, end); return; }
      }
      if (!onTop(element, rect)) return;
      const y = rect.top + rect.height / 2;
      if (!element.contains(document.elementFromPoint(rect.left + 0.5, y)) ||
          !element.contains(document.elementFromPoint(rect.right - 0.5, y))) return;
      pen.fillText(text.slice(start, end).replace(/\s+/gu, css.whiteSpace.startsWith("pre") ? "$&" : " "), rect.left, y, rect.width);
    }
    line(0, text.length);
  };
  function draw(element: Element) {
    if (element.matches(excluded)) return;
    const box = element.getBoundingClientRect();
    const css = getComputedStyle(element);
    if (css.display === "none" || css.visibility !== "visible" || Number(css.opacity) === 0) return;
    if (!visible(box) && css.display !== "contents" && css.overflow !== "visible") return;
    if (++inspected > 30000) throw new Error("画面の要素が多すぎます。表示範囲を絞ってください");
    pen.save();
    if (css.overflow !== "visible" && css.display !== "contents") {
      pen.beginPath();
      pen.rect(box.x, box.y, box.width, box.height);
      pen.clip();
    }
    if (visible(box) && onTop(element, box)) {
      pen.fillStyle = css.backgroundColor;
      pen.fillRect(box.x, box.y, box.width, box.height);
      if (element instanceof HTMLImageElement) {
        const bitmap = pixels(element, box.width * 1.5, box.height * 1.5);
        if (bitmap) pen.drawImage(bitmap, box.x, box.y, box.width, box.height);
      }
    }
    for (const child of Array.from(element.childNodes)) {
      if (child instanceof Text) drawText(child, element, css);
      else if (child instanceof Element) draw(child);
    }
    pen.restore();
  }
  draw(document.body);
  check(runs.join("\n"));
  return pen.canvas;
}

export function capturePicture(client: Client, host: string, kind: Picture): Preview {
  const page = picturePage(client, host);
  const canvas = kind === "image" ? singleImage() : paintWindow();
  for (const quality of [0.9, 0.76, 0.6]) {
    const data = canvas.toDataURL("image/jpeg", quality).split(",")[1];
    if (data && data.length <= 900_000) return { kind, page, data };
  }
  throw new Error("画像が大きすぎます。ウィンドウを小さくしてください");
}

// Only the matching native window is eligible. Restore the title and form
// controls even when the permission prompt is dismissed or the call ends.
export async function nativePreview(token: string, signal: AbortSignal, capture: () => Promise<string | undefined>) {
  const title = "Paseo-" + token;
  const old = document.title;
  const mask = document.createElement("style");
  mask.textContent = `input, textarea, select, [contenteditable], [role="textbox"], .xterm, iframe, webview,
    [data-codex-talk] .info, [data-codex-talk] .reply, [data-codex-talk] .summary { visibility: hidden !important }`;
  const restore = () => {
    if (document.title === title) document.title = old;
    mask.remove();
  };
  document.head.append(mask);
  document.title = title;
  signal.addEventListener("abort", restore, { once: true });
  try {
    await new Promise(resolve => setTimeout(resolve, 120));
    if (signal.aborted || document.title !== title || !document.hasFocus()) return;
    const data = await capture();
    if (!signal.aborted && document.title === title) return data;
  } finally {
    signal.removeEventListener("abort", restore);
    restore();
  }
}
