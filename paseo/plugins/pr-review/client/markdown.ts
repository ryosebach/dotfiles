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
 * - `#123` and `owner/repo#123`, GitHub's references to an issue or a pull request, become links to
 *   it, and a commit's hash, such as `00e13f7b40`, a link to the commit, when the text is given the
 *   repository they belong to (`linkReferences`).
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

/**
 * A line outside code blocks made into Markdown Paseo draws. Given `repo` (its name), its
 * references to issues and pull requests become links, unless the line may be indented code.
 */
function cleanLine(line: string, repo: string | null): string {
  const converted = outsideInlineCode(line, (part) => convertHtml(part, isTableRow(line)));
  return repo && !mayBeIndentedCode(line) ? linkReferences(converted, repo) : converted;
}

const joined = (lines: readonly string[]) =>
  lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/**
 * `repo` is the repository a bare `#123` in the text belongs to: `owner/name`, or `host/owner/name`
 * for one that is not on github.com. Without it, `#123` stays text.
 */
export function cleanMarkdown(text: string, repo: string | null = null): string {
  return joined(linesOf(text).map(({ code, line }) => (code ? line : cleanLine(line, repo))));
}

/** An image on a line of its own: where it comes from, what it is, where it leads, and the size its tag asks for. */
export type ImageRef = { alt: string; src: string; href: string | null; width: number | null; height: number | null };

/** What a table cell holds, in order: Markdown, and lines of nothing but images, apart where `<br>` breaks it. */
export type CellPart = { kind: "markdown"; text: string } | { kind: "images"; images: ImageRef[] };

/** How a table's column is aligned, as its line of dashes says (`:--`, `:-:`, `--:`); null for no say. */
export type ColumnAlign = "left" | "center" | "right" | null;

/**
 * Markdown to draw as it is, a line of images to draw at their own size, GitHub's suggested
 * change (a `suggestion` code block): the lines it would put in place of the lines commented on,
 * or a table with images in it, whose cells are drawn one by one so that the images show.
 */
export type MarkdownBlock =
  | { kind: "markdown"; text: string }
  | { kind: "images"; images: ImageRef[] }
  | { kind: "suggestion"; lines: string[] }
  | { kind: "table"; align: ColumnAlign[]; header: CellPart[][]; rows: CellPart[][][] };

/**
 * The text as `cleanMarkdown` makes it, in blocks: a line that holds nothing but images (Markdown
 * images, images in links, `<img>` tags, and the `<p>`, `<br>` and spaces around them) becomes a
 * block of its own. Only a line at the start of a line counts, so an image in a list item, a quote
 * or indented code stays where it is, as a link. A table with an image in a cell becomes a block of
 * its own too (`imageTableAt`); a table without stays Markdown. `repo` is as for `cleanMarkdown`.
 */
export function markdownBlocks(text: string, repo: string | null = null): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let lines: string[] = [];
  const flush = () => {
    const markdown = joined(lines);
    if (markdown) blocks.push({ kind: "markdown", text: markdown });
    lines = [];
  };
  // The lines of a suggested change being read, until its fence closes.
  let suggestion: string[] | null = null;
  const all = linesOf(text);
  for (let at = 0; at < all.length; at += 1) {
    const { code, line, opens, closes } = all[at];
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
    const table = code ? null : imageTableAt(all, at, repo);
    if (table) {
      flush();
      blocks.push(table.block);
      at = table.end - 1;
      continue;
    }
    const images = code ? null : imageLineOf(line);
    if (images) {
      flush();
      blocks.push({ kind: "images", images });
    } else lines.push(code ? line : cleanLine(line, repo));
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

/** A line that may be a row of a table: one with a `|`, and no indented code. GitHub needs no pipe at either end. */
const isTableLine = (line: string) => line.includes("|") && line.trim() !== "" && !/^(?: {4}|\t)/.test(line);

/**
 * The cells of a table row, each trimmed. A row is split at each `|` but an escaped one (`\|`),
 * which stays in its cell as a `|`, in inline code too, as GitHub reads a table. The pipes at
 * either end of the row make no cells.
 */
function cellsOf(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let at = 0; at < row.length; at += 1) {
    if (row[at] === "\\" && row[at + 1] === "|") {
      cell += "|";
      at += 1;
    } else if (row[at] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += row[at];
  }
  cells.push(cell.trim());
  return cells;
}

/** How a cell of a table's line of dashes aligns its column; undefined for a cell that is no dashes. */
function alignOf(cell: string): ColumnAlign | undefined {
  if (!/^:?-+:?$/.test(cell)) return undefined;
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  return left && right ? "center" : left ? "left" : right ? "right" : null;
}

/**
 * A table cell's parts. The cell, or a piece of it between `<br>`s, that holds nothing but images
 * becomes images; the rest is Markdown, made as `cleanMarkdown` makes a line, with pieces next to
 * each other joined by line breaks.
 */
function cellOf(text: string, repo: string | null): CellPart[] {
  const whole = imageLineOf(text);
  if (whole) return [{ kind: "images", images: whole }];
  const parts: CellPart[] = [];
  for (const piece of text.split(/<br\s*\/?>/i)) {
    const trimmed = piece.trim();
    if (!trimmed) continue;
    const images = imageLineOf(trimmed);
    const last = parts[parts.length - 1];
    if (images) parts.push({ kind: "images", images });
    else if (last?.kind === "markdown") last.text += `  \n${cleanLine(trimmed, repo)}`;
    else parts.push({ kind: "markdown", text: cleanLine(trimmed, repo) });
  }
  return parts;
}

/**
 * The table that starts at line `at`, when a cell of it holds an image, and the line after its last
 * row. A table is a row of headings, a line of dashes with as many cells, and the rows that follow,
 * up to a blank line or a line with no `|`. A row with fewer cells gets empty ones, and one with
 * more loses the rest, as on GitHub. Null when no table starts there, or none of its cells holds an
 * image: Paseo draws that table as Markdown.
 */
function imageTableAt(lines: readonly Line[], at: number, repo: string | null): { block: MarkdownBlock; end: number } | null {
  const head = lines[at];
  const dashes = lines[at + 1];
  if (!dashes || head.code || dashes.code || !isTableLine(head.line) || !isTableLine(dashes.line)) return null;
  const headings = cellsOf(head.line);
  const align = cellsOf(dashes.line).map(alignOf);
  if (align.length !== headings.length || align.some((value) => value === undefined)) return null;
  let end = at + 2;
  while (end < lines.length && !lines[end].code && isTableLine(lines[end].line)) end += 1;
  const row = (cells: readonly string[]) => headings.map((_, column) => cellOf(cells[column] ?? "", repo));
  const header = row(headings);
  const rows = lines.slice(at + 2, end).map(({ line }) => row(cellsOf(line)));
  const hasImage = [header, ...rows].some((cells) => cells.some((parts) => parts.some((part) => part.kind === "images")));
  return hasImage ? { block: { kind: "table", align: align as ColumnAlign[], header, rows }, end } : null;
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

/**
 * A line that may be indented code: four spaces or a tab in, and no list item. Its `#123` stays
 * text, as a link would show as Markdown there. A nested list item is as far in and gets its links.
 */
const mayBeIndentedCode = (line: string) => /^(?: {4}|\t)/.test(line) && !/^\s*(?:[-*+]|\d{1,9}[.)])\s/.test(line);

/**
 * What a line holds, for `linkReferences`: inline code, a link or an image, an autolink or an HTML
 * tag, and an address, each passed over whole so that nothing in it changes; then a reference
 * itself, `#123` or `owner/repo#123`, and last, what may be a commit's hash, as GitHub writes one:
 * 7 to 40 of 0-9 and a-f. The names are as long as GitHub allows (39 and 100), which also keeps a
 * long run of letters quick to pass over.
 */
const REFERENCE_TOKENS =
  /(`+)[^`]*?\1|!?\[(?:[^[\]]|\[[^[\]]*\])*\]\([^)]*\)|<[A-Za-z/][^<>]*>|(?:https?:\/\/|www\.)[^\s<]*|(?:([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]{1,100}))?#([1-9]\d{0,8})|([0-9a-f]{7,40})/g;

/**
 * A character next to a commit's hash that makes it part of something else: a word, a path, a
 * UUID (`-`), a color or an anchor (`#`), a fork's `user@hash`, a version (`.`).
 */
const STUCK_BEFORE_COMMIT = /[A-Za-z0-9_@/#.\\-]/;
const STUCK_AFTER_COMMIT = /[A-Za-z0-9_@/-]/;

/**
 * Whether hex is likely a commit's hash: it has a letter and a digit, unlike a long number such as
 * a date (`20261222`) or a word such as `defaced`. GitHub links a hash only for a commit it has;
 * the screen cannot ask, and this keeps the guesses few.
 */
const mixesLettersAndDigits = (hex: string) => /[a-f]/.test(hex) && /\d/.test(hex);

/**
 * A character before `#123` that makes it part of something else: a word (`PR#1`), a path, `\#1`,
 * `##1`, or a character reference (`&#123;`).
 */
const STUCK_BEFORE = /[A-Za-z0-9/\\#&]/;
/** The same before `owner/repo#123`, whose names may hold these characters too. */
const STUCK_BEFORE_REPO = /[A-Za-z0-9/\\#&_.-]/;
/** A character after a reference that makes it part of a word (`#1a`). */
const STUCK_AFTER = /[A-Za-z0-9]/;

/**
 * `#123`, a reference to an issue or a pull request of `repo`, and `owner/repo#123`, one in another
 * repository of its host, made links to the issue's page, as GitHub links them. GitHub opens a
 * pull request at its issue's address too, so a reference links without asking which it is. A
 * commit's hash, such as `00e13f7b40`, links to the commit in `repo`; GitHub opens one by a short
 * hash too. A reference stuck to a word or a path stays text, as on GitHub, and so does anything in
 * inline code, a link or an address.
 */
function linkReferences(line: string, repo: string): string {
  const names = repo.split("/");
  const site = `https://${names.length === 3 ? names[0] : "github.com"}`;
  const own = names.slice(-2).join("/");
  return line.replace(
    REFERENCE_TOKENS,
    (
      match: string,
      _ticks: string | undefined,
      owner: string | undefined,
      name: string | undefined,
      number: string | undefined,
      commit: string | undefined,
      at: number,
    ) => {
      const before = line[at - 1] ?? "";
      const after = line[at + match.length] ?? "";
      if (commit !== undefined) {
        if (!mixesLettersAndDigits(commit) || STUCK_BEFORE_COMMIT.test(before) || STUCK_AFTER_COMMIT.test(after)) return match;
        return `[${commit}](${site}/${own}/commit/${commit})`;
      }
      if (number === undefined) return match;
      if (STUCK_AFTER.test(after) || (owner ? STUCK_BEFORE_REPO : STUCK_BEFORE).test(before)) return match;
      return `[${match}](${site}/${owner ? `${owner}/${name}` : own}/issues/${number})`;
    },
  );
}
