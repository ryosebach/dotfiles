/**
 * What a card shows of any web page: its title, description and site name, read from the head of
 * its HTML, as sites write them for link previews (Open Graph and the like).
 *
 * This module has no imports, so that it can run outside the Paseo bundle as well.
 */

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 300;
const MAX_SITE = 80;

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", middot: "·", laquo: "«", raquo: "»", copy: "©", reg: "®", trade: "™" };

/** HTML character references made into the characters they stand for. Unknown ones stay as written. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[name.toLowerCase()] ?? whole;
  });
}

/**
 * The character set a page is written in: from its Content-Type, else from a `<meta>` in its first
 * bytes, else UTF-8. `head` is the start of the page read as Latin-1.
 */
export function charsetOf(contentType: string, head: string): string {
  const fromHeader = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1];
  if (fromHeader) return fromHeader.toLowerCase();
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1];
  return fromMeta ? fromMeta.toLowerCase() : "utf-8";
}

/** The page's bytes as text, in the character set it says it uses; UTF-8 when that cannot be read. */
export function htmlOf(body: Uint8Array, contentType: string): string {
  let head = "";
  for (let index = 0; index < Math.min(body.length, 4096); index += 1) head += String.fromCharCode(body[index]);
  const charset = charsetOf(contentType, head);
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

/** The attributes of one tag, by lowercased name. */
function attributesOf(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of tag.matchAll(/([^\s=<>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/g)) {
    attributes.set(match[1].toLowerCase(), match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attributes;
}

/** Text from a page made fit for a card: references decoded, whitespace collapsed, cut at `max`. */
function cleaned(text: string | undefined, max: number): string | null {
  if (!text) return null;
  const plain = decodeEntities(text).replace(/\s+/g, " ").trim();
  if (plain === "") return null;
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

export type PageMeta = { title: string | null; description: string | null; siteName: string | null };

/**
 * The title, description and site name a page gives for previews of it, from its head: Open Graph
 * first, then Twitter's, then the plain title and description.
 */
export function pageMetaOf(html: string): PageMeta {
  const end = html.search(/<\/head\s*>/i);
  const head = end >= 0 ? html.slice(0, end) : html.slice(0, 200_000);
  const meta = new Map<string, string>();
  for (const match of head.matchAll(/<meta\b[^>]*>/gi)) {
    const attributes = attributesOf(match[0]);
    const key = (attributes.get("property") ?? attributes.get("name") ?? "").toLowerCase();
    const content = attributes.get("content");
    if (key && content !== undefined && !meta.has(key)) meta.set(key, content);
  }
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1];
  return {
    title: cleaned(meta.get("og:title") ?? meta.get("twitter:title") ?? title, MAX_TITLE),
    description: cleaned(meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description"), MAX_DESCRIPTION),
    siteName: cleaned(meta.get("og:site_name") ?? meta.get("application-name"), MAX_SITE),
  };
}
