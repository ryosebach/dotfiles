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
export type ReadVoiceText = (body: unknown) => string | undefined;
export type VoiceNote = { label: string; path?: string; text: string };
export type VoiceSource = {
  ref: Required<PullRequestTarget>;
  headSha: string;
  files: readonly { path: string; previousPath: string | null; generated: boolean; hasPatch: boolean }[];
  truncated: boolean;
  ask?: { label: string; send(text: string): Promise<void> };
  load(path: string): Promise<{ patch: string | null; stale: boolean }>;
};
export type VoiceGuide = { old: boolean; end: number; signal: AbortSignal };
export type VoiceJump = { path: string; line?: number; headSha: string; draft?: { text: string; old: boolean }; guide?: VoiceGuide };
export type VoiceContext = { source?: VoiceSource; old?: boolean; pointed?: boolean; notes?: VoiceNote[]; hostId: string; kind: "pr"; number: number; path?: string; line?: number; text?: string };
export type PrReviewDoor = {
  openPullRequest(target: PullRequestTarget): void;
  openScreen(target: ScreenTarget): void;
  navigateVoice(hostId: string, action: "open" | "next" | "previous" | VoiceJump, target?: PullRequestTarget): string | null;
  getVoiceContext(readText?: ReadVoiceText, positionOnly?: boolean): VoiceContext | null;
};
type OpenScreen = (input: ScreenTarget) => void;

// Paseo keeps covered screens mounted. During a transition even two scopes can be active.
const reviews = new Set<(readText?: ReadVoiceText, positionOnly?: boolean) => VoiceContext | null>();
export function registerVoiceReview(read: (readText?: ReadVoiceText, positionOnly?: boolean) => VoiceContext | null): () => void {
  reviews.add(read);
  return () => {
    reviews.delete(read);
  };
}

type Navigation = { hostId: string } & (
  | { open(): string | null }
  | { pr: Required<PullRequestTarget>; step(direction: 1 | -1): string | null; jump?(target: VoiceJump): string | null }
);
const screens = new Set<Navigation>();
export function registerVoiceNavigation(screen: Navigation) {
  screens.add(screen);
  return () => { screens.delete(screen); };
}

export function moveVoiceFile(files: readonly { path: string }[], selected: string | null, direction: 1 | -1, select: (path: string) => void) {
  if (!files.length) return "表示できるファイルがありません";
  const current = files.findIndex(file => file.path === selected);
  const index = current + direction;
  if (index < 0) return "前のファイルはありません";
  if (index >= files.length) return "最後のファイルです";
  select(files[index].path);
  return `ファイル ${index + 1} / ${files.length}`;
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
    navigateVoice(hostId, action, target) {
      if (doors[DOOR] !== door || screens.size !== 1) return null;
      const [screen] = screens;
      if (screen.hostId !== hostId) return null;
      if (action === "open") return "open" in screen && !target ? screen.open() : null;
      if (!("pr" in screen) || !target) return null;
      const { host, owner, repo, number } = screen.pr;
      if (host !== target.host || owner !== target.owner || repo !== target.repo || number !== target.number) return null;
      if (action && typeof action === "object") return screen.jump?.(action) ?? null;
      if (action !== "next" && action !== "previous") return null;
      return screen.step(action === "next" ? 1 : -1);
    },
    getVoiceContext(readText?: ReadVoiceText, positionOnly?: boolean) {
      if (doors[DOOR] !== door || reviews.size !== 1) return null;
      return [...reviews][0](readText, positionOnly);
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
