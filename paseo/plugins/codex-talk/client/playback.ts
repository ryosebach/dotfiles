// Only the remote track enters this graph. Its samples stay in the browser's
// audio engine, independent of JS timers, transcript rendering and scrolling.
type AudioNode = { connect(target: unknown): unknown; disconnect(): void };
type OutputContext = {
  destination: unknown;
  state: string;
  resume(): Promise<void>;
  close(): Promise<void>;
  createMediaStreamSource(input: unknown): AudioNode;
  createGain(): AudioNode & { gain: { value: number } };
  playbackStats?: { underrunEvents?: number };
  onstatechange: (() => void) | null;
};
export type ContextConstructor = new (options: { latencyHint: "playback" }) => OutputContext;
export type Receiver = {
  jitterBufferTarget?: number | null;
  getStats?(): Promise<Iterable<[string, {
    type: string; kind?: string; packetsLost?: number; concealmentEvents?: number;
  }]>>;
};
type Speaker = { muted: boolean; srcObject: unknown; play(): Promise<void>; pause(): void };
export type PlaybackInfo = { label: string; alternate?: string; stats: string };

export function playback(Context: ContextConstructor | undefined, speaker: Speaker, stream: unknown,
  receiver: Receiver | undefined, muted: boolean, review: boolean, failed: () => void) {
  let graph: { ctx: OutputContext; volume: ReturnType<OutputContext["createGain"]> } | undefined;
  let closed = false;
  let switching = false;
  let supported = !!Context;
  let native = false;
  let opening: OutputContext | undefined;
  const original = receiver?.jitterBufferTarget ?? null;
  function buffer(value: number | null) {
    if (!receiver || !("jitterBufferTarget" in receiver)) return;
    try { receiver.jitterBufferTarget = value; } catch { /* optional hint */ }
  }
  function dispose(ctx?: OutputContext) {
    if (!ctx) return;
    ctx.onstatechange = null;
    if (ctx.state !== "closed") void ctx.close().catch(() => {});
  }
  function dropGraph() {
    if (!graph) return;
    graph.volume.disconnect();
    dispose(graph.ctx);
    graph = undefined;
  }
  function standard() {
    if (closed || native) return;
    try {
      dropGraph();
      native = true;
      buffer(review ? 100 : original);
      speaker.muted = muted;
    } catch {
      if (!closed && graph?.ctx.state !== "running") failed();
    }
  }
  async function buffered() {
    if (!Context || !supported) return standard();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const ctx = opening = new Context({ latencyHint: "playback" });
      await Promise.race([ctx.resume(), new Promise<void>(resolve => { timer = setTimeout(resolve, 1200); })]);
      if (closed) return;
      if (ctx.state !== "running") throw new Error("音声出力を開始できません");
      const source = ctx.createMediaStreamSource(stream);
      const volume = ctx.createGain();
      volume.gain.value = 0;
      source.connect(volume);
      volume.connect(ctx.destination);
      graph = { ctx, volume };
      opening = undefined;
      speaker.muted = true;
      native = false;
      buffer(180);
      volume.gain.value = muted ? 0 : 1;
      ctx.onstatechange = () => {
        if (closed || graph?.ctx !== ctx || ctx.state === "running" || switching) return;
        supported = false;
        void toggle();
      };
    } catch {
      supported = false;
      dispose(opening);
      opening = undefined;
      if (!closed) await standard();
    } finally {
      clearTimeout(timer);
    }
  }
  async function toggle() {
    if (closed || switching) return;
    switching = true;
    try {
      if (graph) await standard();
      else await buffered();
    } finally { switching = false; }
  }
  async function info(): Promise<PlaybackInfo> {
    const stats: string[] = [];
    try {
      for (const [, row] of await receiver?.getStats?.() ?? []) {
        if (row.type !== "inbound-rtp" || row.kind !== "audio") continue;
        if (typeof row.packetsLost === "number") stats.push("受信ロス " + Math.max(0, row.packetsLost) + " 個");
        if (typeof row.concealmentEvents === "number") stats.push("受信補間 " + row.concealmentEvents + " 回");
      }
      const underruns = graph?.ctx.playbackStats?.underrunEvents;
      if (typeof underruns === "number") stats.push("再生不足 " + underruns + " 回");
    } catch { /* A missing measurement does not imply zero loss. */ }
    return {
      label: graph ? "安定優先" : "標準",
      alternate: supported ? (graph ? "標準" : "安定優先") : undefined,
      stats: stats.join(" · ") || "統計を取得できません",
    };
  }
  return {
    async start() {
      // Chromium needs a live media element to pull remote WebRTC audio
      // even when the Web Audio graph is the only audible destination.
      speaker.muted = true;
      speaker.srcObject = stream;
      await speaker.play();
      if (!closed) await toggle();
    },
    toggle, info,
    mute(value: boolean) {
      muted = value;
      if (graph) graph.volume.gain.value = value ? 0 : 1;
      if (native) speaker.muted = value;
    },
    close() {
      closed = true;
      dispose(opening);
      opening = undefined;
      dropGraph();
      speaker.pause();
      speaker.srcObject = null;
    },
  };
}
