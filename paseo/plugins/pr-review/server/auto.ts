import type { PluginHandlerContext, PluginSettings } from "@getpaseo/plugin/server";
import {
  mayStartOn,
  startsOn,
  type AutoSettings,
  type AutoStatus,
  type AutoTry,
  type ReviewRequest,
  type autoSettings,
} from "../shared/auto";
import { GITHUB_HOST, prKey } from "../shared/hosts";
import { effortFits, modelFamilies } from "../shared/models";
import { sweepSoon } from "./cleanup";
import { clonedRepos, findClone } from "./clones";
import { unreachableText } from "./gh";
import { reviewRequests } from "./github";
import { prereviewModels, prereviewRuns, runRefs, runUse, startPrereview } from "./prereview";
import { readAutoTries, readCleanups, readReviews, recordAutoTry } from "./store";

type Paseo = PluginHandlerContext["paseo"];

/**
 * Pre-reviews that start on their own. Every few minutes the daemon looks at the pull requests that
 * ask the user for a review and starts a pre-review on those that never had one, the oldest first,
 * a few at a time and so many a day. They are started as the user would start them, with the same
 * checks and locks, and each layer of a stack is a pull request like any other.
 *
 * Each start costs the user, and nobody is watching. So a start goes on record before it begins,
 * and nothing starts while the record cannot be read or written.
 */

/** How often the requests are looked at. */
const EVERY_MS = 5 * 60_000;
/**
 * The first look waits this long after the plugin came up or the settings changed: the plugin may
 * be loaded again right away, and the user may still be going through the settings.
 */
const SETTLE_MS = 30_000;
/** Tries on one commit of a pull request, when starts fail. A new commit is tried afresh. */
const MAX_TRIES = 3;
/** Tries the settings screen shows. */
const SHOWN_TRIES = 10;

/** The settings while the starts are on; null while they are off. */
type Current = () => Promise<AutoSettings | null>;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Starts a pre-review on each request that is due, in turn, while the limits leave room. The
 * settings and the limits are read again before each start, so a change counts from the next one on.
 * Returns the tries made. When a host could not be asked, it throws why, once the requests of the
 * others have had their turn.
 */
export async function startDue(paseo: Paseo, current: Current): Promise<AutoTry[]> {
  const settings = await current();
  if (!settings) return [];
  const { requests, unreachable } = await reviewRequests();
  const made: AutoTry[] = [];
  for (const request of await dueRequests(paseo, requests, settings.leftOut)) {
    const now = await current();
    if (!now || !(await hasRoom(paseo, now))) break;
    if (!mayStartOn(request, now.leftOut)) continue;
    made.push(await tryStart(paseo, request, now));
  }
  if (unreachable.length > 0) throw new Error(unreachableText(unreachable));
  return made;
}

/**
 * The requests a pre-review may start on now: in a repository that is cloned, and on a pull request
 * that has not had one, however that was started. One shows by its workspace, by a review it handed
 * back, or by its cleanup. A repository that moves to another host brings its pull requests along,
 * some under other numbers: there, one shows by the head commit it was for.
 */
async function dueRequests(paseo: Paseo, asked: readonly ReviewRequest[], leftOut: readonly string[]): Promise<ReviewRequest[]> {
  const requests = asked.filter((request) => mayStartOn(request, leftOut));
  if (requests.length === 0) return [];
  const tries = await readAutoTries();
  const started = [...tries.filter((entry) => entry.outcome === "started"), ...(await prereviewRuns(paseo)).flatMap(runRefs)];
  const had = new Set([
    ...started.map(prKey),
    ...(await readCleanups()).flatMap(({ host = GITHUB_HOST, owner, repo, numbers }) => numbers.map((number) => prKey({ host, owner, repo, number }))),
  ]);
  const due: ReviewRequest[] = [];
  for (const request of requests) {
    const key = prKey(request);
    if (had.has(key) || started.some(({ host, headSha }) => host !== request.host && headSha === request.headSha)) continue;
    if (tries.filter((entry) => prKey(entry) === key && entry.headSha === request.headSha).length >= MAX_TRIES) continue;
    if ((await readReviews(request)).length > 0) continue;
    if (!(await findClone(paseo, request))) continue;
    due.push(request);
  }
  return due;
}

/** Whether both limits leave room for one more start. Pre-reviews the user started are at work too. */
async function hasRoom(paseo: Paseo, { atOnce, perDay }: AutoSettings): Promise<boolean> {
  if (startsOn(new Date(), await readAutoTries()) >= perDay) return false;
  const uses = await Promise.all((await prereviewRuns(paseo)).map((found) => runUse(paseo, found)));
  return uses.filter((use) => use.busy).length < atOnce;
}

/** Tries one start, on record before it begins, on the family's model of the day. */
async function tryStart(paseo: Paseo, { host, owner, repo, number, headSha }: ReviewRequest, settings: AutoSettings): Promise<AutoTry> {
  const entry: AutoTry = { at: new Date().toISOString(), host, owner, repo, number, headSha, outcome: "trying", reason: null };
  await recordAutoTry(entry);
  const models = await prereviewModels(paseo);
  const model = modelFamilies(models).find(({ family }) => family === settings.family)?.model ?? models[0];
  const effort = effortFits(model, settings.effort) ? settings.effort : null;
  const outcome: AutoTry = await startPrereview(paseo, { host, owner, repo, number }, headSha, model.provider, null, effort).then(
    () => ({ ...entry, outcome: "started" }),
    (error: unknown) => ({ ...entry, outcome: "failed", reason: messageOf(error) }),
  );
  await recordAutoTry(outcome);
  if (outcome.outcome === "failed") console.error(`[pr-review] A pre-review could not start on its own: ${outcome.reason}`);
  else console.log("[pr-review] A pre-review started on its own.");
  return outcome;
}

/**
 * Looks at the requests by the clock. Plugin code gets Paseo's API only within a request, and it
 * stays good after it: the first request of a screen (`wake`) sets the clock going, and from then on
 * the looks go on whether a screen is open or not. While the starts are off, a look asks nothing of
 * GitHub.
 */
export function autoPrereviews(settings: PluginSettings<typeof autoSettings.schema>, { every = EVERY_MS, settle = SETTLE_MS } = {}) {
  let paseo: Paseo | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let looking = false;
  let stopped = false;
  let lastLook: AutoStatus["lastLook"] = null;

  const current: Current = async () => {
    const state = await settings.read();
    return !stopped && state.status === "ready" && state.values.enabled ? state.values : null;
  };

  const lookIn = (delay: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void look(), delay);
  };

  async function look(): Promise<void> {
    if (looking || !paseo) return;
    looking = true;
    try {
      if (!(await current())) return;
      // Sweeps ride on the screens' requests, and worktrees would pile up while no screen is open.
      sweepSoon(paseo);
      const at = new Date().toISOString();
      await startDue(paseo, current);
      lastLook = { at, error: null };
    } catch (error) {
      lastLook = { at: new Date().toISOString(), error: messageOf(error) };
      console.error("[pr-review] Could not look for pull requests to pre-review", error);
    } finally {
      looking = false;
      lookIn(every);
    }
  }

  const unsubscribe = settings.subscribe((state) => {
    if (state.status === "ready" && state.values.enabled) lookIn(settle);
  });

  return {
    /** Hands over Paseo's API. The first one sets the clock going. */
    wake(host: Paseo): void {
      const first = paseo === null;
      paseo = host;
      if (first) lookIn(settle);
    },
    async status(host: Paseo): Promise<AutoStatus> {
      const tries = await readAutoTries();
      return { repos: await clonedRepos(host), startedToday: startsOn(new Date(), tries), lastLook, tries: tries.slice(-SHOWN_TRIES).reverse() };
    },
    /** Nothing starts after this, not even what a look under way still had in turn. */
    stop(): void {
      stopped = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
    },
  };
}
