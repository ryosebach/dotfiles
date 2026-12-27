// What the screens read again, and when: only the one in front does, as Paseo keeps every screen the
// user opened under it. The hooks are the plugin's own, run by helpers/screens.mjs, against TanStack
// Query's own idea of what is old and of a return to the window.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, mock, test } from "node:test";
import { answers, calls, client, leaveAndReturn, open, provide, settle, taken } from "./helpers/screens.mjs";

const { InFront, useIsInFront } = await import("../client/front.ts");
const queries = await import("../client/queries.ts");

const MINUTE = 60_000;
const ref = (number) => ({ host: "github.com", owner: "example", repo: "app", number });
/** What a pull request's screen reads, on its overview. */
const READS = ["pr.detail", "pr.overview", "pr.prereview.status", "pr.stack", "pr.threads"];
const readsOf = (...numbers) => numbers.flatMap((number) => READS.map((method) => `${method} ${number}`)).sort();

const screens = [];
const put = (hooks, options) => {
  const screen = open(hooks, options);
  screens.push(screen);
  return screen;
};
const pullRequest = (number) =>
  put(() => {
    provide(InFront, useIsInFront());
    return {
      detail: queries.usePrDetail(ref(number)),
      threads: queries.useThreads(ref(number)),
      stack: queries.usePrStack(ref(number)),
      overview: queries.usePrOverview(ref(number), true),
      prereview: queries.usePrereview(ref(number)),
    };
  });
const list = () =>
  put(() => {
    provide(InFront, useIsInFront());
    return queries.usePrList();
  });

beforeEach(() => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: Date.parse("2026-12-28T00:00:00Z") });
  answers["pr.prereview.status"] = { cloned: true, run: { agentStatus: "running" }, history: [] };
});
afterEach(() => {
  for (const screen of screens.splice(0)) screen.close();
  client.clear();
  calls.length = 0;
  mock.timers.reset();
});
/** Lets time pass, with whatever is read at an interval. */
const pass = async (ms) => {
  for (let at = 0; at < ms; at += 1000) {
    mock.timers.tick(1000);
    await settle();
  }
};

test("a return to the window reads only the pull request in front", async () => {
  // As the user does: a pull request, the list, the next one.
  for (const number of [1, 2, 3]) {
    const opened = pullRequest(number);
    await settle();
    assert.deepEqual(taken(), readsOf(number), "each thing is read once as it opens");
    if (number === 3) break;
    await opened.put("behind");
    const between = list();
    await settle();
    await between.put("behind");
    taken();
  }
  await leaveAndReturn();
  assert.deepEqual(taken(), [], "nothing is old yet");
  mock.timers.setTime(Date.now() + MINUTE);
  await leaveAndReturn();
  assert.deepEqual(taken(), readsOf(3));
});

test("what is read at an interval rests behind, and goes on in front", async () => {
  const behind = pullRequest(1);
  await settle();
  await behind.put("behind");
  pullRequest(2);
  await settle();
  taken();
  await pass(20_000);
  assert.deepEqual(new Set(taken()), new Set(["pr.prereview.status 2"]));
  await behind.put("in front");
  taken();
  await pass(20_000);
  assert.deepEqual(new Set(taken()), new Set(["pr.prereview.status 1", "pr.prereview.status 2"]));
});

test("in front again, a screen shows what it had, and reads what is old or was changed meanwhile", async () => {
  answers["pr.detail"] = { title: "Add a" };
  const screen = pullRequest(1);
  await settle();
  taken();
  await screen.put("behind");
  await screen.put("in front");
  assert.deepEqual(taken(), [], "it is all fresh");

  // A comment that is sent after the user has gone on.
  await screen.put("behind");
  await client.invalidateQueries({ queryKey: queries.threadsKey(ref(1)) });
  assert.deepEqual(taken(), []);
  await screen.put("in front");
  assert.deepEqual(taken(), ["pr.threads 1"]);

  await screen.put("behind");
  mock.timers.setTime(Date.now() + MINUTE);
  answers["pr.detail"] = { title: "Add b" };
  assert.equal(screen.result.detail.data.title, "Add a");
  screen.put("in front");
  assert.equal(screen.result.detail.data.title, "Add a", "until the new one is there");
  await settle();
  assert.deepEqual(taken(), readsOf(1));
  assert.equal(screen.result.detail.data.title, "Add b");
});

test("in front, a change reads again at once, also when the same pull request is open behind", async () => {
  const behind = pullRequest(1);
  await settle();
  await behind.put("behind");
  pullRequest(1);
  await settle();
  taken();
  await client.invalidateQueries({ queryKey: queries.threadsKey(ref(1)) });
  assert.deepEqual(taken(), ["pr.threads 1"]);
});

test("the row in the sidebar goes on reading the list, whichever screen is in front", async () => {
  put(() => queries.usePrList());
  const screen = list();
  await settle();
  await screen.put("behind");
  assert.deepEqual(taken(), ["prs.list"]);
  await pass(2 * MINUTE);
  assert.deepEqual(taken(), ["prs.list"]);
  mock.timers.setTime(Date.now() + MINUTE);
  await leaveAndReturn();
  assert.deepEqual(taken(), ["prs.list"]);
});

test("a list behind does not read, with no row in the sidebar either", async () => {
  const screen = list();
  await settle();
  await screen.put("behind");
  taken();
  await pass(4 * MINUTE);
  await leaveAndReturn();
  assert.deepEqual(taken(), []);
});

test("a screen is in front until Paseo has once said that it is, so one that never hears reads as well", async () => {
  const said = [];
  const screen = put(() => said.push(useIsInFront()));
  assert.deepEqual(said.splice(0), [true, true, true], "from its first draw");
  await screen.put("behind");
  assert.equal(said.at(-1), false);
  await screen.put("in front");
  assert.equal(said.at(-1), true);

  const unheard = put(() => said.push(useIsInFront()), { inFront: false });
  assert.equal(said.at(-1), true);
  assert.ok(unheard);
});

test("a query that waits for something still waits, in front", async () => {
  put(() => {
    provide(InFront, useIsInFront());
    return queries.usePrOverview(ref(1), false);
  });
  await settle();
  assert.deepEqual(taken(), []);
});

test("every query of the client goes through the one that rests", () => {
  const folder = new URL("../client/", import.meta.url);
  const direct = readdirSync(folder).filter((name) => /\buse(Suspense|Infinite)?Quer(y|ies)\b/.test(readFileSync(new URL(name, folder), "utf8")));
  assert.deepEqual(direct, ["front.ts"]);
});
