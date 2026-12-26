/**
 * Links to GitHub pull requests and issues in a chat: written out by an agent, or made by Paseo of a
 * `#123` in a reply, which it links to the issue page. GitHub serves that page for a pull request
 * too, so a link to either is taken by its number.
 *
 * This module imports only shared/hosts.ts, so that it can run outside the Paseo bundle as well.
 */

import { isGitHubHost } from "./hosts";

/** The pull request or issue a link points at: its page or any page under it. Null for any other link. */
export function numberLinkOf(href: string): { host: string; owner: string; repo: string; number: number } | null {
  const match = /^https:\/\/([a-z0-9.-]+)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:pull|issues)\/(\d+)(?:[/?#]\S*)?$/.exec(href.trim());
  if (!match || !isGitHubHost(match[1])) return null;
  const number = Number(match[4]);
  return Number.isSafeInteger(number) && number > 0 ? { host: match[1], owner: match[2], repo: match[3], number } : null;
}
