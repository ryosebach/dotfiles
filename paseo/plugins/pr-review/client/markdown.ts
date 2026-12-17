/**
 * GitHub Markdown made ready for Paseo's Markdown view, which draws Markdown but not the HTML that
 * GitHub allows in it.
 *
 * - HTML comments are dropped, as GitHub hides them. Pull request templates are full of them.
 * - Images become links. An image in a private repository loads only with a GitHub sign-in, which
 *   the app does not have, so a link that opens the browser works where an image would not.
 * - `<details>`, `<summary>`, `<br>`, `<a>` and plain formatting tags become Markdown or text.
 *
 * Code blocks and inline code stay as they are.
 *
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function cleanMarkdown(text: string): string {
  const out: string[] = [];
  let fence: { char: string; size: number } | null = null;
  let inComment = false;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (fence) {
      out.push(line);
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.size) fence = null;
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
      out.push(rest);
      continue;
    }
    const { kept, openComment } = dropComments(rest);
    inComment = openComment;
    // A line that held only a comment leaves no blank line behind.
    if (kept.trim() === "" && rest.trim() !== "") continue;
    out.push(outsideInlineCode(kept, (part) => convertHtml(part, isTableRow(kept))));
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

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

const imageLink = (alt: string, url: string) => `[${alt.trim() ? `画像: ${alt.trim()}` : "画像"}](${url})`;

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
