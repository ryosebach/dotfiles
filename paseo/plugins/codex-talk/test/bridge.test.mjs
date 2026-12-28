import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, rmdirSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import { talk, wrapFor } from "../server/bridge.ts";

// Exercises the real stdio wrapper with a local stand-in for codex app-server.
// It refuses a request if it is routed to the wrong thread or changes permissions.
const fake = `
const assert = require("node:assert/strict");
assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined);
const send = message => process.stdout.write(JSON.stringify(message) + "\\n");
let threadId = process.argv[2];
const notify = (name, params) => send({ method: "thread/realtime/" + name, params: { threadId, ...params } });
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  let req;
  try { req = JSON.parse(line); } catch { process.stdout.write(line + "\\n"); return; }
  const { id, method, params } = req;
  if (method === "thread/start" || method === "thread/resume") {
    assert.deepEqual(params, { approvalPolicy: "on-request" });
    send({ id, result: { thread: { id: threadId } } });
    send({ method: "thread/started", params: { thread: { id: "other" } } });
    return;
  }
  if (method === "close") return notify("closed");
  if (method === "retire") {
    send({ method: "thread/closed", params: { threadId } });
    threadId = "resumed";
    return;
  }
  if (!method?.startsWith("thread/realtime/")) return process.stdout.write(line + "\\n");
  assert.equal(params.threadId, threadId);
  if (method.endsWith("/start")) {
    assert.equal(params.includeStartupContext, false);
    assert.equal(params.version, "v3");
    assert.equal(params.outputModality, "audio");
    assert.equal(params.transport.type, "webrtc");
    assert.match(params.prompt, /日本語/);
    assert.match(params.prompt, /第三者/);
    assert.match(params.prompt, /調査を依頼したり/);
    assert.match(params.realtimeStartInstructions, /画面取得/);
    assert.equal(params.flushTranscriptTailOnSessionEnd, false);
    assert.equal(params.initialItems, undefined);
    const sdp = params.transport.sdp;
    if (sdp === "deny") return send({ id, error: { message: "hidden" } });
    if (sdp === "early") notify("sdp", { sdp: "early answer" });
    send({ id, result: {} });
    if (sdp === "late") notify("sdp", { sdp: "late answer" });
    if (sdp === "wait") send({ method: "test/starting" });
    return;
  }
  if (method.endsWith("/stop")) {
    if (threadId === "deferred") {
      send({ id, result: {} });
      setTimeout(() => {
        notify("sdp", { sdp: "stale" });
        notify("closed");
      }, 90);
      return;
    }
    notify("closed");
    return send({ id, result: {} });
  }
  assert.equal(method, "thread/realtime/appendText");
  assert.deepEqual(params, { threadId, role: "user", text: "画面メモ：りんご" });
  notify("transcript/done", { text: "private" });
  send({ id, result: {} });
});
`;

async function until(condition) {
  for (let i = 0; i < 150; i++) {
    if (await condition()) return;
    await wait(20);
  }
  assert.fail("中継プロセスの待ち時間を超えました。");
}

const status = (agent) => talk(agent, { action: "status" });
const start = (agent, offer = "late", session = "one") => talk(agent, { action: "start", offer, session });
const stop = (agent, session = "one") => talk(agent, { action: "stop", session });

test.after(() => rmdirSync(dirname(wrapFor("plain").at(-1))));

async function launch(t, agent, thread, method = "thread/start") {
  const [shell, ...args] = wrapFor(agent);
  const child = spawn(shell, [...args, process.execPath, "-e", fake, "app-server", thread]);
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const done = once(child, "close");
  async function finish() {
    child.stdin.end();
    const [code] = await done;
    assert.equal(code, 0, stderr);
  }
  t.after(finish);
  child.stdin.write(JSON.stringify({ id: 1, method, params: { approvalPolicy: "on-request" } }) + "\n");
  await until(async () => (await status(agent).catch(() => null))?.threadId === thread);
  await until(() => stdout.includes("thread/started"));
  stdout = "";
  return { child, finish, read: () => stdout };
}

test("通常起動と中継を作れない場合にはそのまま実行する", () => {
  const [shell, ...args] = wrapFor("plain");
  const direct = spawnSync(shell, [...args, "/usr/bin/printf", "%s", "abc $HOME"], { encoding: "utf8" });
  assert.equal(direct.stdout, "abc $HOME");
  const missing = [...args];
  missing[missing.findIndex((value) => value.endsWith(".cjs"))] += ".missing";
  const fallback = spawnSync(shell, [...missing, "/usr/bin/printf", "%s", "app-server"], { encoding: "utf8" });
  assert.equal(fallback.stdout, "app-server");
  const dir = process.env.PASEO_HOME + "/codex-talk";
  chmodSync(dir, 0o755);
  try { assert.equal(wrapFor("unsafe"), undefined); } finally { chmodSync(dir, 0o700); }
});

test("主スレッドを固定し、分割された入力と権限要求を保ち、音声だけ分離する", async (t) => {
  const { child, read } = await launch(t, "first", "chat", "thread/resume");
  const line = '{"id":"r","method":"item/commandExecution/requestApproval","params":{"note":"日本語"}}\n';
  const data = Buffer.from(line);
  child.stdin.write(data.subarray(0, -5));
  assert.deepEqual(await start("first"), { threadId: "chat", session: "one", answer: "late answer" });
  child.stdin.write(data.subarray(-5));
  assert.deepEqual(await status("first"), { threadId: "chat", session: "one" });
  await talk("first", { action: "append", session: "one", text: "画面メモ：りんご" });
  await assert.rejects(start("first", "late", "another"));
  await assert.rejects(stop("first", "another"));
  await assert.rejects(talk("first", { action: "append", session: "old", text: "bad" }));
  await assert.rejects(status("other"));
  await stop("first");
  assert.deepEqual(await status("first"), { threadId: "chat" });
  child.stdin.write("opaque\n");
  await until(() => read().endsWith("opaque\n"));
  assert.equal(read(), line + "opaque\n");
});

test("開始失敗、SDP の先着、相手からの切断後も次の会話を始められる", async (t) => {
  const { child } = await launch(t, "second", "two");
  await assert.rejects(start("second", "deny"), /受け付けません/);
  assert.equal((await start("second", "early")).answer, "early answer");
  child.stdin.write('{"method":"close"}\n');
  await until(async () => !(await status("second")).session);
  assert.equal((await start("second", "late", "next")).session, "next");
  await assert.rejects(stop("second"));
  await stop("second", "next");
});

test("接続待ちでも停止でき、古いプロセスの終了が新しい接続先を消さない", async (t) => {
  const old = await launch(t, "reopen", "old");
  const canceled = assert.rejects(start("reopen", "wait"));
  await until(() => old.read().includes("test/starting"));
  await stop("reopen");
  await canceled;
  const next = await launch(t, "reopen", "replacement");
  await old.finish();
  assert.equal((await start("reopen")).threadId, "replacement");
  await next.finish();
  assert.ok(!existsSync(wrapFor("reopen").at(-1)));
  await assert.rejects(status("reopen"));
});

test("停止承認後に来る古い通知を新しい通話や再開したスレッドに混ぜない", async (t) => {
  const { child, read } = await launch(t, "switch", "deferred");
  await start("switch");
  await stop("switch");
  await start("switch", "late", "second");
  await wait(150);
  assert.equal((await status("switch")).session, "second");
  child.stdin.write('{"method":"retire"}\n');
  await until(() => read().includes("thread/closed"));
  await assert.rejects(status("switch"));
  child.stdin.write('{"method":"thread/resume","id":"resume","params":{"approvalPolicy":"on-request"}}\n');
  await until(async () => (await status("switch").catch(() => null))?.threadId === "resumed");
  assert.equal((await start("switch")).threadId, "resumed");
  await stop("switch");
});
