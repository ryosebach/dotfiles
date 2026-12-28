import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createSessions } from "../server/session.ts";
import { imageModels, latestAstra } from "../server/picture.ts";
import { pictureSettings, pictureModels } from "../shared/models.ts";
import { call } from "../shared/call.ts";

const agentId = randomUUID();
const input = { agentId, session: randomUUID(), action: "start", offer: "offer" };
const request = { agentId, provider: "codex", env: {}, purpose: "interactive" };

function fixture({ read, capture, wrapped = false, snapshot = {}, refreshed = snapshot } = {}) {
  const commands = [];
  const marks = [];
  let session;
  let reloads = 0;
  let reads = 0;
  const bridge = {
    wrapFor() { return ["relay"]; },
    async talk(id, msg) {
      assert.equal(id, agentId);
      commands.push(msg);
      if (!wrapped) throw new Error("not ready");
      if (msg.action === "start") {
        session = msg.session;
        return { answer: "answer" };
      }
      if (msg.action === "stop") session = undefined;
      return { threadId: "thread", session };
    },
  };
  const service = createSessions(bridge, value => marks.push(value), read, capture);
  const agent = {
    id: agentId,
    async refresh() {
      return { agent: { status: "idle", provider: "codex", workspaceId: "here", ...(reads++ ? refreshed : snapshot) } };
    },
    async reload() {
      reloads++;
      assert.deepEqual(service.prepare(request), { ...request, wrap: ["relay"] });
      for (const change of [{ provider: "other" }, { agentId: "another" }, { purpose: "history" }, { background: true }, { wrap: ["other"] }]) {
        assert.equal(service.prepare({ ...request, ...change }), undefined);
      }
      wrapped = true;
    },
  };
  const handle = (action, patch) => service.handle({ ...input, action, ...patch }, { paseo: { agents: { ref: () => agent } } });
  return { handle, bridge, service, agent, commands, marks, get reloads() { return reloads; } };
}

test("wrap is scoped to one deliberate interactive reload, then reused until disconnect", async () => {
  const f = fixture();
  assert.equal(f.service.prepare(request), undefined);
  assert.deepEqual(await f.handle("start"), { answer: "answer" });
  assert.equal(f.reloads, 1);
  assert.equal(f.service.prepare(request), undefined);
  await f.handle("check");
  assert.deepEqual(f.commands.at(-1), { action: "status", session: input.session });
  await f.handle("stop");
  await f.handle("start", { session: randomUUID() });
  assert.equal(f.reloads, 1);
  await f.service.close();
  assert.deepEqual(f.marks, [true, true, true, false, true, true, false]);
  await assert.rejects(f.handle("start"));
});

test("no reload for another provider, an archive, or work that began while probing", async () => {
  for (const snapshot of [{ provider: "other" }, { background: true }, { archivedAt: "today" }, { workspaceId: null }]) {
    const f = fixture({ snapshot });
    await assert.rejects(f.handle("start"), /Codex/);
    assert.equal(f.reloads, 0);
  }
  for (const refreshed of [
    { status: "running" }, { status: "initializing" }, { activeTurn: {} }, { pendingPermissions: [{}] },
    { backgroundWork: { count: 1 } }, { nextTurnPending: true }, { archivedAt: "today" },
  ]) {
    const f = fixture({ refreshed });
    await assert.rejects(f.handle("start"), /作業中/);
    assert.equal(f.reloads, 0);
    assert.equal(f.marks.includes(true), false);
  }
});

test("when the relay cannot be prepared the original chat stays usable", async () => {
  const f = fixture();
  f.bridge.wrapFor = () => undefined;
  await assert.rejects(f.handle("start"), /チャットはそのまま/);
  assert.equal(f.reloads, 0);
  assert.equal(f.service.prepare(request), undefined);
});

test("only the owner may post, control or extend the active call", async () => {
  const f = fixture({ wrapped: true });
  await f.handle("start");
  await assert.rejects(f.handle("start"), /通話中/);
  const count = f.commands.length;
  for (const other of [{ session: randomUUID() }, { agentId: randomUUID() }]) {
    await assert.rejects(f.handle("update", { ...other, value: { kind: "job", number: 3 } }));
    await assert.rejects(f.handle("check", other));
    await f.handle("stop", other);
  }
  assert.equal(f.commands.length, count);
  await f.handle("update", { value: { kind: "job", number: 3 } });
  assert.match(f.commands.at(-1).text, /ジョブ 3/);
  await f.handle("update", { value: { kind: "file", path: ".env" } });
  assert.match(f.commands.at(-1).text, /無効/);
  await f.service.expire(Date.now() + 60_000);
  assert.equal(f.commands.at(-1).action, "stop");
  assert.equal(f.marks.at(-1), false);
  await assert.rejects(f.handle("update", { value: null }));
});

test("cancelling during refresh prevents the pending reload", async () => {
  const f = fixture();
  const wait = Promise.withResolvers();
  f.agent.refresh = () => wait.promise;
  const start = f.handle("start");
  await f.handle("stop");
  wait.resolve({ agent: { provider: "codex" } });
  await assert.rejects(start, /切れました/);
  assert.equal(f.reloads, 0);
});

test("an unexpected relay session closes the plugin side", async () => {
  const f = fixture({ wrapped: true });
  await f.handle("start");
  f.bridge.talk = async () => ({ session: randomUUID() });
  await assert.rejects(f.handle("check"), /切れました/);
  assert.equal(f.marks.at(-1), false);
});

test("the RPC accepts only bounded messages with a session ID", () => {
  assert.ok(call.input.safeParse(input).success);
  for (const patch of [{ agentId: "" }, { session: null }, { action: "read" }, { offer: "a".repeat(40001) }]) {
    assert.equal(call.input.safeParse({ ...input, ...patch }).success, false);
  }
});

test("failed wrapped launch retries without the hook only for a down chat", async () => {
  for (const status of ["closed", "error", "running", "idle"]) {
    const f = fixture();
    const attempts = [];
    f.agent.reload = async () => {
      attempts.push(f.service.prepare(request)?.wrap);
      f.agent.refresh = async () => ({ agent: { status, provider: "codex" } });
      if (attempts.length === 1) throw new Error("failed");
    };
    await assert.rejects(f.handle("start"), /起動できません/);
    assert.deepEqual(attempts, ["closed", "error"].includes(status) ? [["relay"], undefined] : [["relay"]]);
  }
});

test("a workspace unavailable to the plugin gives a recovery hint", async () => {
  const f = fixture();
  f.agent.refresh = async () => null;
  await assert.rejects(f.handle("start"), /プロジェクト内/);
  assert.equal(f.reloads, 0);
});

test("pictures require a live matching call, bounded JPEG and a safe description", async () => {
  const data = "/9j/AAAA";
  for (const invalid of ["https://example.org/a.jpg", "abc", data + "a".repeat(900000)]) {
    assert.equal(call.input.safeParse({ ...input, action: "picture", data: invalid }).success, false);
  }
  let reads = 0;
  const reading = { model: "test-model", elapsedMs: 1234 };
  const f = fixture({
    capture: async () => data,
    read: async image => {
      assert.equal(image, data);
      return { text: ++reads === 1 ? "黒い文字" : "token=sample", reading };
    },
  });
  await assert.rejects(f.handle("picture", { data }));
  await f.handle("start");
  await assert.rejects(f.handle("picture", { session: randomUUID(), data }));
  assert.deepEqual(await f.handle("capture", { token: randomUUID() }), { image: data });
  assert.equal(reads, 0);
  assert.deepEqual(await f.handle("picture", { data }), { description: "黒い文字", reading });
  assert.equal((await f.handle("picture", { data })).description, undefined);
  assert.ok(!JSON.stringify(f.commands).includes(data));
});

test("only one image can be in flight; stopping a call aborts the reader", async () => {
  const entered = Promise.withResolvers();
  const f = fixture({ read: (_, signal) => new Promise((resolve, reject) => {
    entered.resolve();
    signal.addEventListener("abort", () => reject(new Error("aborted")));
  }) });
  await f.handle("start");
  const reading = f.handle("picture", { data: "/9j/AAAA" });
  await entered.promise;
  await assert.rejects(f.handle("capture", { token: randomUUID() }));
  await f.handle("stop");
  await assert.rejects(reading, /aborted/);
});

test("Luna is the initial reader, Codex defaults are optional and only visible image models are offered", () => {
  assert.deepEqual(pictureSettings.schema.parse({}), { shareText: true, model: "gpt-6-luna" });
  assert.deepEqual(pictureSettings.schema.parse({ model: null }), { shareText: true, model: null });
  assert.equal(pictureSettings.schema.parse({ model: "example-1.0" }).model, "example-1.0");
  assert.equal(pictureSettings.schema.safeParse({ model: "bad\nvalue" }).success, false);
  const candidates = imageModels([
    { model: "text", inputModalities: ["text"] },
    { model: "example-1.0", inputModalities: ["text", "image"] },
    { model: "hidden", inputModalities: ["image"], hidden: true },
    { model: "bad\nvalue", inputModalities: ["image"] },
    { model: "unknown" },
  ]);
  assert.deepEqual(pictureModels.output.parse(candidates.map(x => x.model)), ["example-1.0"]);
});

test("Astra is chosen by version for just the requested read", async () => {
  assert.equal(latestAstra(["gpt-6.2-astra", "gpt-6.10-astra", "gpt-7-luna"]), "gpt-6.10-astra");
  assert.equal(latestAstra(["gpt-6-luna"]), undefined);
  const overrides = [];
  const f = fixture({ read: async (_, signal, override) => {
    overrides.push(override);
    return { text: "テスト" };
  } });
  await f.handle("start");
  await f.handle("picture", { data: "/9j/AAAA", override: "astra" });
  await f.handle("picture", { data: "/9j/AAAA" });
  assert.deepEqual(overrides, ["astra", undefined]);
});
