/**
 * Where a job's link leads. Agents write the links, so the board opens only what this module
 * accepts: a web page over http or https, or a Paseo agent or workspace by its id.
 *
 * This module has no imports, so that the tests can load it outside the Paseo bundle. It does not
 * use `URL`, which React Native implements only in part.
 */

export type LinkTarget =
  | { kind: "web"; url: string; host: string }
  | { kind: "agent"; id: string }
  | { kind: "workspace"; id: string };

/** `agent:<id>` or `workspace:<id>`, Paseo's ids being letters, digits, `_` and `-`. */
const PASEO_LINK = /^(agent|workspace):([A-Za-z0-9_-]{1,100})$/;

/**
 * An http or https address. The host is ASCII, so that a look-alike letter cannot pass for another
 * site, and nothing may stand between `//` and the host, such as `github.com@` in front of another
 * site. The rest may hold any character but spaces, control characters and the ones that turn
 * text around.
 */
const WEB_LINK =
  /^https?:\/\/((?:[A-Za-z0-9-]+\.)*[A-Za-z0-9-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?(?:[/?#][^\s\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]*)?$/i;

/** The target of a link as stored on a job, or null when the board must not open it. */
export function linkTarget(url: string): LinkTarget | null {
  const value = url.trim();
  const paseo = PASEO_LINK.exec(value);
  if (paseo) return { kind: paseo[1] === "agent" ? "agent" : "workspace", id: paseo[2] };
  const web = WEB_LINK.exec(value);
  return web ? { kind: "web", url: value, host: web[1].toLowerCase() } : null;
}

/** A web address the board may open, or null. */
export function webLink(url: string): string | null {
  const target = linkTarget(url);
  return target?.kind === "web" ? target.url : null;
}

/** Whether `host`, in lower case, is GitHub's: github.com, or the `<name>.ghe.com` of an enterprise with a host of its own. */
export const isGitHubHost = (host: string): boolean =>
  host === "github.com" || /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ghe\.com$/.test(host);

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

/**
 * The repository on GitHub that a git remote's URL leads to, in its https or ssh form: `owner/name`,
 * behind its host when that is an enterprise's (`acme.ghe.com/owner/name`). The ssh user is `git` on
 * github.com, and the enterprise's name on its own host.
 */
export function githubRepoOf(url: string): string | null {
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?([a-z0-9.-]+)\/|ssh:\/\/[^@/]+@([a-z0-9.-]+)(?::\d+)?\/|[^@/:]+@([a-z0-9.-]+):)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  if (!match) return null;
  const host = match[1] ?? match[2] ?? match[3];
  if (!isGitHubHost(host)) return null;
  return `${host === "github.com" ? "" : `${host}/`}${match[4]}/${match[5]}`;
}

/**
 * The repository that `owner/name` stands for on the board of a workspace whose own one is `repo`,
 * both named as `githubRepoOf` names them: beside `repo` when they share the owner, on github.com
 * otherwise. An enterprise's host holds no repositories but the enterprise's.
 */
export function repoBeside(repo: string | null, owner: string, name: string): string {
  const own = repo?.split("/") ?? [];
  return own.length === 3 && own[1].toLowerCase() === owner.toLowerCase() ? `${own[0]}/${owner}/${name}` : `${owner}/${name}`;
}

/** The page of issue or pull request `number` in `repo`, named as `githubRepoOf` names it. GitHub opens a pull request there too. */
export function issueUrl(repo: string, number: string): string {
  return `https://${repo.split("/").length === 3 ? repo : `github.com/${repo}`}/issues/${number}`;
}
