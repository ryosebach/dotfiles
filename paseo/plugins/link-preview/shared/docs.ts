/**
 * Links to Paseo's docs, and what a card shows of the page or section one points at.
 *
 * Every docs page has a Markdown copy at its address with `.md` added. A link to a section ends in
 * `#` and the section's anchor: the one a heading sets with `{#id}` after its text, or else its text
 * made into a slug, as the docs site does.
 *
 * This module has no imports, so that it can run outside the Paseo bundle as well.
 */

export const DOCS_ORIGIN = "https://paseo.sh";

/** A docs page, by what follows `/docs` in its address (`plugins/reference`; empty for the start page), and the section linked. */
export type DocsLink = { path: string; anchor: string | null };

const DOCS_LINK = /^https:\/\/paseo\.sh\/docs((?:\/[A-Za-z0-9][A-Za-z0-9_-]*)*)(?:\.md|\/)?(?:\?[^#\s]*)?(?:#(\S*))?$/;

/** The docs page a link points at, with the section's anchor if it has one; null for any other link. */
export function docsLinkOf(href: string): DocsLink | null {
  const match = DOCS_LINK.exec(href.trim());
  if (!match) return null;
  const raw = match[2] ?? "";
  let anchor: string | null = null;
  if (raw !== "") {
    try {
      anchor = decodeURIComponent(raw);
    } catch {
      anchor = raw;
    }
  }
  return { path: (match[1] ?? "").replace(/^\//, ""), anchor };
}

/** The page in the browser, at the section linked. */
export const docsPageUrl = ({ path, anchor }: DocsLink) => `${DOCS_ORIGIN}/docs${path ? `/${path}` : ""}${anchor ? `#${encodeURIComponent(anchor)}` : ""}`;

/** The page's Markdown copy. */
export const docsMarkdownUrl = (path: string) => `${DOCS_ORIGIN}/docs${path ? `/${path}` : ""}.md`;

/** A heading's anchor, as the docs site makes it of the heading's text. */
export function slugOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

/** Prose made plain: links and images become their text, and emphasis and tags go. */
const plainProse = (text: string) =>
  text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, "$1$2")
    .replace(/<\/?[A-Za-z][^>]*>/g, "");

/**
 * Markdown made plain for a card, and its whitespace collapsed. `code` spans stay as they are, with
 * their backticks, for the card to set them apart: what is in them is never taken for Markdown.
 */
export function plainOf(text: string): string {
  return text
    .split("`")
    .map((part, index) => (index % 2 === 1 ? part : plainProse(part)))
    .join("`")
    .replace(/\s+/g, " ")
    .trim();
}

type Heading = { level: number; text: string; id: string; line: number };

const FENCE = /^\s*(```|~~~)/;

/** The headings of a page, outside code blocks, each with its anchor. */
function headingsOf(lines: readonly string[]): Heading[] {
  const headings: Heading[] = [];
  let fenced = false;
  for (const [line, content] of lines.entries()) {
    if (FENCE.test(content)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const match = /^(#{1,6})\s+(.*?)\s*$/.exec(content);
    if (!match) continue;
    const explicit = /\s*\{#([^}\s]+)\}$/.exec(match[2]);
    const text = plainOf(explicit ? match[2].slice(0, explicit.index) : match[2]).replace(/`/g, "");
    headings.push({ level: match[1].length, text, id: explicit ? explicit[1] : slugOf(text), line });
  }
  return headings;
}

/** The longest excerpt a card shows. */
export const MAX_EXCERPT = 280;

/** The first block of prose in `lines`: a paragraph, or a list with its items marked. */
export function excerptOf(lines: readonly string[]): string {
  const block: string[] = [];
  let fenced = false;
  for (const content of lines) {
    if (FENCE.test(content)) {
      fenced = !fenced;
      if (block.length > 0) break;
      continue;
    }
    if (fenced) continue;
    const trimmed = content.trim();
    // Blank lines, headings, tables, HTML and callout markers end a block, or come before one.
    if (trimmed === "" || /^#{1,6}\s/.test(trimmed) || trimmed.startsWith("|") || /^<\/?[A-Za-z]/.test(trimmed) || /^>\s*\[!/.test(trimmed)) {
      if (block.length > 0) break;
      continue;
    }
    block.push(trimmed.replace(/^>\s?/, "").replace(/^(?:[-*+]|\d+\.)\s+/, "• "));
  }
  const text = plainOf(block.join(" "));
  return text.length > MAX_EXCERPT ? `${text.slice(0, MAX_EXCERPT - 1).trimEnd()}…` : text;
}

/**
 * What a card shows of a page: its title, if it has one, the section an anchor points at, and the start of it.
 * `missing` is the anchor when no heading has it, and the start of the page is shown instead.
 */
export type DocsSection = { title: string | null; section: string | null; missing: string | null; excerpt: string };

/**
 * The page's title, and the heading and first paragraph of the section `anchor` points at. Without
 * an anchor, or with one no heading has, the first paragraph of the page instead. A section that
 * opens with a smaller heading gives the first paragraph under it.
 */
export function sectionOf(markdown: string, anchor: string | null): DocsSection {
  const lines = markdown.split(/\r?\n/);
  const headings = headingsOf(lines);
  const top = headings.find((heading) => heading.level === 1) ?? null;
  const wanted = anchor ? (headings.find((heading) => heading.id === anchor) ?? headings.find((heading) => heading.id === slugOf(anchor)) ?? null) : null;
  const start = wanted ?? top;
  const end = start ? headings.find((heading) => heading.line > start.line && heading.level <= start.level) : undefined;
  return {
    title: top?.text ?? null,
    section: wanted && wanted !== top ? wanted.text : null,
    missing: anchor && !wanted ? anchor : null,
    excerpt: excerptOf(lines.slice(start ? start.line + 1 : 0, end ? end.line : lines.length)),
  };
}
