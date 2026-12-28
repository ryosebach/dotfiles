import { playback, type ContextConstructor, type PlaybackInfo, type Receiver } from "./playback";
import type { Feedback } from "./feedback";
import type { StillState } from "./still";
import { Platform } from "react-native";
import { allowedPath, sanitize, type Frame } from "../shared/context";

// Browser audio and the persistent call controls.
type BrowserEvents = {
  addEventListener(name: string, fn: () => void, options: { signal: AbortSignal }): void;
};
type AudioTrack = BrowserEvents & {
  enabled: boolean;
  muted: boolean;
  readyState: string;
  stop(): void;
};
type AudioInput = { getTracks(): AudioTrack[]; getAudioTracks(): AudioTrack[] };
type AudioOutput = BrowserEvents & { muted: boolean; srcObject: unknown; play(): Promise<void>; pause(): void };
type DataChannel = BrowserEvents & {
  readyState: string;
  addEventListener(name: "message", fn: (event: { data: unknown }) => void, options: { signal: AbortSignal }): void;
};
type AudioPeer = BrowserEvents & {
  connectionState: string;
  iceGatheringState: string;
  localDescription: { sdp: string } | null;
  ontrack: ((event: { track: AudioTrack; receiver?: Receiver }) => void) | null;
  createDataChannel(label: string): DataChannel;
  addTrack(track: AudioTrack, stream: AudioInput): void;
  createOffer(): Promise<unknown>;
  setLocalDescription(offer: unknown): Promise<void>;
  setRemoteDescription(answer: { type: "answer"; sdp: string }): Promise<void>;
  close(): void;
};
type BarNode = BrowserEvents & {
  textContent: string;
  hidden: boolean;
  title: string;
  setAttribute(key: string, value: string): void;
  removeAttribute(key: string): void;
  append(...nodes: BarNode[]): void;
  remove(): void;
  replaceChildren(...nodes: BarNode[]): void;
};
type AudioBrowser = BrowserEvents & {
  navigator: {
    platform: string;
    maxTouchPoints: number;
    mediaDevices: {
      getUserMedia(constraints: { audio: { echoCancellation: boolean; noiseSuppression: boolean } }): Promise<AudioInput>;
    };
  };
  document: { body: BarNode; createElement(tag: string): BarNode };
  RTCPeerConnection: new () => AudioPeer;
  MediaStream: new (tracks: AudioTrack[]) => unknown;
  Audio: new () => AudioOutput;
  AudioContext?: ContextConstructor;
};

function audioBrowser(): AudioBrowser | null {
  if (Platform.OS !== "web") return null;
  const host = globalThis as unknown as AudioBrowser;
  const device = host.navigator;
  if (!/^Mac/.test(device?.platform) || device.maxTouchPoints > 1) return null;
  if (!device.mediaDevices?.getUserMedia || !host.RTCPeerConnection || !host.Audio || !host.MediaStream) return null;
  return host.document?.body ? host : null;
}

export function supported(): boolean {
  return audioBrowser() !== null;
}

export type ReplyMode = "voice" | "text";
type AudioOptions = {
  signal: AbortSignal;
  replyMode: ReplyMode;
  reviewCall?: boolean;
  onUtterance(text: string): void;
  onReply(text: string, final?: boolean, currentTurn?: boolean): void;
  exchange(offer: string): Promise<string>;
  onReady(): void;
  onDisconnect(message: string): void;
  onMic(enabled: boolean): void;
};

/** Wait briefly for local ICE candidates. Cancellation must also release this wait. */
async function gather(peer: AudioPeer, signal: AbortSignal) {
  if (peer.iceGatheringState === "complete" || signal.aborted) return;
  await new Promise<void>((done) => {
    const timer = setTimeout(finish, 1500);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      done();
    }
    signal.addEventListener("abort", finish);
    peer.addEventListener("icegatheringstatechange", () => {
      if (peer.iceGatheringState === "complete") finish();
    }, { signal });
  });
}

/** The owner is the call, independent of the lifetime of a chat or other tab. */
export async function connectAudio(opts: AudioOptions) {
  const host = audioBrowser();
  if (!host) throw new Error("この環境ではマイクと音声通話を使えません。");
  const cancelled = () => Object.assign(new Error("音声の接続を取り消しました。"), { name: "AbortError" });
  if (opts.signal.aborted) throw cancelled();
  const speaker = new host.Audio();
  // Start silent *before* attaching the remote stream, including when an
  // answer arrives early. Keep consuming the stream so no old speech is queued.
  speaker.muted = opts.replyMode === "text";
  let silent = speaker.muted;
  let output: ReturnType<typeof playback> | undefined;
  const peer = new host.RTCPeerConnection();
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let input: AudioInput | undefined;
  let ready = false;
  let playing = false;

  return new Promise<{
    mute(muted: boolean): void; reply(mode: ReplyMode): void;
    diagnostics(): Promise<PlaybackInfo | undefined>; togglePlayback(): Promise<void>;
  }>((resolve, reject) => {
    const timer = setTimeout(() => close("接続に時間がかかっています。もう一度お試しください。"), 45_000);
    const cancel = () => close();
    function close(reason?: string) {
      if (signal.aborted) return;
      lifetime.abort();
      clearTimeout(timer);
      opts.signal.removeEventListener("abort", cancel);
      input?.getTracks().forEach((track) => track.stop());
      peer.ontrack = null;
      peer.close();
      if (output) output.close();
      else { speaker.pause(); speaker.srcObject = null; }
      if (!ready) reject(reason ? new Error(reason) : cancelled());
      else if (reason) opts.onDisconnect(reason);
    }
    opts.signal.addEventListener("abort", cancel);
    host.addEventListener("pagehide", () => close("画面を閉じたため通話を終了しました。"), { signal });
    const disconnected = () => close("音声の接続が切れました。");
    const playbackFailed = () => close("音声を再生できません。音声の出力先とブラウザの許可を確認してください。");
    speaker.addEventListener("error", playbackFailed, { signal });

    const start = async () => {
      const stream = await host.navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      }).catch(() => null);
      if (!stream) return close("マイクを使えません。入力機器とマイクの許可を確認してください。");
      // A permission dialog can outlive both the stop button and the timeout.
      if (signal.aborted) return stream.getTracks().forEach((track) => track.stop());
      input = stream;
      const mic = stream.getAudioTracks()[0];
      if (!mic || mic.readyState === "ended") return close("マイクが見つかりません。");
      mic.enabled = false;
      const channel = peer.createDataChannel("oai-events");
      let turnId: string | undefined;
      let partial = "";
      let currentTurn = false;
      const heard = new Set<string>();
      channel.addEventListener("message", ({ data }) => {
        if (signal.aborted || typeof data !== "string" || data.length > 128_000) return;
        let event;
        try { event = JSON.parse(data); } catch { return; }
        if (event?.type === "turn.done" && event.turn?.role === "user") {
          const { id, transcript } = event.turn;
          if (typeof id !== "string" || !id || heard.has(id)) return;
          heard.add(id);
          if (typeof transcript !== "string" || !transcript.trim()) return;
          currentTurn = false;
          if (ready && mic.enabled && !mic.muted) opts.onUtterance(transcript);
          return;
        }
        // The user and assistant streams can overlap. Never append a fragment
        // without the id of a known assistant turn, including during barge-in.
        if (event?.type === "turn.delta") {
          if (!turnId || event.turn_id !== turnId || typeof event.delta !== "string") return;
          if (partial.length + event.delta.length > 32_000) return;
          partial += event.delta;
          if (partial.trim()) opts.onReply(partial.trim(), false, currentTurn);
          return;
        }
        if (event?.turn?.role !== "assistant") return;
        const text = event.turn.transcript || event.turn.text;
        if (event.type === "turn.created") {
          currentTurn = true;
          turnId = typeof event.turn.id === "string" ? event.turn.id : undefined;
          partial = typeof text === "string" ? text : "";
        } else if (event.type === "turn.done") {
          if (turnId && event.turn.id !== turnId) return;
          turnId = undefined;
          partial = "";
        } else return;
        if (typeof text === "string" && text.trim()) opts.onReply(text.trim(), event.type === "turn.done", currentTurn);
        if (event.type === "turn.done") currentTurn = false;
      }, { signal });
      const report = () => opts.onMic(mic.enabled && !mic.muted);
      const mute = (muted: boolean) => {
        if (signal.aborted) return;
        mic.enabled = !muted;
        report();
      };
      const check = () => {
        if (signal.aborted || ready || !playing || peer.connectionState !== "connected" || channel.readyState !== "open") return;
        try {
          mute(false);
          opts.onReady();
        } catch {
          return close("通話の準備を完了できませんでした。");
        }
        if (signal.aborted) return;
        clearTimeout(timer);
        ready = true;
        resolve({
          mute,
          reply(mode) {
            silent = mode === "text";
            if (!signal.aborted) output?.mute(silent);
          },
          async diagnostics() { if (!signal.aborted) return output?.info(); },
          async togglePlayback() { if (!signal.aborted) await output?.toggle(); },
        });
      };
      mic.addEventListener("ended", () => close("マイクとの接続が切れました。"), { signal });
      mic.addEventListener("mute", report, { signal });
      mic.addEventListener("unmute", report, { signal });
      channel.addEventListener("open", check, { signal });
      channel.addEventListener("close", disconnected, { signal });
      channel.addEventListener("error", disconnected, { signal });
      peer.addEventListener("connectionstatechange", () => {
        if (["failed", "closed", "disconnected"].includes(peer.connectionState)) disconnected();
        else check();
      }, { signal });
      peer.ontrack = ({ track, receiver }) => {
        if (signal.aborted) return;
        playing = false;
        output?.close();
        const next = output = playback(host.AudioContext, speaker, new host.MediaStream([track]),
          receiver, silent, !!opts.reviewCall, playbackFailed);
        track.addEventListener("ended", () => { if (output === next) disconnected(); }, { signal });
        next.start().then(() => {
          if (output !== next || signal.aborted) return;
          playing = true;
          check();
        }, () => { if (output === next) playbackFailed(); });
      };
      peer.addTrack(mic, stream);
      const offer = await peer.createOffer();
      if (signal.aborted) return;
      await peer.setLocalDescription(offer);
      await gather(peer, signal);
      if (signal.aborted) return;
      const sdp = peer.localDescription?.sdp;
      if (!sdp) return close("音声の接続情報を作れませんでした。");
      let answer: string;
      try {
        answer = await opts.exchange(sdp);
      } catch (error) {
        return close((error instanceof Error && error.message) || "Codex の音声を開始できませんでした。");
      }
      if (!signal.aborted) await peer.setRemoteDescription({ type: "answer", sdp: answer });
    };
    void start().catch(() => close("音声の接続に失敗しました。もう一度お試しください。"));
  });
}

type CallState = {
  title: string; phase: string; mic: boolean; sharing: boolean; context: string; detail: string;
  mode: ReplyMode; reply: string; notice: string; canShareHere?: boolean; canGuide?: boolean; guide?: string; canFeedback?: boolean; feedback?: Feedback; still: StillState;
};
type BarActions = {
  diagnostics(): Promise<PlaybackInfo | undefined>;
  togglePlayback(): Promise<void>;
  shareHere(): void; openFeedback(): void; closeFeedback(result?: string): void; previousGuide(): void; startGuide(): void; nextGuide(): void; stopGuide(): void; astra(): void; sendPicture(): void; retake(): void; cancelPicture(): void; stop(): void; toggleMic(): void; toggleShare(): void; toggleReply(): void };

// Paseo's composer and header controls disappear on other screens. Keep the stop button
// on the page itself, outside any panel or modal that may be hidden during navigation.
const callStyles = `
[data-codex-talk] {
  --fg: #203332; --muted: #536263; --base: #ffffff; --line: #cdd7d6; --soft: #edf1f0;
  --active: #046656; --tint: #dbf5eb; --stop: #ab272f; --red: #ffebeb;
  position: fixed; z-index: 30000; top: 10px; left: 50%; transform: translateX(-50%);
  max-height: calc(100vh - 20px); overflow-y: auto;
  width: min(630px, calc(100vw - 20px)); box-sizing: border-box; border: 1px solid var(--line);
  border-radius: 16px; background: var(--base); color: var(--fg); box-shadow: 0 4px 22px #06271e20;
  padding: 7px; font: 500 13px/1.5 -apple-system, BlinkMacSystemFont, sans-serif; -webkit-app-region: no-drag;
}
@media (prefers-color-scheme: dark) {
  [data-codex-talk] {
    --fg: #f2f5f4; --muted: #c1cecb; --base: #1b2124; --line: #465457; --soft: #313d41;
    --active: #98eecf; --tint: #1b493e; --stop: #ffb9b9; --red: #532933;
  }
}
[data-codex-talk][data-edge=bottom] { top: auto; bottom: 10px }
[data-codex-talk] .row { display: flex; gap: 6px; align-items: center }
[data-codex-talk] button {
  appearance: none; cursor: pointer; color: inherit; font: inherit; white-space: nowrap;
  background: var(--soft); border: none; border-radius: 10px; padding: 8px 10px; flex: none;
}
[data-codex-talk] button:hover { box-shadow: inset 0 0 0 1px var(--line) }
[data-codex-talk] button:focus-visible { outline: 2px solid var(--active); outline-offset: 1px }
[data-codex-talk] button[aria-pressed=true] { color: var(--active); background: var(--tint); font-weight: 600 }
[data-codex-talk] button.mic {
  width: 38px; height: 38px; padding: 0; display: grid; place-items: center; position: relative;
  border-radius: 50%; background: var(--tint); color: var(--active);
}
[data-codex-talk] .mic::before {
  content: ""; width: 22px; height: 22px; background: currentColor;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' stroke='black' stroke-width='2' stroke-linecap='round' fill='none'%3E%3Crect x='9' y='2' width='6' height='13' rx='3'/%3E%3Cpath d='M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6'/%3E%3C/svg%3E") center/contain no-repeat;
}
[data-codex-talk] button.mic[aria-pressed=true] { color: var(--stop); background: var(--red) }
[data-codex-talk] .mic[aria-pressed=true]::after {
  content: ""; position: absolute; width: 26px; height: 2px; background: currentColor;
  transform: rotate(45deg); border-radius: 2px; box-shadow: 0 0 0 1.5px var(--red);
}
[data-codex-talk] .stop { color: var(--stop); background: var(--red); font-weight: 650 }
[data-codex-talk] .summary { flex: 1; min-width: 0; padding: 2px 8px; background: none; text-align: left }
[data-codex-talk] .summary span { display: block; overflow: hidden; text-overflow: ellipsis }
[data-codex-talk] .summary span:first-child { font-weight: 650 }
[data-codex-talk] .summary span:last-child { color: var(--muted); font-size: 12px }
[data-codex-talk] .summary span:last-child::before { content: "▾ " }
[data-codex-talk] .summary[aria-expanded=true] span:last-child::before { content: "▴ " }
[data-codex-talk] .info { border-top: 1px solid var(--line); margin-top: 7px; padding: 8px; overflow-wrap: anywhere }
[data-codex-talk] .info div { white-space: pre-wrap; user-select: text; height: min(145px, 30vh); overflow: auto }
[data-codex-talk] .info button { margin-top: 8px; padding: 4px 8px }
[data-codex-talk] .quality { display: block; margin-top: 8px; color: var(--muted); font-size: 12px }
[data-codex-talk] .quality[hidden] { display: none }
[data-codex-talk] .output { margin-left: 6px; color: var(--active) }
[data-codex-talk] .reply {
  margin: 6px 4px 3px; padding: 9px 12px; color: var(--fg); background: var(--soft);
  border-radius: 10px; font-size: 15px; line-height: 1.6; max-height: 22vh;
  white-space: pre-wrap; overflow-wrap: anywhere; overflow: auto; user-select: text;
}
[data-codex-talk] .guide:not([hidden]) { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 8px; margin-top:6px; background:var(--tint); color:var(--active); border-radius:10px }
[data-codex-talk] .guide span { flex:1; min-width:110px; overflow-wrap:anywhere }
[data-codex-talk] .guide { flex-wrap:wrap }
[data-codex-talk] .guide[data-active=true] { background:#6634cc; color:white }
[data-codex-talk] .guide[data-active=true] button { color:var(--fg) }
[data-codex-talk] .feedback:not([hidden]) { display:grid; gap:8px; padding:10px 6px; border-top:1px solid var(--line); margin-top:6px }
[data-codex-talk] .feedback :is(input,textarea,select) { width:100%; min-width:0; box-sizing:border-box; padding:7px; font:inherit; background:var(--base); color:inherit; border:1px solid var(--line); border-radius:7px }
[data-codex-talk] .feedback button:disabled { opacity:.5 }
[data-codex-talk] .feedback .primary { color:white; background:#6634cc }
[data-codex-talk] .feedback .row { flex-wrap:wrap }
[data-codex-talk] [hidden] { display:none !important }
[data-codex-talk] .feedback .row input { flex:1 }
[data-codex-talk] .feedback .hint { overflow-wrap:anywhere; color:var(--muted) }
[data-codex-talk] .guide button { flex:none; padding:4px 8px; background:var(--base) }
[data-codex-talk] .still img { width: 100%; max-height: 40vh; object-fit: contain; border-radius: 6px }
[data-codex-talk][data-zoom=true] { width: calc(100vw - 20px) }
[data-codex-talk][data-zoom=true] .still img { max-height: 65vh }
[data-codex-talk] .still .row { flex-wrap: wrap; margin-top: 6px }
[data-codex-talk] .still .send { color: var(--active); background: var(--tint); font-weight: 650 }
@media (max-width: 530px) {
  [data-codex-talk] .row { flex-wrap: wrap }
  [data-codex-talk] .summary { flex-basis: 100% }
  [data-codex-talk] .row button:not(.summary):not(.mic) { flex: 1; padding: 6px }
}
`;

export function mountBar(actions: BarActions): { update(state: CallState): void; remove(): void } {
  const host = audioBrowser();
  if (!host) return { update() {}, remove() {} };
  const lifetime = new AbortController();
  const node = (tag: string, style?: string) => {
    const element = host.document.createElement(tag);
    if (style) element.setAttribute("class", style);
    return element;
  };
  const button = (press: () => void, style?: string) => {
    const element = node("button", style);
    element.setAttribute("type", "button");
    element.addEventListener("click", () => press(), { signal: lifetime.signal });
    return element;
  };
  const root = node("div");
  root.setAttribute("data-codex-talk", "");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Codex 音声通話");
  const sheet = node("style");
  sheet.textContent = callStyles;
  const row = node("div", "row");
  const title = node("span");
  const context = node("span");
  const panel = node("div", "info");
  const full = node("div");
  panel.hidden = true;
  const quality = node("span", "quality");
  quality.hidden = true;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  let epoch = 0;
  let changing = false;
  const output = button(() => {
    if (changing || panel.hidden || output.hidden) return;
    changing = true;
    output.textContent = "切り替え中…";
    void actions.togglePlayback().catch(() => {}).finally(() => {
      changing = false;
      if (!lifetime.signal.aborted) void measure();
    });
  }, "output");
  output.hidden = true;
  async function measure() {
    const current = ++epoch;
    clearTimeout(refresh);
    if (panel.hidden || changing || !actions.diagnostics) return;
    const reading = await actions.diagnostics().catch(() => undefined);
    if (lifetime.signal.aborted || current !== epoch || changing || panel.hidden) return;
    quality.hidden = !reading;
    if (reading) quality.textContent = "再生 " + reading.label + "　" + reading.stats;
    output.hidden = !reading?.alternate;
    if (reading?.alternate) output.textContent = "「" + reading.alternate + "」に切り替え";
    refresh = setTimeout(measure, 2000);
  }
  const summary = button(() => {
    panel.hidden = !panel.hidden;
    void measure();
    summary.setAttribute("aria-expanded", String(!panel.hidden));
  }, "summary");
  summary.setAttribute("aria-expanded", "false");
  summary.append(title, context);
  const mic = button(actions.toggleMic, "mic");
  const share = button(actions.toggleShare);
  const mode = button(actions.toggleReply);
  const reply = node("div", "reply");
  reply.setAttribute("aria-label", "Codex の最新の返答");
  reply.hidden = true;
  const stop = button(actions.stop, "stop");
  stop.textContent = "終了";
  let bottom = false;
  const move = button(() => {
    bottom = !bottom;
    root.setAttribute("data-edge", bottom ? "bottom" : "top");
    move.textContent = bottom ? "画面上に移す" : "画面下に移す";
  });
  move.textContent = "画面下に移す";
  panel.append(full, quality, move, output);
  row.append(summary, mode, mic, share, stop);
  const notice = node("div", "info");
  notice.setAttribute("role", "status");
  notice.hidden = true;
  const still = node("div", "info still");
  const image = node("img");
  image.setAttribute("alt", "OpenAI に送る前のプレビュー");
  const hint = node("span");
  hint.setAttribute("role", "status");
  const controls = node("section", "row");
  const send = button(actions.sendPicture, "send");
  send.textContent = "この1枚を送る";
  const retake = button(actions.retake);
  retake.textContent = "Mac で撮り直す";
  const cancel = button(actions.cancelPicture);
  let large = false;
  const zoom = button(() => {
    large = !large;
    root.setAttribute("data-zoom", String(large));
    zoom.textContent = large ? "縮小" : "拡大";
  });
  zoom.textContent = "拡大";
  const astra = button(actions.astra);
  astra.textContent = "同じ画像を Astra に再送";
  controls.append(send, retake, zoom, astra, cancel);
  still.append(image, hint, controls);
  still.hidden = true;
  let shown: string | undefined;
  const edit = button(actions.openFeedback);
  edit.textContent = "改善点を残す";
  const editor = node("div", "feedback");
  editor.hidden = true;
  let current: Feedback | undefined;
  function showFeedback(data?: Feedback) {
    if (data === current) return;
    current = data;
    editor.hidden = !data;
    editor.replaceChildren();
    if (!data) return;
    const field = (tag: string, label: string) => {
      const el = node(tag) as BarNode & { value: string; disabled: boolean };
      el.setAttribute("aria-label", label);
      return el;
    };
    const caption = node("strong");
    caption.textContent = "改善点を残す · 送信前に確認";
    const body = field("textarea", "改善点の本文");
    body.setAttribute("rows", "4");
    body.setAttribute("maxlength", "4000");
    body.value = data.text;
    const choices = node("div", "row");
    const mine = button(() => { body.value = data.text; });
    const theirs = button(() => { body.value = data.lastReply.slice(0, 4000); });
    mine.textContent = "自分の直前の発言";
    theirs.textContent = "直前の返答";
    choices.append(mine, theirs);
    const destination = field("select", "残す場所");
    const chats = field("select", "チャットの宛先");
    const option = (value: string, title: string) => {
      const el = node("option");
      el.setAttribute("value", value);
      el.textContent = title;
      return el;
    };
    destination.append(option("chat", "指定したチャット"));
    if (data.ask) destination.append(option("review", data.ask));
    if (data.line) destination.append(option("line", "行コメントの下書き（GitHub）"));
    const search = node("div", "row");
    const query = field("input", "チャット名を検索");
    query.setAttribute("placeholder", "チャット名で検索");
    query.setAttribute("maxlength", "100");
    let serial = 0;
    async function load() {
      const turn = ++serial;
      chats.replaceChildren(option("", "読み込み中…"));
      try {
        const rows = await data!.chats(query.value);
        if (turn !== serial || data !== current) return;
        chats.replaceChildren(option("", rows.length ? "チャットを選択" : "候補なし"), ...rows.map(r => option(r.id, r.title)));
      } catch { if (turn === serial) chats.replaceChildren(option("", "読み込めません。再検索してください")); }
    }
    const find = button(() => void load());
    find.textContent = "検索";
    search.append(query, find);
    const description = node("div", "hint");
    const footer = node("div", "row");
    const error = node("div", "hint");
    const cancel = button(() => actions.closeFeedback());
    cancel.textContent = "閉じる";
    let busy = false;
    const submit = button(async () => {
      if (current !== data || busy) return;
      const dest = destination.value;
      if (!body.value.trim() || (dest === "chat" && !chats.value)) { error.textContent = "宛先と本文を確認してください"; return; }
      if (dest !== "chat" && dest !== "review" && dest !== "line") return;
      busy = true;
      footer.setAttribute("inert", "");
      editor.setAttribute("inert", "");
      error.textContent = "処理中…";
      try {
        const result = await data.submit(dest, body.value, chats.value);
        if (current === data) actions.closeFeedback(result);
      } catch (e) {
        error.textContent = e instanceof Error ? e.message.split(" requestType=")[0] : "送信できませんでした";
      } finally {
        footer.removeAttribute("inert");
        editor.removeAttribute("inert");
        busy = false;
      }
    }, "primary");
    const update = () => {
      const chat = destination.value === "chat";
      const line = destination.value === "line";
      search.hidden = chats.hidden = !chat;
      description.textContent = chat ? "選んだチャットに本文だけを送ります。通話を終了すると未送信の内容は消えます。" +
        (data.review && !data.line ? " 行コメントは対象行にマウスを置いてから開いてください。" : "")
        : data.review + (line ? " · " + data.line + "。コメント欄で確認してからレビューを送信します。" : " に本文だけを送ります。");
      submit.textContent = chat ? "チャットに送信" : line ? "行コメント欄へ転記" : "エージェントに送信";
      error.textContent = "";
    };
    destination.addEventListener("change", update, { signal: lifetime.signal });
    footer.append(submit, cancel);
    editor.append(caption, choices, body, destination, search, chats, description, error, footer);
    update();
    void load();
  }
  const guide = node("div", "guide");
  const place = node("span");
  const startGuide = button(actions.startGuide);
  startGuide.textContent = "自動移動を開始";
  const prevGuide = button(actions.previousGuide);
  prevGuide.textContent = "前の箇所";
  const nextGuide = button(actions.nextGuide);
  nextGuide.textContent = "次の箇所";
  const cancelGuide = button(actions.stopGuide);
  cancelGuide.textContent = "自動移動を止める";
  guide.hidden = true;
  const here = button(actions.shareHere);
  here.textContent = "表示範囲を送る";
  guide.append(place, startGuide, prevGuide, nextGuide, cancelGuide, edit, here);
  root.append(sheet, row, reply, panel, notice, editor, guide, still);
  host.document.body.append(root);

  return {
    update(state) {
      // Treat every title, path and excerpt as plain text, including inside the expanded view.
      title.textContent = state.phase + " · " + state.title;
      context.textContent = state.context;
      notice.textContent = state.notice;
      notice.hidden = !state.notice;
      showFeedback(state.feedback);
      here.hidden = !state.canShareHere;
      guide.hidden = !!state.feedback || (!state.canShareHere && !state.guide && !state.canGuide && !state.canFeedback);
      guide.setAttribute("data-active", String(!!state.guide));
      edit.hidden = !state.canFeedback;
      startGuide.hidden = !!state.guide || !state.canGuide;
      prevGuide.hidden = nextGuide.hidden = cancelGuide.hidden = !state.guide;
      place.textContent = state.guide ? "解説中 · " + state.guide : state.canGuide ? "解説に合わせて差分を表示" : "PR レビュー";
      const { preview, progress, pinned, reading } = state.still ?? {};
      still.hidden = !preview && !progress && !pinned;
      if (shown !== preview?.data) {
        shown = preview?.data;
        large = false;
        root.setAttribute("data-zoom", "false");
        zoom.textContent = "拡大";
        if (shown) image.setAttribute("src", "data:image/jpeg;base64," + shown);
        else image.removeAttribute("src");
      }
      image.hidden = zoom.hidden = send.hidden = !preview;
      retake.hidden = preview?.kind !== "window";
      astra.hidden = !pinned || !state.mic || !!reading?.model?.endsWith("-astra");
      cancel.textContent = pinned ? "通常の共有に戻す" : progress ? "中止" : "キャンセル";
      hint.textContent = progress || (preview
        ? "送信前に内容を確認してください。「画像を送って」で OpenAI がこの1枚を読み取ります。"
        : pinned ? state.context === "静止画の読み取り結果" ? "静止画の説明を共有中です。「何が写ってる？」と聞けます。" : "静止画の説明を通話に共有中…" : "");
      if (reading) hint.textContent += `　${reading.model ?? "モデル不明"} · ${(reading.elapsedMs / 1000).toFixed(1)} 秒`;
      summary.title = state.title + "（共有内容の詳細）";
      const text = state.title + "\n" + state.detail;
      if (full.textContent !== text) full.textContent = text;
      mic.title = state.mic ? "マイクをミュート" : "ミュートを解除";
      mic.setAttribute("aria-label", mic.title);
      mic.setAttribute("aria-pressed", String(!state.mic));
      share.textContent = state.sharing ? "共有オン" : "共有オフ";
      share.setAttribute("aria-pressed", String(state.sharing));
      const silent = state.mode === "text";
      mode.textContent = silent ? "返答 文字" : "返答 音声";
      mode.title = silent ? "Codex の声を出す" : "Codex の声を消して文字で読む";
      mode.setAttribute("aria-pressed", String(silent));
      reply.hidden = !silent;
      const message = silent ? state.reply || "Codex の返事がここに表示されます" : "";
      if (reply.textContent !== message) reply.textContent = message;
    },
    remove() {
      lifetime.abort();
      clearTimeout(refresh);
      root.remove();
    },
  };
}

type Rect = { left: number; width: number; top: number; bottom: number; height: number };
type ElementRef = {
  closest(selector: string): ElementRef | null;
  contains(node: unknown): boolean;
  querySelectorAll(selector: string): ArrayLike<ElementRef>;
  getBoundingClientRect(): Rect;
  getAttribute(name: string): string | null;
  parentElement: ElementRef | null;
};
type PageHost = {
  event?: { repeat?: boolean };
  crypto: { randomUUID(): string };
  location: { pathname: string; search: string };
  innerWidth: number;
  innerHeight: number;
  getSelection(): { anchorNode: unknown; focusNode: unknown; isCollapsed: boolean; toString(): string } | null;
  document: {
    hidden: boolean;
    hasFocus(): boolean;
    querySelectorAll(selector: string): ArrayLike<ElementRef>;
    elementFromPoint(x: number, y: number): ElementRef | null;
    createTreeWalker(root: ElementRef, what: number): { nextNode(): (ElementRef & { nodeValue: string }) | null };
    createRange(): { selectNodeContents(node: ElementRef): void; getClientRects(): ArrayLike<Rect> };
  };
};
const pageHost = () => Platform.OS === "web" ? globalThis as unknown as PageHost : undefined;

export function keyHeld() {
  return pageHost()?.event?.repeat === true;
}

export function sessionId() {
  const page = pageHost();
  if (!page) throw new Error("デスクトップ版でお試しください。");
  return page.crypto.randomUUID();
}

function visibleRect(rect: Rect, page: PageHost) {
  return rect.width > 0 && rect.height > 0 && rect.left < page.innerWidth &&
    rect.left + rect.width > 0 && rect.bottom > 0 && rect.top < page.innerHeight;
}

function shown(page: PageHost, selector: string) {
  return Array.from(page.document.querySelectorAll(selector)).filter(node => visibleRect(node.getBoundingClientRect(), page));
}

export function activePage() {
  const w = pageHost();
  if (!w || w.document.hidden || !w.document.hasFocus()) return null;
  const dialogs = shown(w, '[role="dialog"],[role="alertdialog"]');
  if (dialogs.length > 1 || shown(w, '[role="menu"],[data-testid="command-center-panel"]').length) return null;
  return { pathname: w.location.pathname, search: w.location.search, dialog: dialogs.length === 1 };
}

// Each chat supplies a zero-height footer. Use it to bind the message scroller
// to the right agent even when several chats are mounted at the same time.
const anchors = new Map<string, Set<unknown>>();
export function trackChat(id: string, node: unknown) {
  if (!pageHost() || !node) return () => {};
  const slots = anchors.get(id) ?? new Set();
  anchors.set(id, slots);
  slots.add(node);
  return () => {
    slots.delete(node);
    if (!slots.size) anchors.delete(id);
  };
}

function excerpt(page: PageHost, items: ElementRef[]): string | undefined {
  const selection = page.getSelection();
  const selected = selection && !selection.isCollapsed;
  const range = page.document.createRange();
  let output = "";
  let lastY = -1;
  let scanned = 0;
  for (const item of items) {
    if (!visibleRect(item.getBoundingClientRect(), page)) continue;
    if (selected && !(item.contains(selection.anchorNode) && item.contains(selection.focusNode))) continue;
    const walker = page.document.createTreeWalker(item, 4); // SHOW_TEXT
    for (let node = walker.nextNode(); node && scanned++ < 1500; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || parent.closest('input,textarea,button,[role="button"],[role="textbox"],[aria-hidden="true"],[data-codex-talk],[data-diff-review]')) continue;
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects());
      if (!rects.length || !rects.every(r => {
        if (!visibleRect(r, page) || r.left < 0 || r.top < 0 || r.bottom > page.innerHeight ||
            r.left + r.width > page.innerWidth) return false;
        const inset = Math.min(1, r.width / 2);
        return [inset, r.width / 2, r.width - inset].every(x => {
          const hit = page.document.elementFromPoint(r.left + x, r.top + r.height / 2);
          return !!hit && parent.contains(hit);
        });
      })) continue;
      const y = Math.round(rects[0].top);
      if (output && Math.abs(y - lastY) > 4) output += "\n";
      output += node.nodeValue;
      lastY = y;
      if (output.length > 3500) break;
    }
    if (output.length > 3500 || scanned >= 1500) break;
  }
  if (selected) {
    const text = selection.toString().trim();
    return text && output.includes(text) ? text : undefined;
  }
  return output || undefined;
}

export function reviewExcerpt(body: unknown) {
  const page = pageHost();
  if (page) return excerpt(page, [body as ElementRef]);
}

function chatRoot(page: PageHost, agentId: string) {
  const roots = new Set<ElementRef>();
  for (const ref of anchors.get(agentId) ?? []) {
    const scroller = (ref as ElementRef).closest('[data-testid="agent-chat-scroll"]');
    if (scroller && visibleRect(scroller.getBoundingClientRect(), page)) roots.add(scroller);
  }
  if (roots.size !== 1) return;
  return [...roots][0];
}

export function chatLinks(agentId: string): string[] {
  const page = pageHost();
  const root = page && chatRoot(page, agentId);
  if (!root || !page) return [];
  const links = root.querySelectorAll('[data-testid="assistant-message"] a[href],[data-testid="user-message"] a[href]');
  return Array.from(links).filter(link => {
    const box = link.getBoundingClientRect();
    return visibleRect(box, page) && link.contains(page.document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }).map(link => link.getAttribute("href") ?? "");
}

export function chatExcerpt(agentId: string) {
  const page = pageHost();
  const root = page && chatRoot(page, agentId);
  if (!root || !page) return;
  return excerpt(page, Array.from(root.querySelectorAll('[data-testid="assistant-message"],[data-testid="user-message"]')));
}

export function fileExcerpt() {
  const page = pageHost();
  if (!page) return;
  const roots = shown(page, '[data-testid="workspace-file-pane"]');
  if (roots.length !== 1) return;
  return excerpt(page, Array.from(roots[0].querySelectorAll(".cm-content .cm-line")));
}

export function visibleDiff(): Frame | null {
  const page = pageHost();
  if (!page) return null;
  const headers = shown(page, "[data-diff-header-path]");
  if (headers.length !== 1) return { kind: "diff" };
  const path = headers[0].getAttribute("data-diff-header-path");
  if (!path || !allowedPath(path)) return null;
  const bodies = headers[0].parentElement?.querySelectorAll('[data-testid^="diff-file-"][data-testid$="-body"]');
  const text = bodies?.length === 1 ? excerpt(page, [bodies[0]]) : undefined;
  return sanitize({ kind: "diff", path, text });
}
