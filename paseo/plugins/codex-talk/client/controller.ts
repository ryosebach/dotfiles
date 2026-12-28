import type { PluginClientContext } from "@getpaseo/plugin/client";
import { call } from "../shared/call";
import { describe, type Frame } from "../shared/context";
import { readFrame, shareScreen } from "./context";
import { feedbackTarget, type Feedback } from "./feedback";
import { guide, guideRequest } from "./review-guide";
import { fileRequest, resolveFile, type FileJump } from "./review-move";
import { reviewDiff, sourceKey, type Source } from "./review-diff";
import { stills } from "./still";
import { capturePicture, picturePage, nativePreview } from "./picture";
import { command, navigate } from "./navigation";
import { connectAudio, mountBar, sessionId, type ReplyMode } from "./web";

type Client = Pick<PluginClientContext, "rpc" | "workspaceLayout">;
type Failure = (message: string) => void;

// Only completed microphone transcripts can request a snapshot. Never match
// assistant text, navigation updates or a partial request that may be negated.
function pointsHere(phrase: string) {
  if (/共有しな|共有せず|送らな|送らず|渡さな|渡さず|見ないで|読まないで|やめて|不要|いらない/.test(phrase)) return false;
  const here = /ここ(?!まで|から先|で(?:終|止|中断|一旦)|ろ)|これ(?:って何|は何|を見て|を読んで|を説明|を解説)/;
  const item = /この(?:行(?!動)|箇所|部分|辺|あたり|へん|位置|差分|コード|実装|指摘|コメント|(?:AI|事前)?レビュー|ファイル)/i;
  const pointer = /今(?:の)?(?:表示|見て|指し|開い|選択)|カーソル(?:が|の|で|を)(?:位置|ある|合っ|当|指|置|示)|選択(?:中|した|して)(?:の|いる|る|箇所|行|部分|ところ)/;
  if (here.test(phrase) || pointer.test(phrase)) return true;
  // An overview request can mention the diff without pointing at any row.
  if (/この差分/.test(phrase) && /全体|順番に|ファイルごと|一通り/.test(phrase) &&
      !/この(?:行|指摘|コメント|箇所|部分)/.test(phrase)) return false;
  return item.test(phrase);
}

// Own the connection here, outside React. Replacing a chat view (or the whole
// workspace) must not move the call to a different agent or drop the microphone.
export function createController(client: Client, ui = { connectAudio, mountBar, sessionId, readFrame, capturePicture, picturePage, nativePreview }) {
  let current: { agentId: string; end: () => void; shortcut(mode: ReplyMode): void } | undefined;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(fn => fn());

  async function start(agentId: string, host: string, title: string, error: Failure, initial: ReplyMode,
    workspaceId: string, openLink: (url: string) => Promise<void>) {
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
    let reference = "";
    let referenceScope: number | undefined;
    let following: ReturnType<typeof guide> | undefined;
    let guideTimer: ReturnType<typeof setTimeout> | undefined;
    let guideLabel = "";
    let lastWords = "";
    let pointed: { row: Frame; time: number } | undefined;
    let feedback: Feedback | undefined;
    let pendingGuide: string | undefined;
    let manual = false;
    let paused = false;
    function pauseGuide() {
      paused = true;
      stopGuide();
    }
    function stopGuide() {
      if (!following && !pendingGuide) return;
      pendingGuide = undefined;
      clearTimeout(guideTimer);
      following?.close();
      following = undefined;
      guideLabel = "";
      manual = false;
      render();
    }
    function expireGuide(ms: number) {
      clearTimeout(guideTimer);
      guideTimer = setTimeout(stopGuide, ms);
    }
    function showLocation(file?: FileJump) {
      const active = following;
      if (!active || !file) return;
      const source = foreground();
      if (!source || sourceKey(source) !== active.key) return stopGuide();
      void navigate({ file }, { host, agentId, workspaceId }, client, openLink, signal).then(label => {
        if (active !== following) return;
        guideLabel = label;
        render();
      }).catch(() => {
        if (active !== following) return;
        stopGuide();
        message("差分を開けませんでした。ファイルの絞り込みを確認してください");
      });
    }
    function resumeGuide(): void {
      const shared = diff.current();
      if (!pendingGuide || !shared || shared.key !== pendingGuide) return;
      if (!shared.locations && !shared.detail) return;
      if (!shared.locations?.size) {
        stopGuide();
        return message("移動できる共有済みの差分がありません");
      }
      const position = local?.review === shared.id ? local : null;
      pendingGuide = undefined;
      following = guide(shared.id, shared.key, shared.source.headSha, shared.locations);
      const first = following.start(position?.path, position?.pointed ? position.line : undefined, position?.old);
      if (!first) {
        stopGuide();
        return message("共有した差分に変更行がありません");
      }
      clearTimeout(guideTimer);
      if (!manual) expireGuide(40_000);
      showLocation(first);
      render();
    }
    function startGuide(button: boolean) {
      if (!connected || !mic || signal.aborted || following || pendingGuide) return;
      const source = foreground();
      if (!source) return;
      pendingGuide = sourceKey(source);
      manual = button;
      paused = false;
      expireGuide(40_000);
      render();
      resumeGuide();
    }
    function nextGuide(step = 1) {
      if (!following) return;
      const file = following.next(step);
      if (!file) return message(step > 0 ? "最後の変更箇所です" : "最初の変更箇所です");
      if (!manual) expireGuide(40_000);
      showLocation(file);
    }
    function followReply(text: string, final: boolean) {
      if (feedback || paused || !mic || !sharing || signal.aborted) return;
      if (!following && !pendingGuide && agentId === "pr-review") {
        // Sometimes the user transcript is missing. Only a spoken tour
        // introduction can start implicit tracking in a temporary call.
        if (!/(?:まず|次に|続いて|最後に)[^。]{1,48}(?:では|は|行目)/.test(text.slice(-120))) return;
        const shared = diff.current();
        if (!shared?.locations) return;
        const active = guide(shared.id, shared.key, shared.source.headSha, shared.locations);
        const target = active.read(text, final);
        if (!target) return;
        following = active;
        showLocation(target);
        expireGuide(final ? 30_000 : 60_000);
        return;
      }
      if (!following) return;
      if (!manual) expireGuide(final ? 30_000 : 60_000);
      showLocation(following.read(text, final));
    }
    function openFeedback() {
      if (agentId !== "pr-review" || !connected || signal.aborted || feedback) return;
      const source = foreground();
      const shared = diff.status(frame?.review);
      const pinned = pointed && Date.now() - pointed.time < 12_000 && pointed.row.review === shared?.id &&
        pointed.row.path === local?.path ? pointed.row : null;
      const target = feedbackTarget(source, source && shared?.key === sourceKey(source) ? pinned ?? local ?? null : null, foreground,
        file => navigate({ file }, { host, agentId, workspaceId }, client, openLink, signal));
      pauseGuide();
      feedback = {
        ...target, text: lastWords, lastReply: reply,
        async chats(query) {
          const result = await client.rpc(call, { ...identity, action: "chats", query });
          return result.chats ?? [];
        },
        async submit(destination, value, id) {
          const body = value.trim();
          if (signal.aborted || !feedback || !body || body.length > 4000) throw new Error("本文を確認してください");
          if (destination === "chat" && id) {
            await client.rpc(call, { ...identity, action: "feedback", target: id, body });
            return "選んだチャットに送りました";
          }
          if (destination !== "chat" && target.deliver) return target.deliver(destination, body);
          throw new Error("送信先を選んでください");
        },
      };
      render();
    }
    let moving = false;
    let notice = "";
    let showing: ReturnType<typeof setTimeout> | undefined;
    async function onUtterance(text: string) {
      if (!connected || signal.aborted || !mic || moving || !text.trim()) return;
      const phrase = text.normalize("NFKC").replace(/[\s、,。!?]/g, "");
      if (agentId === "pr-review") {
        if (/^(?:今の|これを|さっきの)?改善点(?:を|として)?(?:残して|メモして|開いて)(?:ください)?$/.test(phrase)) return openFeedback();
        lastWords = text.trim().slice(0, 4000);
        if (feedback) return;
      }
      const point = /^ポイント([1-9]\d{0,5})(?:へ|を見せて|に移動して|に戻って)$/.exec(phrase);
      if (following && point) return showLocation(following.atPoint(Number(point[1])));
      if (following && /^前の(?:箇所|場所|変更)(?:へ|に戻って)?$/.test(phrase)) return nextGuide(-1);
      if (following && /^次の(?:箇所|場所|変更)(?:へ|に移動して|を見せて)?$/.test(phrase)) return nextGuide();
      if (following || pendingGuide || agentId === "pr-review") {
        if (/^(?:自動移動|ハイライト|案内|解説|移動)?を?(?:止めて|やめて|停止して|ストップ)(?:ください)?$/.test(phrase)
          || /動かさず|動かさない|移動しない|移動なし|ハイライトしない/.test(phrase)) return pauseGuide();
      }
      if (still.utterance(text)) return stopGuide();
      let action = command(text);
      if (!action) {
        const request = fileRequest(text);
        if (!request) {
          if (frame?.review && pointsHere(phrase)) shareHere();
          if (frame?.review) reference = text.slice(-500);
          if (guideRequest(text)) return startGuide(false);
          if (!manual && following) expireGuide(40_000);
          return;
        }
        const source = foreground();
        const latest = diff.status(frame?.review);
        if (!source || !latest || latest.key !== sourceKey(source)) return message("PR の共有を確認してください");
        const file = resolveFile(request, source, local?.path, reference);
        if (typeof file === "string") return message(file);
        action = { file };
      }
      if (following || pendingGuide) pauseGuide();
      reference = "";
      still.reset();
      moving = true;
      try {
        notice = await navigate(action, { host, agentId, workspaceId }, client, openLink, signal);
      } catch {
        notice = "移動先を開けませんでした";
      } finally {
        moving = false;
      }
      if (signal.aborted) return;
      message(notice);
    }
    function message(value: string) {
      notice = value;
      clearTimeout(showing);
      showing = setTimeout(() => { notice = ""; render(); }, 3500);
      render();
    }
    let initialShare = false;
    let sharing = false;
    let frame: Frame | null = null;
    let local: Frame | undefined;
    let lastPoint: Frame | undefined;
    // Count completed context RPCs only. Keep no history of the payloads.
    const sent = { screen: 0, diff: 0, point: 0, clear: 0 };
    let waiting = "";
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let audio: Awaited<ReturnType<typeof connectAudio>> | undefined;
    const still = stills(client, host, identity, signal, () => connected && sharing && mic, render, message, ui);
    // Serialize both kinds of appendText. Moving the cursor must never cause
    // overlapping app-server requests or a late packet after sharing is off.
    let tail = Promise.resolve();
    function enqueue(task: () => Promise<void>) {
      const sent = tail.then(task);
      tail = sent.catch(() => {});
      return sent;
    }
    function foreground() {
      if (!sharing || signal.aborted || still.state().pinned) return;
      let source: Source | undefined;
      ui.readFrame(client, host, undefined, value => { source = value; }, true);
      return source;
    }
    const diff = reviewDiff((value, current) => enqueue(async () => {
      if (!current()) throw new Error("画面が移動しました");
      await client.rpc(call, { ...identity, action: "review", value });
      sent.diff++;
    }), foreground, () => { resumeGuide(); render(); });
    function canShareHere() {
      const image = still.state();
      return connected && sharing && !signal.aborted && !feedback && !image.pinned && !image.progress && !image.preview &&
        frame?.kind === "pr" && !!diff.status(frame.review);
    }
    function shareHere() {
      const active = diff.status(frame?.review);
      if (!active || !canShareHere()) return;
      let warning = "";
      let source: Source | undefined;
      const value = ui.readFrame(client, host, reason => { warning = reason; }, v => { source = v; });
      if (value?.kind !== "pr" || !source || sourceKey(source) !== active.key || (!value.text && !value.path)) {
        return message(warning || "表示中の箇所を共有できません");
      }
      // This is a single snapshot, not a change to the sampler's baseline.
      // Capture now, then check the revision again if another RPC was in flight.
      const snapshot = { ...value, review: active.id };
      // Use the same row if this utterance also starts a guided explanation.
      if (snapshot.pointed) local = snapshot;
      const valid = () => canShareHere() && diff.current() === active;
      void enqueue(async () => {
        if (!valid()) return;
        const current = foreground();
        if (!current || sourceKey(current) !== active.key) return;
        await client.rpc(call, { ...identity, action: "update", value: snapshot });
        sent.point++;
        if (!valid()) return;
        lastPoint = snapshot;
        message([describe(snapshot) + " を共有しました", warning].filter(Boolean).join(" · "));
      }).catch(() => { if (valid()) message("表示範囲を送れませんでした"); });
    }
    const screen = shareScreen(
      () => {
        let reason = "";
        let source: Source | undefined;
        const value = still.read() ?? ui.readFrame(client, host, message => { reason = message; }, v => { source = v; }, true);
        const review = diff.observe(source);
        if (following && following.review !== review) pauseGuide();
        if (pendingGuide && diff.current()?.key !== pendingGuide) stopGuide();
        local = value?.kind === "pr" ? { ...value, review } : undefined;
        if (!review || pointed?.row.review !== review) pointed = undefined;
        if (review && local?.pointed) pointed = { row: local, time: Date.now() };
        // A warning can change without changing the shared bytes. Keep the
        // reason local and refresh the bar even when no new RPC is needed.
        if (waiting !== reason) {
          waiting = reason;
          render();
        }
        // A cursor move, scroll or guide jump must never append a new turn.
        if (value?.kind === "pr") return { kind: "pr", number: value.number, ...(review && { review }) };
        return value;
      },
      value => enqueue(async () => {
        if (signal.aborted || (value && !sharing)) return;
        await client.rpc(call, { ...identity, action: "update", value });
        if (value) sent.screen++;
        else sent.clear++;
      }),
      value => {
        if (value?.review !== referenceScope && value) {
          reference = "";
          referenceScope = value.review;
        }
        frame = value;
        if (!value?.review || value.review !== lastPoint?.review) lastPoint = undefined;
        render();
        diff.confirm(value?.review);
        resumeGuide();
      },
      () => end("画面共有の更新に失敗したため、通話を終了しました。"),
    );
    const bar = ui.mountBar({
      async diagnostics() { return audio?.diagnostics?.(); },
      async togglePlayback() { await audio?.togglePlayback?.(); },
      shareHere, stop: () => end(), stopGuide: pauseGuide, startGuide: () => startGuide(true), nextGuide, previousGuide: () => nextGuide(-1),
      openFeedback, closeFeedback(result) { feedback = undefined; if (result) message(result); else render(); },
      astra: still.astra, sendPicture: still.send, retake: still.retake, cancelPicture: still.reset,
      toggleMic: () => audio?.mute(mic),
      toggleReply() { changeMode(mode === "voice" ? "text" : "voice"); },
      toggleShare() {
        if (!connected || signal.aborted) return;
        sharing = !sharing;
        if (!sharing) { pauseGuide(); still.forget(); diff.clear(); local = pointed = lastPoint = undefined; reference = ""; }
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
      const status = diff.status(frame?.review);
      bar.update({
        canShareHere: canShareHere(),
        canFeedback: connected && agentId === "pr-review", feedback,
        canGuide: mic && sharing && !!diff.current(),
        guide: pendingGuide ? "差分を準備中" : following ? guideLabel || "移動中" : undefined,
        title, notice, still: still.state(), phase: connected ? "通話中" : "接続中", mic, sharing, mode, reply,
        context: !sharing ? "画面共有なし · OpenAI" : frame ? [waiting, status?.title, describe(frame), status && "「ここ」で位置を共有"].filter(Boolean).join(" · ") : waiting || "共有できる箇所を待っています",
        detail: !sharing ? "共有をオンにすると、PR では画面外を含む差分、ほかの画面では表示中の抜粋を OpenAI に送ります。ミュート中も共有は続きます。"
          : frame ? ["OpenAI に共有中", waiting, describe(frame), frame.text,
            status && `通話中の送信回数 · 画面 ${sent.screen} · PR 差分 ${sent.diff} · 指定箇所 ${sent.point} · 解除 ${sent.clear}`,
            status && "「ここ」と話すと、その時の行や表示中のコメントを送ります。",
            lastPoint && "最後に送った位置 · " + describe(lastPoint), lastPoint?.text, status?.detail].filter(Boolean).join("\n")
          : [waiting, "現在の画面からは送っていません。対応する画面に移ると自動で共有します。"].filter(Boolean).join("\n"),
      });
    }
    const hangup = () => client.rpc(call, { ...identity, action: "stop" }).catch(() => {});
    function end(reason?: string) {
      if (signal.aborted) return;
      clearInterval(heartbeat);
      clearTimeout(showing);
      screen.close();
      diff.clear();
      lifetime.abort();
      stopGuide();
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
        signal, onUtterance, replyMode: initial, reviewCall: agentId === "pr-review",
        onReply(text, final, currentTurn) {
          reply = text;
          if (final && frame?.review) reference = text.slice(-500);
          if (currentTurn !== false) followReply(text, !!final);
          if (mode === "text" || final) render();
        },
        async exchange(offer) {
          requested = true;
          const { answer, shareText } = await client.rpc(call, { ...identity, action: "start", offer });
          initialShare = shareText === true;
          if (signal.aborted) void hangup();
          if (!answer) throw new Error("Codex から通話の応答がありません。");
          return answer;
        },
        onReady() {
          if (signal.aborted || connected) return;
          connected = true;
          if (initialShare) { sharing = true; screen.set(true); }
          heartbeat = setInterval(check, 4000);
          render();
        },
        onMic(enabled) { mic = enabled; if (!mic && (following || pendingGuide)) pauseGuide(); if (!enabled && !still.state().pinned) still.reset(); render(); },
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
