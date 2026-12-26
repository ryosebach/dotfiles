/**
 * Agents' text made safe to show: a note as plain text with the links in it, and a job's detail as
 * Markdown that Paseo's Markdown view draws. Agents write both, so nothing in them may load from the
 * network or open anything but a web page:
 *
 * - Only http and https links stay links. Every other way Markdown makes a link (inline links and
 *   images, reference definitions, autolinks, the addresses and e-mail addresses Paseo's Markdown
 *   finds by itself) is broken with an invisible zero-width space, which needs no knowledge of where
 *   the code blocks are. Paseo's Markdown draws no HTML.
 * - An image becomes a link to the image, which opens in the browser instead of loading.
 * - `#123` and `owner/repo#123`, GitHub's references to an issue or a pull request, become links,
 *   `#123` to the repository of the workspace's checkout when it is on GitHub, github.com or an
 *   enterprise's own host.
 *
 * This module imports nothing but the board's link rules, so that the tests can load it.
 */

import { issueUrl, repoBeside, webLink } from "../shared/links";

const ZWSP = "\u200b";

/** A piece of a note: text, or a link that opens `url`. */
export type NotePart = { text: string; url?: string };

/**
 * What a note links: an http(s) address, made of the characters an address may hold (so it ends at
 * Japanese text or a space); then `#123` or `owner/repo#123`, the names as long as GitHub allows.
 */
const NOTE_TOKENS =
  /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+|(?:([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100}))?#([1-9]\d{0,8})/g;

/** A character before `#123` that makes it part of something else: a word (`PR#1`), a path, `\#1`, `##1`, `&#123;`. */
const STUCK_BEFORE = /[A-Za-z0-9/\\#&]/;
/** The same before `owner/repo#123`, whose names may hold these characters too. */
const STUCK_BEFORE_REPO = /[A-Za-z0-9/\\#&_.-]/;
/** A character after a reference that makes it part of a word (`#1a`). */
const STUCK_AFTER = /[A-Za-z0-9]/;

/**
 * The address a reference at `at` in `text` links to, or null when it stays text: when it is stuck
 * to a word or a path, as on GitHub, or when it is a bare `#123` and the repository is not known.
 */
function referenceUrl(
  text: string,
  at: number,
  length: number,
  ref: { owner?: string; name?: string; number: string },
  repo: string | null,
): string | null {
  const before = text[at - 1] ?? "";
  const after = text[at + length] ?? "";
  if (STUCK_AFTER.test(after) || (ref.owner ? STUCK_BEFORE_REPO : STUCK_BEFORE).test(before)) return null;
  const target = ref.owner && ref.name ? repoBeside(repo, ref.owner, ref.name) : repo;
  return target ? issueUrl(target, ref.number) : null;
}

const count = (text: string, char: string) => text.split(char).length - 1;

/** An address without the punctuation that ends the sentence around it, or a closing bracket it did not open. */
function trimAddress(address: string): string {
  let end = address.length;
  while (end > 0) {
    const last = address[end - 1];
    if (".,;:!?'\"*".includes(last)) {
      end -= 1;
      continue;
    }
    if (last === ")" || last === "]") {
      const part = address.slice(0, end);
      if (count(part, last === ")" ? "(" : "[") < count(part, last)) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return address.slice(0, end);
}

/** A note split into text and the links in it: web addresses and references to GitHub. */
export function noteParts(note: string, repo: string | null): NotePart[] {
  const parts: NotePart[] = [];
  const push = (text: string, url: string | null) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (!url && last && !last.url) last.text += text;
    else parts.push(url ? { text, url } : { text });
  };
  const tokens = new RegExp(NOTE_TOKENS.source, "g");
  let at = 0;
  let match: RegExpExecArray | null;
  while ((match = tokens.exec(note))) {
    const [token, owner, name, number] = match;
    const text = number === undefined ? trimAddress(token) : token;
    const url =
      number === undefined ? webLink(text) : referenceUrl(note, match.index, token.length, { owner, name, number }, repo);
    push(note.slice(at, match.index), null);
    push(text, url);
    at = match.index + text.length;
    // A trimmed address leaves its last characters to be read again, as text.
    tokens.lastIndex = at;
  }
  push(note.slice(at), null);
  return parts;
}

/** A character a web address may hold in its path, for `WEB_ADDRESS`. */
const PATH_CHAR = "[A-Za-z0-9\\-_~/#%=&+:@]";

/**
 * A web address as far as Paseo's Markdown surely links it by itself (it uses linkify-it): a host of
 * ASCII labels, a port it accepts, and a path of the characters it takes anywhere, with `.` and `?`
 * only before another of them. Where an address goes on beyond this, the rest is read as text.
 */
const WEB_ADDRESS =
  "https?:\\/\\/[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*(?::[1-5]?\\d{1,4})?" +
  `(?:[/?#](?:${PATH_CHAR}|[.?](?=${PATH_CHAR}))*)?`;

/**
 * The tokens of a detail that matter to links, in the order a regex meets them: an inline link or
 * image, `[label](address "title")`, whose label holds no brackets; then a web address.
 */
const DETAIL_TOKENS = new RegExp(
  `(!?)\\[([^[\\]]*)\\]\\(\\s*(<[^<>\\n]*>|(?:[^\\s()<>]|\\([^\\s()<>]*\\))*)((?:\\s+(?:"[^"\\n]*"|'[^'\\n]*'|\\([^()\\n]*\\)))?\\s*)\\)|${WEB_ADDRESS}`,
  "g",
);

/**
 * Whether Paseo's Markdown links a web address that follows this character by itself: after a
 * space or punctuation, not after a letter, a digit or `_`.
 */
const startsAddress = (before: string | undefined) =>
  before === undefined || /[\s!"#%&'()*,\-./:;?@[\]{}<>、。「」『』（）【】〔〕《》〈〉・：；！？]/.test(before);

/**
 * Text in which no link may form: `](` and `]:` (inline links and images, and reference
 * definitions, without which `[text][label]` and `[label]` link nowhere), `<` before an address or
 * an e-mail address (autolinks), and what Paseo's Markdown links by itself besides web addresses:
 * `mailto:`, `ftp:`, `//host` and e-mail addresses. An e-mail address breaks before its `@`: after
 * it, the space would count as part of the domain. The rules look at the character before a match
 * without taking it, so that two matches in a row are both seen.
 */
function breakLinks(text: string): string {
  const after = (pattern: RegExp) => (value: string, at: number) => pattern.test(value[at - 1] ?? "");
  const afterWord = after(/[A-Za-z0-9]/);
  const afterSpace = after(/^$|\s/);
  const afterSlash = after(/[:/]/);
  return text
    .replace(/\]([(:])/g, `]${ZWSP}$1`)
    // No image may start: a kept link's `](` could close one opened before it, as in `![\[a](…)`.
    .replace(/!\[/g, `!${ZWSP}[`)
    .replace(/<(?=[A-Za-z][A-Za-z0-9+.-]{1,31}:|[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@)/g, `<${ZWSP}`)
    .replace(/(mailto|ftp):/gi, (match: string, scheme: string, at: number, value: string) =>
      afterWord(value, at) ? match : `${scheme}${ZWSP}:`,
    )
    .replace(/@/g, (match: string, at: number, value: string) => (afterSpace(value, at) ? match : `${ZWSP}@`))
    .replace(/\/\/(?=[^/\s])/g, (match: string, at: number, value: string) => (afterSlash(value, at) ? match : `/${ZWSP}/`));
}

/** Private-use characters that stand for a kept link or address while the rest is broken. */
const HOLD_START = "\ue000";
const HOLD_END = "\ue001";

/**
 * The detail with every link that does not lead to a web page broken, and images made links. The
 * links and addresses that stay are set aside first, and the rest of the text is broken as a
 * whole, so that a rule never misses a link for want of the character next to it.
 */
function safeLinks(markdown: string): string {
  const text = markdown.replace(/[\ue000\ue001]/g, "");
  const held: string[] = [];
  const hold = (value: string) => `${HOLD_START}${held.push(value) - 1}${HOLD_END}`;
  const rest = text.replace(
    DETAIL_TOKENS,
    (token: string, bang: string | undefined, label: string | undefined, address: string | undefined, title: string | undefined, at: number) => {
      if (label === undefined || address === undefined) return startsAddress(text[at - 1]) ? hold(token) : token;
      if (!webLink(address.startsWith("<") ? address.slice(1, -1) : address)) return token;
      // An image becomes a link to it: the `!` stays, as text.
      return hold(`${bang ? `!${ZWSP}` : ""}[${breakLinks(label)}](${address}${title ?? ""})`);
    },
  );
  return breakLinks(rest).replace(new RegExp(`${HOLD_START}(\\d+)${HOLD_END}`, "g"), (_, index: string) => held[Number(index)]);
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * A line of the detail that may be code, where `#123` stays text: in a fenced block, or four spaces
 * or a tab in and no list item. This only decides where references link, so a wrong guess shows a
 * link as Markdown or leaves a reference unlinked, and nothing worse.
 */
function codeLines(lines: readonly string[]): boolean[] {
  let fence: { char: string; size: number } | null = null;
  return lines.map((line) => {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.size) fence = null;
      return true;
    }
    const open = FENCE.exec(line);
    if (open) {
      fence = { char: open[1][0], size: open[1].length };
      return true;
    }
    return /^(?: {4}|\t)/.test(line) && !/^\s*(?:[-*+]|\d{1,9}[.)])\s/.test(line);
  });
}

/**
 * What a line holds, for `linkReferences`: inline code, a link, an autolink and a web address, each
 * passed over whole so that nothing in it changes; then a reference itself.
 */
const REFERENCE_TOKENS =
  /(`+)[^`]*?\1|!?\[(?:[^[\]]|\[[^[\]]*\])*\]\([^)]*\)|<[^<>]*>|https?:\/\/[^\s<>[\]]*|(?:([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100}))?#([1-9]\d{0,8})/g;

function linkReferences(line: string, repo: string | null): string {
  return line.replace(
    REFERENCE_TOKENS,
    (match: string, _ticks: string | undefined, owner: string | undefined, name: string | undefined, number: string | undefined, at: number) => {
      if (number === undefined) return match;
      const url = referenceUrl(line, at, match.length, { owner, name, number }, repo);
      if (!url) return match;
      // After `!`, the link would be an image.
      return `${line[at - 1] === "!" ? ZWSP : ""}[${match}](${url})`;
    },
  );
}

/**
 * A job's detail made ready for Paseo's Markdown view: links that do not lead to a web page broken,
 * images made links, and references to GitHub linked. `repo` is the repository a bare `#123` belongs
 * to, named as `githubRepoOf` names it; without it, `#123` stays text.
 */
export function cleanDetail(markdown: string, repo: string | null): string {
  const lines = safeLinks(markdown.replace(/\r\n?/g, "\n")).split("\n");
  const code = codeLines(lines);
  return lines.map((line, index) => (code[index] ? line : linkReferences(line, repo))).join("\n");
}
