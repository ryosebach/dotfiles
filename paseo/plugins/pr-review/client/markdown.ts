/**
 * GitHub Markdown made ready for Paseo's Markdown view, which draws Markdown but not the HTML that
 * GitHub allows in it.
 *
 * - HTML comments are dropped, as GitHub hides them. Pull request templates are full of them.
 * - Images become links. An image in a private repository loads only with a GitHub sign-in, which
 *   the app does not have, so a link that opens the browser works where an image would not.
 *   `markdownBlocks` takes the lines that hold nothing but images, such as a row of badges, apart,
 *   for the screen to draw them at their own size; an image among text stays a link.
 * - `<details>`, `<summary>`, `<br>`, `<a>` and plain formatting tags become Markdown or text.
 *
 * Code blocks and inline code stay as they are.
 *
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * A line of the text: in a code block, kept as it is, or outside one, with its HTML comments
 * dropped. A code block's opening line carries its info string (`opens`), its closing line `closes`.
 */
type Line = { code: boolean; line: string; opens?: string; closes?: boolean };

/** The lines of a text, telling code blocks apart and dropping HTML comments, which may span lines. */
function linesOf(text: string): Line[] {
  const out: Line[] = [];
  let fence: { char: string; size: number } | null = null;
  let inComment = false;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      const closes = close !== null && close[1][0] === fence.char && close[1].length >= fence.size;
      out.push({ code: true, line, ...(closes ? { closes } : {}) });
      if (closes) fence = null;
      continue;
    }
    let rest = line;
    if (inComment) {
      const end = rest.indexOf("-->");
      if (end < 0) continue;
      inComment = false;
      rest = rest.slice(end + 3);
      if (rest.trim() === "") continue;
    }
    const open = FENCE.exec(rest);
    if (open) {
      fence = { char: open[1][0], size: open[1].length };
      out.push({ code: true, line: rest, opens: rest.slice(rest.indexOf(open[1]) + open[1].length).trim() });
      continue;
    }
    const { kept, openComment } = dropComments(rest);
    inComment = openComment;
    // A line that held only a comment leaves no blank line behind.
    if (kept.trim() === "" && rest.trim() !== "") continue;
    out.push({ code: false, line: kept });
  }
  return out;
}

/** A line outside code blocks made into Markdown Paseo draws. */
const cleanLine = (line: string) => outsideInlineCode(line, (part) => convertHtml(part, isTableRow(line)));

const joined = (lines: readonly string[]) =>
  lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

export function cleanMarkdown(text: string): string {
  return joined(linesOf(text).map(({ code, line }) => (code ? line : cleanLine(line))));
}

/** An image on a line of its own: where it comes from, what it is, where it leads, and the size its tag asks for. */
export type ImageRef = { alt: string; src: string; href: string | null; width: number | null; height: number | null };

/**
 * Markdown to draw as it is, a line of images to draw at their own size, or GitHub's suggested
 * change (a `suggestion` code block): the lines it would put in place of the lines commented on.
 */
export type MarkdownBlock = { kind: "markdown"; text: string } | { kind: "images"; images: ImageRef[] } | { kind: "suggestion"; lines: string[] };

/**
 * The text as `cleanMarkdown` makes it, in blocks: a line that holds nothing but images (Markdown
 * images, images in links, `<img>` tags, and the `<p>`, `<br>` and spaces around them) becomes a
 * block of its own. Only a line at the start of a line counts, so an image in a list item, a quote,
 * a table or indented code stays where it is, as a link.
 */
export function markdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let lines: string[] = [];
  const flush = () => {
    const markdown = joined(lines);
    if (markdown) blocks.push({ kind: "markdown", text: markdown });
    lines = [];
  };
  // The lines of a suggested change being read, until its fence closes.
  let suggestion: string[] | null = null;
  for (const { code, line, opens, closes } of linesOf(text)) {
    if (suggestion) {
      if (closes) {
        flush();
        blocks.push({ kind: "suggestion", lines: suggestion });
        suggestion = null;
      } else suggestion.push(line);
      continue;
    }
    if (opens === "suggestion") {
      suggestion = [];
      continue;
    }
    const images = code ? null : imageLineOf(line);
    if (images) {
      flush();
      blocks.push({ kind: "images", images });
    } else lines.push(code ? line : cleanLine(line));
  }
  // A fence left open runs to the end of the text, as GitHub reads it.
  flush();
  if (suggestion) blocks.push({ kind: "suggestion", lines: suggestion });
  return blocks;
}

/** A size in pixels an `<img>` asks for; percentages and other units are left to the image. */
const pixels = (value: string | null): number | null => {
  const match = value === null ? null : /^\s*(\d{1,5})(?:px)?\s*$/i.exec(value);
  return match && Number(match[1]) > 0 ? Number(match[1]) : null;
};

function htmlImage(tag: string, href: string | null): ImageRef | null {
  const src = attribute(tag, "src");
  return src ? { alt: attribute(tag, "alt") ?? "", src, href, width: pixels(attribute(tag, "width")), height: pixels(attribute(tag, "height")) } : null;
}

const MARKDOWN_IMAGE = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/;
const LINKED_IMAGE = /^\[!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/;
const HTML_LINKED_IMAGE = /^<a\b[^>]*>\s*(<img\b[^>]*>)\s*<\/a>/i;
const HTML_IMAGE = /^<img\b[^>]*>/i;
/** What may stand around images on their line: spaces, line breaks and the tags that only lay them out. */
const AROUND_IMAGES = /^(?:<br\s*\/?>|&nbsp;|<\/?(?:p|div|center|picture)\b[^>]*>|<source\b[^>]*>)/i;

/** The images of a line that holds nothing else, or null. */
function imageLineOf(line: string): ImageRef[] | null {
  if (line.trim() === "" || /^\s/.test(line)) return null;
  const images: ImageRef[] = [];
  let rest = line.trim();
  while (rest !== "") {
    let match: RegExpExecArray | null;
    if ((match = LINKED_IMAGE.exec(rest))) images.push({ alt: match[1], src: match[2], href: match[3], width: null, height: null });
    else if ((match = MARKDOWN_IMAGE.exec(rest))) images.push({ alt: match[1], src: match[2], href: null, width: null, height: null });
    else if ((match = HTML_LINKED_IMAGE.exec(rest))) {
      const image = htmlImage(match[1], attribute(match[0], "href"));
      if (!image) return null;
      images.push(image);
    } else if ((match = HTML_IMAGE.exec(rest))) {
      const image = htmlImage(match[0], null);
      if (!image) return null;
      images.push(image);
    } else if (!(match = AROUND_IMAGES.exec(rest))) return null;
    rest = rest.slice(match[0].length).trimStart();
  }
  return images.length > 0 ? images : null;
}

/**
 * Hosts whose images the screen loads as it opens: badges. Loading an image tells its host that the
 * pull request was opened, so images from anywhere else stay links, opened on purpose.
 */
const BADGE_IMAGE = /^https:\/\/(?:img\.shields\.io|badgen\.net|flat\.badgen\.net)\//i;

export const loadsOnOpen = (src: string) => BADGE_IMAGE.test(src);

/** What an image is called where it stays a link. */
export const imageLabel = (alt: string) => (alt.trim() ? `画像: ${alt.trim()}` : "画像");

/** Removes `<!-- -->` from a line. A comment that does not end on the line hides what follows. */
function dropComments(line: string): { kept: string; openComment: boolean } {
  let kept = "";
  let rest = line;
  for (;;) {
    const start = rest.indexOf("<!--");
    if (start < 0) return { kept: kept + rest, openComment: false };
    kept += rest.slice(0, start);
    const end = rest.indexOf("-->", start + 4);
    if (end < 0) return { kept, openComment: true };
    rest = rest.slice(end + 3);
  }
}

function isTableRow(line: string): boolean {
  return line.trimStart().startsWith("|");
}

/** Applies `change` to the parts of a line outside inline code spans. */
function outsideInlineCode(line: string, change: (part: string) => string): string {
  let result = "";
  let index = 0;
  const span = /(`+)[^`]*?\1/g;
  for (let match = span.exec(line); match; match = span.exec(line)) {
    result += change(line.slice(index, match.index)) + match[0];
    index = match.index + match[0].length;
  }
  return result + change(line.slice(index));
}

const attribute = (tag: string, name: string): string | null => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? null) : null;
};

const imageLink = (alt: string, url: string) => `[${imageLabel(alt)}](${url})`;

function convertHtml(part: string, tableRow: boolean): string {
  return (
    part
      // An image inside a link, such as a badge, becomes one link to where the badge points.
      .replace(/\[!\[([^\]]*)\]\(([^)\s]+)[^)]*\)\]\(([^)\s]+)[^)]*\)/g, (_, alt: string, _image: string, link: string) => imageLink(alt, link))
      .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_, alt: string, url: string) => imageLink(alt, url))
      .replace(/<img\b[^>]*>/gi, (tag) => {
        const src = attribute(tag, "src");
        return src ? imageLink(attribute(tag, "alt") ?? "", src) : "";
      })
      .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (tag, inner: string) => {
        const href = attribute(tag, "href");
        const label = inner.trim() || href || "";
        return href ? `[${label}](${href})` : label;
      })
      .replace(/<summary\b[^>]*>([\s\S]*?)<\/summary>/gi, (_, inner: string) => (inner.trim() ? `**${inner.trim()}**` : ""))
      // In a table a line break would end the row, so it becomes a space there.
      .replace(/<br\s*\/?>/gi, tableRow ? " " : "  \n")
      .replace(/<\/?(?:details|summary|p|div|span|sub|sup|kbd|b|strong|i|em|ins|small|center|picture)\b[^>]*>/gi, "")
      .replace(/<source\b[^>]*>/gi, "")
  );
}
