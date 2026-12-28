import type { PluginHandlerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { RpcInput } from "@getpaseo/plugin";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { reviewNote } from "../shared/review";
import { asNote, sanitize } from "../shared/context";
import type { call } from "../shared/call";
import { captureWindow, readPicture } from "./picture";
import { reviewConnection, type Connection } from "./review";
import { talk, wrapFor } from "./bridge";

type Identity = { agentId: string; session: string };
type Ref = ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>;
type Current = Identity & { send: Connection; picture?: AbortController; deadline: number; connected: boolean };
const busy = "作業中のチャットは開き直しません。作業が終わってから音声を開始してください。";
const disconnected = "通話が切れました。もう一度開始してください。";

// A timestamp alone lets chibi-voice defer to the conversation on this daemon.
// It cannot reveal which chat or device is speaking. Expiry covers a crash.
function mark(active: boolean) {
  const dir = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "codex-talk");
  const file = join(dir, "in-call");
  try {
    if (active) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file, "", { mode: 0o600 });
    } else {
      unlinkSync(file);
    }
  } catch (e) {
    if (active) console.warn("自動読み上げの停止を通知できませんでした。");
  }
}

type Reader = (data: string, signal: AbortSignal, override?: "astra") => ReturnType<typeof readPicture>;

export function createSessions(bridge = { talk, wrapFor }, signal = mark,
  read: Reader = (data, signal, override) => readPicture(data, signal, override ? "@astra" : null),
  capture = captureWindow, review = reviewConnection) {
  let current: Current | undefined;
  let opening: Current | undefined;
  let closed = false;

  // A transient opt-in: only the chat the user just picked can get a wrap.
  // No persistent agent metadata, modified approval settings, or launch changes
  // for other chats, including the chat developing this plugin.
  function prepare(request: PluginSessionOpenRequest) {
    if (closed || !opening || request.agentId !== opening.agentId || request.provider !== "codex" ||
        request.background || request.purpose !== "interactive" || request.wrap) return;
    try {
      const wrap = bridge.wrapFor(request.agentId, request.env.PATH);
      if (wrap) return { ...request, wrap };
    } catch { /* Leave Paseo's original launch intact. */ }
  }

  function ensure(owner: Current) {
    if (current !== owner || closed) throw new Error(disconnected);
  }

  async function prepareChat(owner: Current, agent: Ref) {
    const id = agent.id;
    const info = (await agent.refresh())?.agent;
    ensure(owner);
    if (!info || !info.workspaceId) {
      throw new Error("チャットを確認できません。プロジェクト内の Codex チャットでお試しください。");
    }
    if (info.provider !== "codex" || info.background || info.archivedAt) {
      throw new Error("通常の Codex チャットで開始してください。");
    }
    const probe = () => bridge.talk(id, { action: "status" }).catch(() => undefined);
    const before = await probe();
    ensure(owner);
    if (before?.session) throw new Error("このチャットはすでに通話中です。");
    if (before?.threadId) return;
    if (!bridge.wrapFor(id, process.env.PATH)) throw new Error("音声の中継を準備できません。チャットはそのまま使えます。");
    // Check again after the socket probe. reload() interrupts an active turn.
    const fresh = (await agent.refresh())?.agent;
    ensure(owner);
    function canReopen(snapshot: typeof fresh) {
      return snapshot && snapshot.provider === "codex" && !snapshot.background && !snapshot.archivedAt &&
        !snapshot.activeTurn && !snapshot.nextTurnPending && !snapshot.pendingPermissions?.length &&
        !snapshot.backgroundWork?.count;
    }
    if (!canReopen(fresh) || (fresh?.status !== "idle" && fresh?.status !== "closed")) throw new Error(busy);
    opening = owner;
    try {
      const result = await agent.reload();
      if (result?.agent.status === "error") throw new Error("起動失敗");
    } catch {
      // Retry once without the hook only if the original session is actually down.
      if (opening === owner) opening = undefined;
      const after = (await agent.refresh().catch(() => null))?.agent;
      if (current === owner && canReopen(after) && (after?.status === "closed" || after?.status === "error")) {
        await agent.reload().catch(() => {});
      }
      throw new Error("音声の中継を起動できません。通常のチャットの状態を確認してください。");
    } finally {
      if (opening === owner) opening = undefined;
    }
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      ensure(owner);
      if ((await probe())?.threadId) return;
      await sleep(250);
    }
    throw new Error("音声の準備ができません。チャットで一度やり取りしてから再度お試しください。");
  }

  async function stop(owner: Current) {
    if (current !== owner) return;
    current = undefined;
    opening = undefined;
    owner.picture?.abort();
    signal(false);
    await owner.send({ action: "stop", session: owner.session }).catch(() => {});
  }

  async function handle(input: RpcInput<typeof call>, { paseo }: PluginHandlerContext) {
    const { agentId, session, action } = input;
    if (action === "start") {
      if (closed || current) throw new Error("すでに通話中です。先に通話を終了してください。");
      const send: Connection = agentId === "pr-review" ? review(session) : message => bridge.talk(agentId, message);
      const owner: Current = { agentId, session, send, connected: false, deadline: Date.now() + 50000 };
      current = owner;
      try {
        if (agentId !== "pr-review") await prepareChat(owner, paseo.agents.ref(agentId));
        ensure(owner);
        signal(true);
        const { answer } = await owner.send({ action, session, offer: input.offer });
        if (current !== owner) {
          await owner.send({ action: "stop", session }).catch(() => {});
          throw new Error(disconnected);
        }
        if (!answer) throw new Error("音声の接続に失敗しました。");
        owner.connected = true;
        owner.deadline = Date.now() + 20000;
        signal(true);
        return { answer };
      } catch (error) {
        await stop(owner);
        throw error;
      }
    }
    const owner = current;
    if (!owner || owner.session !== session || agentId !== owner.agentId) {
      if (action === "stop") return {};
      throw new Error(disconnected);
    }
    if (action === "stop") {
      await stop(owner);
    } else if (!owner.connected) {
      throw new Error("音声を準備中です。");
    } else if (action === "chats" || action === "feedback") {
      if (agentId !== "pr-review") throw new Error("PR の一時通話から利用できます");
      if (input.action === "chats") {
        const { entries } = await paseo.agents.list({
          filter: { query: input.query.trim() || undefined, includeArchived: false, excludeSubagents: true, includeBackground: false },
          order: "updated_at", page: { limit: 50 },
        });
        ensure(owner);
        const chats = entries.flatMap(({ agent }) => agent.archivedAt || agent.background ? [] :
          [{ id: agent.id, title: (agent.title || "無題") + " · " + agent.id.slice(0, 8) }]);
        return { chats };
      }
      const target = paseo.agents.ref(input.target);
      const found = await target.refresh();
      ensure(owner);
      if (!found || found.agent.archivedAt || found.agent.background) throw new Error("送信先を選び直してください");
      await target.send(input.body, { activeTurnBehavior: "queue" });
    } else if (action === "cancelPicture") {
      owner.picture?.abort();
      owner.picture = undefined;
    } else if (action === "picture" || action === "capture") {
      if (owner.picture) throw new Error("画像を読み取り中です");
      const job = owner.picture = new AbortController();
      try {
        const status = await owner.send({ action: "status", session });
        ensure(owner);
        if (status.session !== session || job.signal.aborted) throw new Error(disconnected);
        if (action === "capture") {
          const image = await capture(input.token, job.signal);
          ensure(owner);
          return job.signal.aborted ? {} : { image };
        }
        const { text, reading } = await read(input.data, job.signal, input.override);
        ensure(owner);
        return job.signal.aborted ? {} : { description: sanitize({ kind: "picture", text })?.text, reading };
      } finally {
        if (owner.picture === job) owner.picture = undefined;
      }
    } else if (action === "review") {
      await owner.send({ action: "append", session, text: reviewNote(input.value) }, "pr");
    } else if (action === "check") {
      const status = await owner.send({ action: "status", session });
      ensure(owner);
      if (status.session !== session) {
        await stop(owner);
        throw new Error(disconnected);
      }
      owner.deadline = Date.now() + 15000;
      signal(true);
    } else {
      const value = input.value ? sanitize(input.value) : null;
      await owner.send({ action: "append", session, text: asNote(value) }, value?.kind === "pr" ? "pr" : undefined);
    }
    return {};
  }
  return {
    prepare, handle,
    expire(now: number) { if (current && now > current.deadline) return stop(current); },
    close() { closed = true; if (current) return stop(current); },
  };
}
