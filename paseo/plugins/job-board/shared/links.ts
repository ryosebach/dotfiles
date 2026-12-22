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

/** owner/name of a repository on GitHub from a git remote's URL, in its https or ssh form. */
export function githubRepoOf(url: string): string | null {
  const match =
    /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com(?::\d+)?\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  return match ? `${match[1]}/${match[2]}` : null;
}

/** The page of issue or pull request `number` in `repo` (owner/name). GitHub opens a pull request there too. */
export function issueUrl(repo: string, number: string): string {
  return `https://github.com/${repo}/issues/${number}`;
}
