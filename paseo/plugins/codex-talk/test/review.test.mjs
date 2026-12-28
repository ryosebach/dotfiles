import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { randomUUID } from "node:crypto";
import { setImmediate as flush } from "node:timers/promises";
import test from "node:test";
import { reviewConnection } from "../server/review.ts";
import { createSessions } from "../server/session.ts";
import { call } from "../shared/call.ts";

function fixture(t, { ephemeral = true, withhold = false, reverse = false, rejectInjection = false } = {}) {
  const processes = [];
  const marks = [];
  const review = session => reviewConnection(session, () => {
    const proc = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), requests: [], killed: false,
      kill() { this.killed = true; },
      send(data) { this.stdout.write(JSON.stringify(data) + "\n"); },
      event(name, params = {}) { this.send({ method: "thread/realtime/" + name, params: { threadId: session, ...params } }); },
    });
    processes.push(proc);
    proc.stdin.on("data", data => {
      const req = JSON.parse(data);
      const { id, method } = req;
      proc.requests.push(req);
      if (id == null || !method) return;
      if (rejectInjection && method === "thread/inject_items") return proc.send({ id, error: { code: -32601 } });
      const reply = () => proc.send({ id, result: {} });
      if (method === "thread/start") return proc.send({ id, result: { thread: { id: session, ephemeral } } });
      if (method === "thread/realtime/start") {
        proc.event("sdp", { threadId: "other", sdp: "wrong" });
        if (reverse) reply();
        if (!withhold) proc.event("sdp", { sdp: "answer" });
        if (!reverse) reply();
      } else reply();
    });
    return proc;
  });
  const service = createSessions({ talk: assert.fail, wrapFor: assert.fail }, state => marks.push(state), undefined, undefined, review);
  t.after(() => service.close());
  const input = { agentId: "pr-review", session: randomUUID(), offer: "offer" };
  const send = (action, patch = {}) => service.handle(call.input.parse({ ...input, action, ...patch }), { paseo: {} });
  return { input, send, service, processes, marks };
}

for (const reverse of [false, true]) {
  test("review call waits for both acceptance and matching SDP, independent of order " + reverse, async t => {
    const f = fixture(t, { reverse });
    assert.deepEqual(await f.send("start"), { answer: "answer" });
    const [proc] = f.processes;
    const setup = proc.requests.find(x => x.method === "thread/start").params;
    assert.equal(setup.ephemeral, true);
    assert.equal(setup.sandbox, "read-only");
    assert.deepEqual(setup.environments, []);
    assert.equal(proc.requests.at(-1).params.includeStartupContext, false);
    await assert.rejects(f.send("start", { agentId: randomUUID() }), /通話中/);
    await assert.rejects(f.send("update", { session: randomUUID(), value: null }), /切れました/);
    await f.send("update", { value: { kind: "pr", number: 3, text: "色を変える" } });
    assert.match(proc.requests.at(-1).params.text, /色を変える/);
    await f.send("check");
    await f.send("stop");
    assert.ok(proc.killed);
    assert.deepEqual(f.marks.at(-1), false);
    await f.send("start", { session: randomUUID() });
    assert.equal(f.processes.length, 2);
    await f.service.expire(Date.now() + 60000);
    assert.ok(f.processes[1].killed);
  });
}

test("a non-ephemeral reply cannot start realtime or fall back to a chat", async t => {
  const f = fixture(t, { ephemeral: false });
  await assert.rejects(f.send("start"), /一時通話/);
  const [proc] = f.processes;
  assert.ok(proc.killed);
  assert.equal(proc.requests.at(-1).method, "thread/start");
});

test("stopping while awaiting SDP immediately releases the pending connection", async t => {
  const f = fixture(t, { withhold: true });
  const pending = assert.rejects(f.send("start"), /一時通話/);
  await flush();
  await f.send("stop");
  await pending;
  assert.ok(f.processes[0].killed);
});

test("a request for approval is denied, and losing the temporary process ends the call", async t => {
  const f = fixture(t);
  await f.send("start");
  const [proc] = f.processes;
  proc.send({ id: 42, method: "item/permissions/requestApproval", params: {} });
  assert.equal(proc.requests.at(-1).error.code, -32601);
  proc.event("closed");
  assert.ok(proc.killed);
  await assert.rejects(f.send("check"), /一時通話/);
  await f.send("stop");
  assert.equal(f.marks.at(-1), false);
});

test("a matching call receives PR-wide context separately from the latest position", async t => {
  const f = fixture(t);
  await f.send("start");
  const [proc] = f.processes;
  const value = { review: 1, number: 3, part: 1, parts: 1, included: 1, total: 2, truncated: false,
    files: [{ path: "main.ts", patch: "+return 1" }, { path: "lock", note: "生成物" }] };
  await assert.rejects(f.send("review", { value, session: randomUUID() }), /切れました/);
  await f.send("review", { value });
  assert.match(proc.requests.at(-1).params.text, /背景資料.*\n.*main.ts.*return 1/);
  await f.send("update", { value: { review: 1, kind: "pr", number: 3, path: "main.ts", line: 5, pointed: true } });
  assert.match(proc.requests.at(-1).params.text, /現在位置.*【ここ】/);
  assert.doesNotMatch(proc.requests.at(-1).params.text, /return 1/);
});

test("the ephemeral delegate sees sanitized review notes, then an invalidation on leaving, not other screens", async t => {
  const f = fixture(t);
  await f.send("start");
  const [proc] = f.processes;
  const injected = () => proc.requests.filter(r => r.method === "thread/inject_items").map(r => {
    assert.equal(r.params.threadId, f.input.session);
    assert.equal(r.params.items[0].role, "user");
    return r.params.items[0].content[0].text;
  });
  await f.send("update", { value: { kind: "pr", number: 3, review: 1, line: 5, path: "main.ts" } });
  await f.send("review", { value: { review: 1, number: 3, part: 1, parts: 1, included: 1, total: 1, truncated: false,
    files: [{ path: "main.ts", patch: "@@ -0,0 +5 @@\n+return 1" }] } });
  assert.match(injected()[0], /現在位置.*\n.*main.ts/);
  assert.equal(injected()[1], proc.requests.at(-1).params.text);
  assert.match(injected()[1], /return 1/);
  await f.send("update", { value: { kind: "job", number: 3, text: "別画面" } });
  await f.send("update", { value: null });
  assert.equal(injected().length, 3);
  assert.match(injected()[2], /無効/);
  assert.doesNotMatch(injected().join(""), /別画面/);
});

test("rejection of the experimental injection still delivers the realtime note", async t => {
  const f = fixture(t, { rejectInjection: true });
  const warnings = t.mock.method(console, "warn", () => {});
  await f.send("start");
  const [proc] = f.processes;
  await f.send("update", { value: { kind: "pr", number: 3, review: 2, path: "draft.ts" } });
  assert.equal(proc.requests.at(-1).method, "thread/realtime/appendText");
  assert.match(proc.requests.at(-1).params.text, /draft.ts/);
  assert.ok(!proc.killed);
  assert.doesNotMatch(warnings.mock.calls[0].arguments.join(" "), /draft.ts/);
});

test("chat handoff is bound to a live temporary call, rechecks the target and queues exactly the approved text", async t => {
  const f = fixture(t);
  const sent = [];
  const agent = { id: randomUUID(), title: "通話の改善" };
  const paseo = { agents: {
    list: async () => ({ entries: [{ agent }, { agent: { ...agent, background: true } }] }),
    ref: id => {
      assert.equal(id, agent.id);
      return { refresh: async () => ({ agent }), send: async (...args) => sent.push(args) };
    },
  } };
  const run = data => f.service.handle(call.input.parse({ ...f.input, ...data }), { paseo });
  const handoff = { action: "feedback", target: agent.id, body: " 選択した改善点 " };
  await assert.rejects(run(handoff));
  await f.send("start");
  const { chats } = await run({ action: "chats", query: "通話" });
  assert.equal(chats.length, 1);
  assert.equal(chats[0].id, agent.id);
  await assert.rejects(run({ ...handoff, session: randomUUID() }));
  agent.archivedAt = "yesterday";
  await assert.rejects(run(handoff));
  agent.archivedAt = null;
  assert.equal(sent.length, 0);
  await run(handoff);
  assert.deepEqual(sent, [["選択した改善点", { activeTurnBehavior: "queue" }]]);
  await f.send("stop");
  await assert.rejects(run(handoff));
});
