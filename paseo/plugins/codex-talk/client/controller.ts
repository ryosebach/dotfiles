import type { PluginClientContext } from "@getpaseo/plugin/client";
import { call } from "../shared/call";
import { describe, type Frame } from "../shared/context";
import { readFrame, shareScreen } from "./context";
import { connectAudio, mountBar, sessionId, type ReplyMode } from "./web";

type Client = Pick<PluginClientContext, "rpc" | "workspaceLayout">;
type Failure = (message: string) => void;

// Own the connection here, outside React. Replacing a chat view (or the whole
// workspace) must not move the call to a different agent or drop the microphone.
export function createController(client: Client, ui = { connectAudio, mountBar, sessionId, readFrame }) {
  let current: { agentId: string; end: () => void; shortcut(mode: ReplyMode): void } | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(fn => fn());

  async function start(agentId: string, host: string, title: string, error: Failure, initial: ReplyMode = "voice") {
    if (current) return;
    const identity = { agentId, session: ui.sessionId() };
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let requested = false;
    let connected = false;
    let checking = false;
    let mic = false;
    let mode = initial;
    let reply = "";
    let sharing = false;
    let frame: Frame | null = null;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let audio: Awaited<ReturnType<typeof connectAudio>> | undefined;
    const screen = shareScreen(
      () => ui.readFrame(client, host),
      async value => { await client.rpc(call, { ...identity, action: "update", value }); },
      value => { frame = value; render(); },
      () => end("画面共有の更新に失敗したため、通話を終了しました。"),
    );
    const bar = ui.mountBar({
      stop: () => end(),
      toggleMic: () => audio?.mute(mic),
      toggleReply() { changeMode(mode === "voice" ? "text" : "voice"); },
      toggleShare() {
        if (!connected || signal.aborted) return;
        sharing = !sharing;
        screen.set(sharing);
      },
    });
    function changeMode(next: ReplyMode) {
      if (signal.aborted) return;
      mode = next;
      audio?.reply(next);
      render();
    }
    function render() {
      if (signal.aborted) return;
      bar.update({
        title, phase: connected ? "通話中" : "接続中", mic, sharing, mode, reply,
        context: !sharing ? "画面共有なし · OpenAI" : frame ? describe(frame) : "共有できる箇所を待っています",
        detail: !sharing ? "共有をオンにすると、Paseo で読んでいる箇所を OpenAI に送ります。マイクをオフにしても共有は続きます。"
          : frame ? ["OpenAI に共有中", describe(frame), frame.text].filter(Boolean).join("\n")
          : "現在の画面からは送っていません。対応する画面に移ると自動で共有します。",
      });
    }
    const hangup = () => client.rpc(call, { ...identity, action: "stop" }).catch(() => {});
    function end(reason?: string) {
      if (signal.aborted) return;
      clearInterval(heartbeat);
      screen.close();
      lifetime.abort();
      bar.remove();
      current = undefined;
      notify();
      if (requested) void hangup();
      if (reason) error(reason);
    }
    async function check() {
      if (checking || signal.aborted) return;
      checking = true;
      try {
        await client.rpc(call, { ...identity, action: "check" });
      } catch {
        end("通話の接続を確認できません。もう一度開始してください。");
      } finally {
        checking = false;
      }
    }
    current = { agentId, end, shortcut(next) { if (next === mode) end(); else changeMode(next); } };
    notify();
    render();
    try {
      audio = await ui.connectAudio({
        signal, replyMode: initial,
        onReply(text) { reply = text; render(); },
        async exchange(offer) {
          requested = true;
          const { answer } = await client.rpc(call, { ...identity, action: "start", offer });
          if (signal.aborted) void hangup();
          if (!answer) throw new Error("Codex から通話の応答がありません。");
          return answer;
        },
        onReady() {
          connected = true;
          heartbeat = setInterval(check, 4000);
          render();
        },
        onMic(enabled) { mic = enabled; render(); },
        onDisconnect: end,
      });
      if (!signal.aborted && mode !== initial) audio.reply(mode);
    } catch (e) {
      const message = e instanceof Error ? e.message : "通話を開始できませんでした。";
      end(message.replace(/^Request failed: /, "").split(" requestType=")[0]);
    }
  }
  return {
    start,
    shortcut(mode: ReplyMode) { current?.shortcut(mode); },
    stop() { current?.end(); },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    snapshot: () => current?.agentId,
  };
}
