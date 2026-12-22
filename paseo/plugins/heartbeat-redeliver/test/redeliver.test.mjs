// The hooks: when a turn ends, heartbeats dropped during it are sent once, queued, to that agent only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { registerRedelivery } from "../server/redeliver.ts";
import { readHeartbeats } from "../server/schedules.ts";
import { AGENT, OTHER_AGENT, heartbeat, ms, run, writeSchedules } from "./helpers/heartbeats.mjs";
import { tempDir } from "./helpers/setup.mjs";

/** The plugin against a folder of made-up heartbeats, a clock the test sets, and a fake Paseo. */
function setup({ loadedAt = ms(0), send, settleMs = 0 } = {}) {
  const dir = tempDir("schedules");
  const hooks = new Map();
  const clock = { now: loadedAt };
  const logs = [];
  const warnings = [];
  const sends = [];
  const remove = registerRedelivery(
    {
      addHook: (name, handler) => {
        hooks.set(name, handler);
        return () => hooks.delete(name);
      },
    },
    {
      readHeartbeats: (agentId, skip) => readHeartbeats(agentId, dir, skip),
      now: () => clock.now,
      settleMs,
      log: (line) => logs.push(line),
      warn: (line) => warnings.push(line),
    },
  );
  const stop = new AbortController();
  const paseo = {
    agents: {
      ref: (agentId) => ({
        send: async (text, options) => {
          sends.push({ agentId, text, options });
          if (send) await send(text, options);
        },
      }),
    },
  };
  const context = { paseo, signal: stop.signal };
  const agent = (id) => ({ id, workspaceId: "w1", parentAgentId: null, provider: "claude", cwd: "/tmp/project", title: null, background: false, metadata: {} });
  return {
    dir,
    hooks,
    logs,
    warnings,
    sends,
    remove,
    stop,
    begin(minutes, turnId = "t1", id = AGENT) {
      clock.now = ms(minutes);
      return hooks.get("agent.turn.before")({ agent: agent(id), turnId }, context);
    },
    end(minutes, turnId = "t1", id = AGENT, outcome = { kind: "completed" }) {
      clock.now = ms(minutes);
      return hooks.get("agent.turn.after")({ agent: agent(id), turnId, outcome }, context);
    },
  };
}

test("the plugin uses the turn hooks only, and removing it removes them", () => {
  const plugin = setup();
  assert.deepEqual([...plugin.hooks.keys()].sort(), ["agent.turn.after", "agent.turn.before"]);
  plugin.remove();
  assert.equal(plugin.hooks.size, 0);
});

test("a heartbeat dropped during a turn is sent, queued, when the turn ends", async () => {
  const plugin = setup();
  await plugin.begin(10);
  const dropped = run(30);
  writeSchedules(plugin.dir, heartbeat("h1", [dropped]));
  await plugin.end(45);
  assert.equal(plugin.sends.length, 1);
  const [sent] = plugin.sends;
  assert.equal(sent.agentId, AGENT);
  assert.deepEqual(sent.options, { activeTurnBehavior: "queue" });
  assert.ok(sent.text.startsWith(`Schedule "Check h1" fired (id=h1, run=${dropped.id}).\n`), sent.text);
  assert.ok(sent.text.endsWith("\nPrompt of h1."), sent.text);
  assert.equal(plugin.logs.length, 1);
  assert.match(plugin.logs[0], /^delivered "Check h1"/);
});

test("a dropped run is sent once, though the next turn of the agent covers it too", async () => {
  const plugin = setup();
  await plugin.begin(10, "t1");
  writeSchedules(plugin.dir, heartbeat("h1", [run(44.9)]));
  await plugin.end(45, "t1");
  await plugin.begin(45.2, "t2"); // its window reaches a minute back, over the dropped run
  await plugin.end(50, "t2");
  assert.equal(plugin.sends.length, 1);
});

test("the turn's outcome does not matter: a stopped or failed turn also gets its heartbeats", async () => {
  for (const outcome of [{ kind: "canceled", reason: "stopped" }, { kind: "failed", error: { message: "provider error" } }]) {
    const plugin = setup();
    await plugin.begin(10);
    writeSchedules(plugin.dir, heartbeat("h1", [run(30)]));
    await plugin.end(45, "t1", AGENT, outcome);
    assert.equal(plugin.sends.length, 1, outcome.kind);
  }
});

test("heartbeats dropped before the plugin started are never sent", async () => {
  // The plugin starts at minute 20 during a turn whose start it did not see.
  const plugin = setup({ loadedAt: ms(20) });
  const old = run(10);
  const recent = run(25);
  writeSchedules(plugin.dir, heartbeat("h1", [old]), heartbeat("h2", [recent]));
  await plugin.end(30);
  assert.deepEqual(plugin.sends.map((sent) => sent.text.split("\n")[0]), [`Schedule "Check h2" fired (id=h2, run=${recent.id}).`]);
});

test("the minute of slack before a turn's start does not reach back before the plugin started", async () => {
  const plugin = setup({ loadedAt: ms(20) });
  await plugin.begin(20.5);
  writeSchedules(plugin.dir, heartbeat("h1", [run(19.7)]));
  await plugin.end(30);
  assert.equal(plugin.sends.length, 0);
});

test("only the agent whose turn ended gets heartbeats, and only its own", async () => {
  const plugin = setup();
  await plugin.begin(10);
  writeSchedules(plugin.dir, heartbeat("h1", [run(30, { agentId: OTHER_AGENT })], { agentId: OTHER_AGENT }));
  await plugin.end(45);
  assert.equal(plugin.sends.length, 0);
});

test("a run dropped up to a minute before the turn hook arrived still counts, an older one does not", async () => {
  const plugin = setup();
  await plugin.begin(10);
  const justBefore = run(9.5);
  writeSchedules(plugin.dir, heartbeat("h1", [justBefore]), heartbeat("h2", [run(8)]));
  await plugin.end(20);
  assert.deepEqual(plugin.sends.map((sent) => sent.text.split("\n")[0]), [`Schedule "Check h1" fired (id=h1, run=${justBefore.id}).`]);
});

test("the turn's start is taken before the wait, so the agent's next turn cannot move it", async () => {
  const plugin = setup({ settleMs: 20 });
  await plugin.begin(10, null);
  writeSchedules(plugin.dir, heartbeat("h1", [run(30)]));
  const ending = plugin.end(45, null);
  await plugin.begin(46, null); // the next turn starts while the first one's hook waits
  await ending;
  assert.equal(plugin.sends.length, 1);
});

test("two turn ends that overlap send a dropped run once", async () => {
  const plugin = setup();
  await plugin.begin(10, "t1");
  await plugin.begin(45.05, "t2");
  writeSchedules(plugin.dir, heartbeat("h1", [run(44.9)]));
  await Promise.all([plugin.end(45, "t1"), plugin.end(45.1, "t2")]);
  assert.equal(plugin.sends.length, 1);
});

test("two turn ends that overlap send each of several dropped heartbeats once, though sending takes time", async () => {
  const plugin = setup({ send: () => new Promise((resolve) => setTimeout(resolve, 20)) });
  await plugin.begin(10, "t1");
  await plugin.begin(45.05, "t2");
  writeSchedules(plugin.dir, heartbeat("h1", [run(44.8)]), heartbeat("h2", [run(44.9)]));
  await Promise.all([plugin.end(45, "t1"), plugin.end(45.1, "t2")]);
  assert.deepEqual(plugin.sends.map((sent) => sent.text.match(/id=(h\d)/)[1]).sort(), ["h1", "h2"]);
});

test("a send that fails is logged and not tried again", async () => {
  const plugin = setup({
    send: async () => {
      throw new Error("activeTurnBehavior queue is not supported");
    },
  });
  await plugin.begin(10, "t1");
  writeSchedules(plugin.dir, heartbeat("h1", [run(44.9)]));
  await plugin.end(45, "t1");
  await plugin.begin(45.2, "t2");
  await plugin.end(50, "t2");
  assert.equal(plugin.sends.length, 1);
  assert.equal(plugin.logs.length, 0);
  assert.equal(plugin.warnings.length, 1);
  assert.match(plugin.warnings[0], /could not deliver "Check h1".*queue is not supported/);
});

test("a heartbeat file that cannot be read is reported once, and the others are still sent", async () => {
  const plugin = setup();
  const changed = heartbeat("h2", [run(30)]);
  changed.runs = "not a list";
  writeSchedules(plugin.dir, heartbeat("h1", [run(30)]), changed);
  await plugin.begin(10, "t1");
  await plugin.end(45, "t1");
  await plugin.begin(46, "t2");
  await plugin.end(50, "t2");
  assert.equal(plugin.sends.length, 1);
  assert.equal(plugin.warnings.length, 1);
  assert.match(plugin.warnings[0], /^skipped h2\.json: runs/);
});

test("nothing is sent when the plugin stops during the wait", async () => {
  const plugin = setup({ settleMs: 1_000 });
  await plugin.begin(10);
  writeSchedules(plugin.dir, heartbeat("h1", [run(30)]));
  const ending = plugin.end(45);
  plugin.stop.abort();
  await ending;
  assert.equal(plugin.sends.length, 0);
});
