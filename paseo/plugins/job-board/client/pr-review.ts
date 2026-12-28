/**
 * The PR Review plugin of this setup, as far as the board reaches it. Paseo gives a plugin no way
 * to open another plugin's screen, but every plugin's client code runs in one JavaScript realm. The
 * PR Review plugin puts a door on `globalThis.__paseoPluginDoors["pr-review"]`, an object with
 * `openPullRequest({ host, owner, repo, number })`, and the board opens pull requests through it.
 * Without the door, as when that plugin is not loaded or predates it, a pull request opens on GitHub
 * like any other web page.
 *
 * This module imports nothing but types, so that the tests can load it.
 */

import type { PullRequestRef } from "../shared/links";

/** What the PR Review plugin's door offers. */
export type PrReviewDoor = { openPullRequest(ref: PullRequestRef): void };

/** The PR Review plugin's door, while the plugin is loaded and opens one; looked up when used. */
export function prReviewDoor(): PrReviewDoor | null {
  const doors = (globalThis as { __paseoPluginDoors?: Record<string, unknown> }).__paseoPluginDoors;
  const door = doors?.["pr-review"] as Partial<PrReviewDoor> | null | undefined;
  return typeof door?.openPullRequest === "function" ? (door as PrReviewDoor) : null;
}
