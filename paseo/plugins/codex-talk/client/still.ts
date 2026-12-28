import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { ReadingInfo } from "../shared/models";
import { call } from "../shared/call";
import type { Frame } from "../shared/context";
import { capturePicture, pictureCommand, picturePage, nativePreview, type Preview } from "./picture";
import { sessionId } from "./web";

export type StillState = { preview?: Preview; progress?: string; pinned?: boolean; reading?: ReadingInfo };

// A local preview, a Mac capture and a read request are mutually exclusive.
// Neither navigation nor a late RPC result can confirm a previous preview.
export function stills(client: Pick<PluginClientContext, "rpc" | "workspaceLayout">, host: string,
  identity: { agentId: string; session: string }, signal: AbortSignal, enabled: () => boolean,
  render: () => void, message: (value: string) => void,
  ui = { capturePicture, picturePage, nativePreview, sessionId }) {
  let preview: Preview | undefined;
  let last: Preview | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let page: string | undefined;
  let pending: AbortController | undefined;
  let reading: ReadingInfo | undefined;
  let memo: Frame | undefined;
  let progress = "";

  function samePage() {
    try { return page !== undefined && ui.picturePage(client, host) === page; }
    catch { return false; }
  }
  function reset() {
    clearTimeout(timer);
    preview = memo = page = reading = undefined;
    progress = "";
    if (pending) {
      pending.abort();
      pending = undefined;
      if (!signal.aborted) void client.rpc(call, { ...identity, action: "cancelPicture" }).catch(() => {});
    }
    render();
  }
  function forget() {
    last = undefined;
    reset();
  }
  signal.addEventListener("abort", forget, { once: true });
  function show(value: Preview) {
    page = value.page;
    preview = value;
    timer = setTimeout(() => { reset(); message("プレビューの期限が切れました"); }, 30000);
    render();
  }
  async function confirm(mac: boolean, override?: "astra") {
    if (!preview || pending || signal.aborted || !enabled()) return;
    if (!samePage()) { reset(); message("画面が変わったため取り消しました"); return; }
    const item = preview;
    if (mac && item.kind !== "window") return;
    clearTimeout(timer);
    preview = undefined;
    const job = pending = new AbortController();
    progress = mac ? "Mac で撮影中…" : "OpenAI で画像を読み取り中…";
    render();
    try {
      if (mac) {
        const token = ui.sessionId();
        const data = await ui.nativePreview(token, job.signal, async () =>
          (await client.rpc(call, { ...identity, action: "capture", token })).image);
        if (job.signal.aborted) return;
        if (!data || !samePage()) throw new Error();
        show({ ...item, data });
      } else {
        last = item;
        const { description, reading: info } = await client.rpc(call, { ...identity, action: "picture", data: item.data, override });
        if (job.signal.aborted) return;
        if (!description || !samePage()) throw new Error();
        reading = info;
        memo = { kind: "picture", text: description };
      }
    } catch {
      if (!job.signal.aborted) {
        page = undefined;
        message(mac ? "撮影できません。Mac の画面収録の許可と Paseo の前面表示を確認してください"
          : "画像を読み取れませんでした。設定の「画像の読み取り」と接続を確認してください");
      }
    } finally {
      if (pending === job) {
        pending = undefined;
        progress = "";
        render();
      }
    }
  }
  function repeat(override?: "astra") {
    if (signal.aborted || pending || !enabled()) return;
    if (preview) { message("先にプレビューを閉じてください"); return; }
    if (!last) { message("再送できる画像がありません"); return; }
    let here;
    try { here = ui.picturePage(client, host); }
    catch { message("共有できる画面でお試しください"); return; }
    reset();
    page = here;
    preview = { ...last, page: here };
    return confirm(false, override);
  }
  return {
    reset, forget,
    astra: () => repeat("astra"),
    state: (): StillState => ({ preview, progress, reading, pinned: !!memo }),
    send: () => confirm(false),
    retake: () => confirm(true),
    read() {
      if (page && !samePage()) reset();
      return memo;
    },
    utterance(text: string) {
      const cmd = pictureCommand(text);
      if (!cmd) return false;
      if (cmd === "repeat" || cmd === "astra") {
        if (!enabled()) message("画像の再送には共有をオンにしてください");
        else void repeat(cmd === "astra" ? "astra" : undefined);
      } else if (cmd === "cancel") {
        if (!page) return false;
        reset();
      } else if (cmd === "send") {
        if (preview) void confirm(false);
        else message("先に「この画面を見て」と言ってください");
      } else if (!enabled()) {
        message("画像を見るには共有をオンにしてください");
      } else if (!pending) {
        reset();
        try { show(ui.capturePicture(client, host, cmd)); }
        catch (e) { message(e instanceof Error ? e.message : "画像を準備できません"); }
      }
      return true;
    },
  };
}
