/**
 * The door through which the other plugins of this setup open a pull request's screen here.
 *
 * Paseo gives a plugin no way to open another plugin's screen: `openScreen` opens the plugin's own,
 * and a paseo:// link cannot point at a plugin's screen. But the client code of every plugin runs in
 * one realm (the app evaluates each with globalThis.Function). So this plugin puts an object on
 * `globalThis.__paseoPluginDoors["pr-review"]`, whose `openPullRequest({ owner, repo, number })`
 * opens the pull request's screen. The job board opens pull requests through it, and GitHub when the
 * door is not there or refuses. The name and the shape are what the job board looks for.
 *
 * The door only opens the screen, which reads the pull request as it always does; it writes nothing.
 *
 * This module imports nothing, so that the tests can load it.
 */

export const DOORS = "__paseoPluginDoors";
export const DOOR = "pr-review";

export type PullRequestTarget = { owner: string; repo: string; number: number };
export type PrReviewDoor = { openPullRequest(target: PullRequestTarget): void };
type OpenScreen = (input: { screenId: string; params: Record<string, string> }) => void;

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
    openPullRequest(target) {
      const { owner, repo, number } = (target ?? {}) as Partial<PullRequestTarget>;
      if (!isName(owner) || !isName(repo) || typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0) {
        throw new Error("PR Review: not a pull request to open");
      }
      openScreen({ screenId: "pr", params: { owner, repo, number: String(number) } });
    },
  };
  doors[DOOR] = door;
  return () => {
    if (doors[DOOR] === door) delete doors[DOOR];
  };
}
