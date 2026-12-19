/**
 * Links to GitHub pull requests and issues in a chat: written out by an agent, or made by Paseo of a
 * `#123` in a reply, which it links to the issue page. GitHub serves that page for a pull request
 * too, so a link to either is taken by its number.
 *
 * This module has no imports, so that it can run outside the Paseo bundle as well.
 */

/** The pull request or issue a link points at: its page or any page under it. Null for any other link. */
export function numberLinkOf(href: string): { owner: string; repo: string; number: number } | null {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:pull|issues)\/(\d+)(?:[/?#]\S*)?$/.exec(href.trim());
  if (!match) return null;
  const number = Number(match[3]);
  return Number.isSafeInteger(number) && number > 0 ? { owner: match[1], repo: match[2], number } : null;
}
