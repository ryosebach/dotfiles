/**
 * Which card a link in a chat gets, if any.
 *
 * This module has no imports, so that it can run outside the Paseo bundle as well.
 */

/** Links pr-review shows cards for: GitHub pull requests and issues, a `#123` Paseo links included. */
const GITHUB_NUMBER = /^https:\/\/github\.com\/[^/]+\/[^/]+\/(?:pull|issues)\/\d+(?:[/?#]|$)/;
const DOCS = /^https:\/\/paseo\.sh\/docs(?:[/.?#]|$)/;

/** Query parameters that carry a secret or a one-time code, which a read could use up. */
const RISKY_PARAM =
  /^(?:token|access_token|id_token|refresh_token|auth|authorization|code|otp|key|apikey|api_key|secret|password|passwd|pass|sig|signature|x-amz-signature|x-goog-signature|session|sessionid|sid|ticket|nonce|magic|state|jwt)$/i;
/** Path parts of links that do something when opened, such as signing out or unsubscribing. */
const RISKY_PATH =
  /(?:^|\/)(?:unsubscribe|logout|log-out|signout|sign-out|verify|verification|confirm|confirmation|activate|activation|reset|reset-password|password-reset|magic-link|one-click|optout|opt-out)(?:[/._-]|$)/i;

/**
 * - docs: a page of Paseo's docs, shown from its Markdown.
 * - page: any other page, shown from the title and description it gives for previews.
 * - risky: a link that may do something when opened, or carries a secret: not read, only named.
 */
export type LinkKind = { kind: "docs" } | { kind: "page" } | { kind: "risky"; host: string };

/**
 * The card a link gets: only `https:` links, not ones into the app itself (`appOrigin`), and not the
 * GitHub pull requests and issues pr-review shows. Null for no card.
 */
export function linkKindOf(href: string, appOrigin: string | null): LinkKind | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || (appOrigin !== null && url.origin === appOrigin)) return null;
  if (GITHUB_NUMBER.test(url.href)) return null;
  if (DOCS.test(url.href)) return { kind: "docs" };
  if ([...url.searchParams.keys()].some((key) => RISKY_PARAM.test(key)) || RISKY_PATH.test(url.pathname)) return { kind: "risky", host: url.hostname };
  return { kind: "page" };
}
