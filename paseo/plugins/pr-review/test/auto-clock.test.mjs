// The clock the pre-reviews that start on their own go by (server/auto.ts): a screen's first request
// sets it going, turning them off or on counts, and the plugin's entry hangs it all together. What
// starts, and what does not, is in auto.test.mjs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import contribute from "../index.server.ts";
import { autoPrereviews } from "../server/auto.ts";
import { reviewRequests } from "../server/github.ts";
import { startPrereview } from "../server/prereview.ts";
import { readAutoTries } from "../server/store.ts";
import { autoSettings, autoStatusRpc } from "../shared/auto.ts";
import { listPrsRpc } from "../shared/contracts.ts";
import { HAIKU, S, TRIES, ask, checkedOut, numbersOf, on, settle, setup } from "./helpers/auto.mjs";
import { ghCalls, servePullRequest } from "./helpers/github.mjs";

const until = async (done, what) => {
  for (let waited = 0; !(await done()); waited += 10) {
    if (waited > 10_000) throw new Error(`waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const outcomes = async () => (await readAutoTries()).map((entry) => entry.outcome);
/**
 * Gives a look that should not go on the time to show itself: a call of our own to gh takes as long
 * as one the look made before it, however busy the machine is.
 */
const letShow = async () => {
  await pause(60);
  await reviewRequests();
};

/** A settings document as the plugin's server reads it; `set` changes it as the settings screen does. */
function fakeSettings(values) {
  const state = { status: "ready", revision: "1", values };
  const listeners = new Set();
  return {
    listeners,
    reads: 0,
    async read() {
      this.reads += 1;
      return structuredClone(state);
    },
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    set(changes) {
      Object.assign(state, changes);
      for (const listener of listeners) listener(structuredClone(state));
    },
  };
}
const FAST = { every: 40, settle: 20 };
/** A clock that stops with its test, also when the test fails, so it does not keep the run going. */
function clock(t, settings, timing) {
  const auto = autoPrereviews(settings, timing);
  t.after(() => auto.stop());
  return auto;
}
const looks = () => ghCalls().filter((call) => call.kind === "requests").length;

test("the clock waits for a screen's first request, then looks again and again, and cleans up as it goes", async (t) => {
  const fake = setup({ 51: {}, 52: {} });
  // A pre-review whose pull request was merged since; no screen is open to sweep it up.
  const done = await startPrereview(fake.paseo, S.ref(54), S.head(54), HAIKU);
  settle(fake);
  servePullRequest(S.pullRequest(54, { state: "MERGED" }));
  const settings = fakeSettings(on({ atOnce: 1 }));
  const auto = clock(t, settings, FAST);
  const before = looks();
  await pause(80);
  assert.equal(looks(), before, "without Paseo's API there is nothing to look with");
  assert.equal((await auto.status(fake.paseo)).lastLook, null);
  // The sidebar asks again and again; that must not put the look off each time.
  auto.wake(fake.paseo);
  const asking = setInterval(() => auto.wake(fake.paseo), 5);
  t.after(() => clearInterval(asking));
  await until(async () => (await readAutoTries()).some((entry) => entry.outcome === "started"), "the first start");
  await until(() => fake.workspaces.get(done.workspaceId).archived, "the cleanup");
  settle(fake);
  await until(async () => (await readAutoTries()).filter((entry) => entry.outcome === "started").length === 2, "the second start");
  auto.stop();
  const status = autoStatusRpc.output.parse(await auto.status(fake.paseo));
  assert.deepEqual(status.repos, ["example/auto"]);
  assert.equal(status.startedToday, 2);
  assert.equal(status.lastLook.error, null);
  assert.deepEqual(numbersOf(status.tries), [
    [52, "started"],
    [51, "started"],
  ]);
  assert.equal(settings.listeners.size, 0);
});

test("while off, or with settings that cannot be read, nothing is asked of GitHub; turned on, it looks soon", async (t) => {
  const fake = setup({ 51: {} });
  const settings = fakeSettings(on({ enabled: false }));
  // The next look by the clock is far off, so what looks here is the change of the settings.
  const auto = clock(t, settings, { every: 60_000, settle: 20 });
  // A first call, by which the hosts are known: reading them is a call too.
  await reviewRequests();
  const calls = ghCalls().length;
  auto.wake(fake.paseo);
  await until(() => settings.reads === 1, "the look while off");
  settings.set({ status: "invalid" });
  await letShow();
  assert.equal(ghCalls().length, calls + 1, "our own call alone");
  assert.deepEqual(await outcomes(), []);
  settings.set({ status: "ready", values: on() });
  // To its end: a start goes on after its clock stopped, and would write into the next test's record.
  await until(async () => (await readAutoTries())[0]?.outcome === "started", "the start after it was turned on");
  assert.deepEqual(checkedOut(fake), [51]);
  auto.stop();
});

test("looks do not overlap, and a look that fails says so and leaves the clock going", async (t) => {
  const fake = setup({ 51: {} });
  const create = fake.paseo.workspaces.create;
  fake.paseo.workspaces.create = async (input) => (await pause(150), create(input));
  const settings = fakeSettings(on());
  const auto = clock(t, settings, FAST);
  auto.wake(fake.paseo);
  await until(async () => (await readAutoTries()).length === 1, "the try");
  settings.set({});
  await until(async () => (await readAutoTries())[0].outcome === "started", "the start");
  await pause(80);
  assert.deepEqual(numbersOf(await readAutoTries()), [[51, "started"]]);

  const kept = readFileSync(TRIES, "utf8");
  const told = t.mock.method(console, "error", () => {});
  writeFileSync(TRIES, "{ half a line\n");
  ask(52);
  await until(() => told.mock.callCount() > 0, "the look that fails");
  writeFileSync(TRIES, kept);
  assert.notEqual((await auto.status(fake.paseo)).lastLook.error, null);
  await until(async () => (await readAutoTries())[1]?.outcome === "started", "the start after the record was mended");
  auto.stop();
});

test("stopped in the middle of a look, nothing more starts, and the clock does not go on", async (t) => {
  const fake = setup({ 51: {}, 52: {} });
  const create = fake.paseo.workspaces.create;
  fake.paseo.workspaces.create = async (input) => (await pause(100), create(input));
  const settings = fakeSettings(on({ atOnce: 4 }));
  const auto = clock(t, settings, FAST);
  auto.wake(fake.paseo);
  await until(async () => (await outcomes()).length === 1, "the first try");
  auto.stop();
  await until(async () => (await outcomes())[0] === "started", "the start under way");
  await letShow();
  assert.deepEqual(numbersOf(await readAutoTries()), [[51, "started"]]);
  const after = settings.reads;
  await pause(150);
  assert.equal(settings.reads, after);
});

test("the plugin registers the settings, and the sidebar's request for the list sets the clock going", async (t) => {
  const fake = setup({ 51: {} });
  const handlers = new Map();
  const settings = fakeSettings(on());
  let registered = null;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stop = contribute({
    handle: (rpc, handler) => handlers.set(rpc.name, handler),
    addHook: () => {},
    registerSettings: (definition) => ((registered = definition), settings),
  });
  t.after(stop);
  assert.equal(registered, autoSettings);
  assert.equal(registered.scope, "host");
  // Off until the user turns it on, and within the limits the user chose.
  assert.deepEqual(registered.schema.parse({}), { enabled: false, family: "opus", effort: null, atOnce: 2, perDay: 30, leftOut: [] });
  const before = looks();
  await handlers.get(listPrsRpc.name)({}, { paseo: fake.paseo });
  t.mock.timers.tick(29_000);
  assert.equal(looks(), before);
  t.mock.timers.tick(1_000);
  t.mock.timers.reset();
  await until(() => looks() === before + 1, "the look");
  await until(async () => (await readAutoTries())[0]?.outcome === "started", "the start");
  const status = autoStatusRpc.output.parse(await handlers.get(autoStatusRpc.name)({}, { paseo: fake.paseo }));
  assert.equal(status.startedToday, 1);
  stop();
  assert.equal(settings.listeners.size, 0);
});
