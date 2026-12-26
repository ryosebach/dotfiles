/**
 * The PR Review plugin of this setup, as far as the board reaches it. Paseo gives a plugin no way
 * to open another plugin's screen, but every plugin's client code runs in one JavaScript realm. The
 * PR Review plugin puts a door on `globalThis.__paseoPluginDoors["pr-review"]`, an object with
 * `openPullRequest({ host, owner, repo, number })`, and the board opens pull requests through it.
 * Without the door, as when that plugin is not loaded or predates it, a pull request opens on GitHub
 * like any other web page.
 *
 * This module imports nothing but the board's link rules, so that the tests can load it.
 */

import { isGitHubHost } from "../shared/links";

/** A pull request, on github.com or on an enterprise's own host. */
export type PullRequestRef = { host: string; owner: string; repo: string; number: number };

/** A pull request's page on GitHub, or one of its tabs, such as its files or its commits. */
const PULL_REQUEST =
  /^https:\/\/([A-Za-z0-9.-]+)\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100})\/pull\/([1-9]\d{0,8})(?:[/?#]\S*)?$/i;

/**
 * The pull request an address leads to, or null when it is not a pull request's page on GitHub. A
 * repository named with dots alone is no repository; the PR Review plugin refuses it too.
 */
export function pullRequestOf(url: string): PullRequestRef | null {
  const match = PULL_REQUEST.exec(url.trim());
  const host = match?.[1].toLowerCase() ?? "";
  if (!match || !isGitHubHost(host) || /^\.+$/.test(match[3])) return null;
  return { host, owner: match[2], repo: match[3], number: Number(match[4]) };
}

/** What the PR Review plugin's door offers. */
export type PrReviewDoor = { openPullRequest(ref: PullRequestRef): void };

/** The PR Review plugin's door, while the plugin is loaded and opens one; looked up when used. */
export function prReviewDoor(): PrReviewDoor | null {
  const doors = (globalThis as { __paseoPluginDoors?: Record<string, unknown> }).__paseoPluginDoors;
  const door = doors?.["pr-review"] as Partial<PrReviewDoor> | null | undefined;
  return typeof door?.openPullRequest === "function" ? (door as PrReviewDoor) : null;
}
