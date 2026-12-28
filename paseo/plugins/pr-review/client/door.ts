/**
 * The door through which the other plugins of this setup open this plugin's screens.
 *
 * Paseo gives a plugin no way to open another plugin's screen: `openScreen` opens the plugin's own,
 * and a paseo:// link cannot point at a plugin's screen. But the client code of every plugin runs in
 * one realm (the app evaluates each with globalThis.Function). So this plugin puts an object on
 * `globalThis.__paseoPluginDoors["pr-review"]`, whose `openPullRequest({ owner, repo, number })`
 * opens the pull request's screen; one that is not on github.com is told by its `host` too. The job
 * board opens pull requests through it, and GitHub when the door is not there or refuses.
 * `openScreen({ screenId, params })` opens any of the plugin's screens as its address names them,
 * which extra-shortcuts goes back to a screen with. The names and the shapes are what those two
 * plugins look for.
 *
 * A voice client can also ask the front review for its visible excerpt. Nothing is stored here.
 *
 * This module imports only shared/hosts.ts, so that the tests can load it.
 */

import { GITHUB_HOST, isGitHubHost, prParams } from "../shared/hosts";

export const DOORS = "__paseoPluginDoors";
export const DOOR = "pr-review";

/** The ids of the screens index.client.tsx adds: the list, and a pull request's own. */
const SCREENS = ["prs", "pr"];

export type PullRequestTarget = { host?: string; owner: string; repo: string; number: number };
export type ScreenTarget = { screenId: string; params: Record<string, string> };
export type VoiceContext = { hostId: string; kind: "pr"; number: number; path?: string; line?: number; text?: string };
export type PrReviewDoor = {
  openPullRequest(target: PullRequestTarget): void;
  openScreen(target: ScreenTarget): void;
  getVoiceContext(): VoiceContext | null;
};
type OpenScreen = (input: ScreenTarget) => void;

// Paseo keeps covered screens mounted. During a transition even two scopes can be active.
const reviews = new Set<() => VoiceContext | null>();
export function registerVoiceReview(read: () => VoiceContext | null): () => void {
  reviews.add(read);
  return () => {
    reviews.delete(read);
  };
}

/** An owner's or a repository's name as the pull request's screen takes it; none of dots alone. */
const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const isName = (value: unknown): value is string => typeof value === "string" && NAME.test(value) && !/^\.+$/.test(value);

/**
 * Puts the door on `realm` (globalThis in the app), beside the doors of other plugins. The cleanup
 * takes it away again, unless a newer one took its place, as when the plugin is loaded again before
 * the old one's cleanup runs. A target that is not a pull request is refused with an error, and
 * nothing opens, so the caller can go to GitHub instead.
 */
export function openDoor(realm: object, openScreen: OpenScreen): () => void {
  const holder = realm as Record<string, unknown>;
  const found = holder[DOORS];
  const doors = (found !== null && typeof found === "object" ? found : (holder[DOORS] = {})) as Record<string, unknown>;
  const door: PrReviewDoor = {
    getVoiceContext() {
      if (doors[DOOR] !== door || reviews.size !== 1) return null;
      return [...reviews][0]();
    },
    openPullRequest(target) {
      const { host = GITHUB_HOST, owner, repo, number } = (target ?? {}) as Partial<PullRequestTarget>;
      if (typeof host !== "string" || !isGitHubHost(host) || !isName(owner) || !isName(repo) || typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) {
        throw new Error("PR Review: not a pull request to open");
      }
      openScreen({ screenId: "pr", params: prParams({ host, owner, repo, number }) });
    },
    openScreen({ screenId, params }) {
      if (!SCREENS.includes(screenId)) throw new Error(`PR Review: no screen "${screenId}" to open`);
      openScreen({ screenId, params });
    },
  };
  doors[DOOR] = door;
  return () => {
    if (doors[DOOR] === door) delete doors[DOOR];
  };
}
