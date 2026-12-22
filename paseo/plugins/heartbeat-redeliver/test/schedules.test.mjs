// Reading heartbeat files, choosing which dropped runs to send again, and the message the agent gets.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pickRedeliveries, readHeartbeats, redeliveryText } from "../server/schedules.ts";
import { AGENT, OTHER_AGENT, heartbeat, ms, newAgentSchedule, run, writeSchedules } from "./helpers/heartbeats.mjs";
import { tempDir } from "./helpers/setup.mjs";

const none = new Set();
const ids = (picks) => picks.map((pick) => pick.run.id);

test("a run dropped because the agent was busy, inside the turn, is picked", () => {
  const dropped = run(30);
  assert.deepEqual(ids(pickRedeliveries([heartbeat("h1", [dropped])], AGENT, ms(0), ms(60), none)), [dropped.id]);
});

test("runs from before the turn started or after it ended are not picked", () => {
  const picks = pickRedeliveries([heartbeat("h1", [run(-5)]), heartbeat("h2", [run(65)])], AGENT, ms(0), ms(60), none);
  assert.deepEqual(picks, []);
});

test("only runs dropped for a busy agent count", () => {
  const archived = run(10, { error: `Agent ${AGENT} is archived` });
  const succeeded = run(20, { status: "succeeded" });
  const running = { ...run(30, { status: "succeeded" }), status: "running", output: null };
  assert.deepEqual(pickRedeliveries([heartbeat("h1", [archived, succeeded, running])], AGENT, ms(0), ms(60), none), []);
});

test("heartbeats of other agents and paused heartbeats are left alone", () => {
  const theirs = heartbeat("h1", [run(10, { agentId: OTHER_AGENT })], { agentId: OTHER_AGENT });
  const paused = heartbeat("h2", [run(20)], { status: "paused" });
  assert.deepEqual(pickRedeliveries([theirs, paused], AGENT, ms(0), ms(60), none), []);
});

test("a heartbeat dropped several times in one turn is sent once, for its latest run", () => {
  const first = run(10);
  const second = run(20);
  const third = run(30);
  assert.deepEqual(ids(pickRedeliveries([heartbeat("h1", [first, third, second])], AGENT, ms(0), ms(60), none)), [third.id]);
});

test("nothing is picked for a heartbeat whose latest run was sent already", () => {
  const first = run(10);
  const second = run(20);
  assert.deepEqual(pickRedeliveries([heartbeat("h1", [first, second])], AGENT, ms(0), ms(60), new Set([second.id])), []);
});

test("several heartbeats are sent oldest first", () => {
  const late = run(40);
  const early = run(15);
  const picks = pickRedeliveries([heartbeat("h1", [late]), heartbeat("h2", [early])], AGENT, ms(0), ms(60), none);
  assert.deepEqual(ids(picks), [early.id, late.id]);
});

test("a one-time heartbeat that completed because its only run was dropped is still picked", () => {
  // getpaseo/paseo#7531: the dropped run counts toward maxRuns, so the heartbeat never runs again.
  const dropped = run(30);
  const picks = pickRedeliveries([heartbeat("h1", [dropped], { status: "completed" })], AGENT, ms(0), ms(60), none);
  assert.deepEqual(ids(picks), [dropped.id]);
});

test("the message starts like Paseo's own, says why it is late, and ends with the prompt", () => {
  const dropped = run(30); // 10:30 UTC, 19:30 in Tokyo
  const prompt = "Wrap up the day.\n- Look at the board.";
  const lines = redeliveryText({ schedule: heartbeat("h1", [dropped], { name: "Evening wrap-up", prompt }), run: dropped }).split("\n");
  assert.equal(lines[0], `Schedule "Evening wrap-up" fired (id=h1, run=${dropped.id}).`);
  assert.match(lines[1], /^Delivered late: it was due at 19:30, while this agent was busy, .*getpaseo\/paseo#7531/);
  assert.equal(lines.slice(2).join("\n"), prompt);
});

test("a heartbeat without a name gets Paseo's heading without one; an unknown time zone shows the stored time", () => {
  const dropped = run(30);
  const lines = redeliveryText({ schedule: heartbeat("h1", [dropped], { name: null, timezone: "Not/AZone" }), run: dropped }).split("\n");
  assert.equal(lines[0], `Schedule fired (id=h1, run=${dropped.id}).`);
  assert.ok(lines[1].includes(`due at ${dropped.scheduledFor},`), lines[1]);
});

test("reading keeps the heartbeats aimed at the agent and passes over other schedules quietly", async () => {
  const dir = tempDir("schedules");
  writeSchedules(dir, heartbeat("h1", [run(10)]), heartbeat("h2", [run(10, { agentId: OTHER_AGENT })], { agentId: OTHER_AGENT }), newAgentSchedule("s1", []));
  writeFileSync(join(dir, "notes.txt"), "not a schedule");
  const skipped = [];
  const heartbeats = await readHeartbeats(AGENT, dir, (file) => skipped.push(file));
  assert.deepEqual(heartbeats.map((schedule) => schedule.id), ["h1"]);
  assert.deepEqual(skipped, []);
});

test("a heartbeat file that is not JSON or not in the expected shape is reported and left out", async () => {
  const dir = tempDir("schedules");
  const changed = heartbeat("h2", [run(10)]);
  delete changed.runs;
  writeSchedules(dir, heartbeat("h1", [run(10)]), changed);
  writeFileSync(join(dir, "h3.json"), "{ half-writ");
  const skipped = [];
  const heartbeats = await readHeartbeats(AGENT, dir, (file, reason) => skipped.push([file, reason]));
  assert.deepEqual(heartbeats.map((schedule) => schedule.id), ["h1"]);
  assert.deepEqual(skipped.map(([file]) => file).sort(), ["h2.json", "h3.json"]);
  assert.match(skipped.find(([file]) => file === "h2.json")[1], /runs/);
});

test("without a schedules folder there are no heartbeats", async () => {
  assert.deepEqual(await readHeartbeats(AGENT, join(tempDir("empty"), "schedules")), []);
});

test("by default the heartbeats are read from PASEO_HOME/schedules", async () => {
  const dir = join(process.env.PASEO_HOME, "schedules");
  mkdirSync(dir, { recursive: true });
  writeSchedules(dir, heartbeat("h9", [run(5)]));
  assert.deepEqual((await readHeartbeats(AGENT)).map((schedule) => schedule.id), ["h9"]);
});
