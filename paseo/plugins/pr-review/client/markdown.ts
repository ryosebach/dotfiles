/**
 * GitHub Markdown made ready for Paseo's Markdown view, which draws Markdown but not the HTML that
 * GitHub allows in it.
 *
 * - HTML comments are dropped, as GitHub hides them. Pull request templates are full of them.
 * - Images become links. An image in a private repository loads only with a GitHub sign-in, which
 *   the app does not have, so a link that opens the browser works where an image would not.
 * - `<details>`, `<summary>`, `<br>`, `<a>` and plain formatting tags become Markdown or text.
 * - Mermaid diagrams that Paseo would show as code are rewritten so that it draws them (see
 *   `adaptMermaid`).
 *
 * Other code blocks and inline code stay as they are, in blockquotes and list items too.
 *
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

/** A code fence, after the `>` of the blockquotes and the indentation of the list items it is in. */
const FENCE = /^((?:[ \t]*>)*[ \t]*)(`{3,}|~{3,})/;

export function cleanMarkdown(text: string): string {
  const out: string[] = [];
  // `prefix` is what comes before the opening fence; `body` is where the lines of the block start in `out`.
  let fence: { char: string; size: number; prefix: string; mermaid: boolean; body: number } | null = null;
  let inComment = false;
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    // A block in a blockquote ends with the quote, at the first line with fewer `>`.
    if (fence && quoteDepth(line) < quoteDepth(fence.prefix)) {
      if (fence.mermaid) adaptMermaidLines(out, fence.body, fence.prefix);
      fence = null;
    }
    if (fence) {
      const close = FENCE.exec(line);
      if (
        close &&
        close[2][0] === fence.char &&
        close[2].length >= fence.size &&
        line.slice(close[0].length).trim() === "" &&
        closesAt(close[1], fence.prefix)
      ) {
        if (fence.mermaid) adaptMermaidLines(out, fence.body, fence.prefix);
        fence = null;
      }
      out.push(line);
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
      out.push(rest);
      const mermaid = /^mermaid(?:\s|$)/i.test(rest.slice(open[0].length).trim());
      fence = { char: open[2][0], size: open[2].length, prefix: open[1], mermaid, body: out.length };
      continue;
    }
    const { kept, openComment } = dropComments(rest);
    inComment = openComment;
    // A line that held only a comment leaves no blank line behind.
    if (kept.trim() === "" && rest.trim() !== "") continue;
    out.push(outsideInlineCode(kept, (part) => convertHtml(part, isTableRow(kept))));
  }
  // A block that is never closed runs to the end of the text.
  if (fence?.mermaid) adaptMermaidLines(out, fence.body, fence.prefix);
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** How many blockquotes a line is in, by the `>` at its start. */
function quoteDepth(line: string): number {
  return (/^(?:[ \t]*>)*/.exec(line)?.[0] ?? "").split(">").length - 1;
}

/**
 * Whether a fence after `prefix` can close a block that opened after `opening`: in as many
 * blockquotes, and indented no more than three columns further, as CommonMark has it.
 */
function closesAt(prefix: string, opening: string): boolean {
  const indent = (text: string) => text.slice(text.lastIndexOf(">") + 1).replace(/\t/g, "    ").length;
  return quoteDepth(prefix) === quoteDepth(opening) && indent(prefix) <= indent(opening) + 3;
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

/**
 * The check that Paseo 0.21.5 runs before it draws a Mermaid diagram. When it matches, Paseo shows
 * the code instead: it refuses `@{`, CSS, character references and HTML tags other than `<br>` and
 * `<i>`, and looks again with escapes decoded and quotes removed. This is a copy; when Paseo
 * changes its check, this has to follow.
 */
const REFUSED = /@\s*\{|url\s*\(|@import\b|themeCSS|&#|<(?!\/?(?:br|i)\s*\/?>)[a-z!/]/i;

function refusedByPaseo(source: string): boolean {
  if (REFUSED.test(source)) return true;
  try {
    return REFUSED.test(
      source
        .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
        .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
        .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
        .replace(/["'`\\]/g, ""),
    );
  } catch {
    return true;
  }
}

/**
 * Rewrites the Mermaid source in `lines`, from `start` to the end, in place. In a blockquote each
 * line carries the quote's `>`, which Mermaid never sees: it comes off for the rewrite and goes back
 * on after it. Indentation can stay, as Mermaid skips it.
 */
function adaptMermaidLines(lines: string[], start: number, prefix: string): void {
  const depth = quoteDepth(prefix);
  const marker = new RegExp(`^(?:[ \\t]*>){${depth}}${depth > 0 ? " ?" : ""}`);
  const source = lines
    .slice(start)
    .map((line) => line.replace(marker, ""))
    .join("\n");
  const adapted = adaptMermaid(source);
  if (adapted === source) return;
  const quote = /^(?:[ \t]*>)*/.exec(prefix)?.[0] ?? "";
  const quoted = adapted.split("\n").map((line) => (depth === 0 || line === "" ? quote + line : `${quote} ${line}`));
  lines.splice(start, lines.length - start, ...quoted);
}

/**
 * A Mermaid diagram that Paseo would refuse, rewritten into Mermaid that it lets through. Paseo
 * bundles Mermaid 11.16, which reads all of the syntax below; only Paseo's check stands in the way.
 *
 * - Sequence diagrams: `participant DB@{ "type": "database" }` becomes `participant DB`. The
 *   participant is drawn as a plain box, but an actor stays an actor and an alias becomes `as`.
 * - Flowcharts: `A@{ shape: diamond, label: "Ready?" }` becomes `A{"Ready?"}`, in the older syntax
 *   for the shapes that have one and as a box for the rest. Without a label only the shape goes,
 *   so that a label given elsewhere stays. `e1@{ animate: true }` on an edge goes; the edge is
 *   drawn without the animation.
 * - Kanban boards: cards lose their `@{ ... }`, with the ticket, the assignee and the priority.
 * - Class diagrams: `<<interface>>` becomes `<< interface >>`, which Mermaid reads the same and
 *   Paseo does not take for an HTML tag. Inside a class body the annotation then shows a space on
 *   each side, as `« interface »`.
 * - State diagrams: `<<choice>>`, `<<fork>>` and `<<join>>` become `[[choice]]`, `[[fork]]` and
 *   `[[join]]`, which Mermaid reads the same.
 *
 * A rewrite either drops what Paseo refuses or swaps it for syntax that Mermaid reads the same; it
 * never escapes text to get it past the check. Other diagram types are left alone, since a
 * rewrite that Mermaid fails to read would show on the screen. The source stays as it is when
 * Paseo draws it already, and when the rewrite is still refused (an HTML tag in a label, say), so
 * that the code on the screen is the author's.
 */
function adaptMermaid(source: string): string {
  if (!refusedByPaseo(source)) return source;
  const adapted = ADAPTERS.get(diagramType(source))?.(source) ?? source;
  return refusedByPaseo(adapted) ? source : adapted;
}

const ADAPTERS = new Map<string, (source: string) => string>([
  ["sequenceDiagram", adaptParticipants],
  ["flowchart", adaptNodes],
  ["graph", adaptNodes],
  ["kanban", (source) => replaceData(source, (id) => id)],
  ["classDiagram", adaptAnnotations],
  ["classDiagram-v2", adaptAnnotations],
  ["stateDiagram", adaptStates],
  ["stateDiagram-v2", adaptStates],
]);

/** The keyword that names the diagram type: the first word after front matter, directives and comments. */
function diagramType(source: string): string {
  const text = source.replace(/^\s*---\n[\s\S]*?\n[ \t]*---[^\S\n]*\n/, "").replace(/%%\{[\s\S]*?\}%%/g, "");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed !== "" && !trimmed.startsWith("%%")) return /^[\w-]+/.exec(trimmed)?.[0] ?? "";
  }
  return "";
}

/** `participant DB@{ ... }` and `actor User@{ ... }` that start a statement, with `as` after them or not. */
function adaptParticipants(source: string): string {
  return source.replace(
    /(^|;)([^\S\n]*(?:create\s+)?)(participant|actor)(\s+)([^\s@]+)@\{([^}]*)\}(\s+as\s)?/gim,
    (_, start: string, lead: string, keyword: string, space: string, id: string, data: string, as: string | undefined) => {
      const type = dataValue(data, "type");
      const word = type === undefined ? keyword : type === "actor" ? "actor" : "participant";
      // Mermaid shows the alias only when no `as` follows. After `as`, a `;` would end the statement
      // and a `#` start a comment, so an alias with either is left out.
      const alias = dataValue(data, "alias");
      const named = alias === undefined || /[;#]/.test(alias) ? "" : ` as ${alias}`;
      return `${start}${lead}${word}${space}${id}${as ?? named}`;
    },
  );
}

/** The older flowchart syntax of each shape that has one, under all of Mermaid's names for it. */
const SHAPES = new Map(
  (
    [
      ["rect proc process rectangle", "[", "]"],
      ["rounded event", "(", ")"],
      ["stadium terminal pill", "([", "])"],
      ["fr-rect subprocess subproc framed-rectangle subroutine", "[[", "]]"],
      ["cyl db database cylinder", "[(", ")]"],
      ["circle circ", "((", "))"],
      ["dbl-circ double-circle", "(((", ")))"],
      ["diam decision diamond question", "{", "}"],
      ["hex hexagon prepare", "{{", "}}"],
      ["lean-r lean-right in-out", "[/", "/]"],
      ["lean-l lean-left out-in", "[\\", "\\]"],
      ["trap-b priority trapezoid-bottom trapezoid", "[/", "\\]"],
      ["trap-t manual trapezoid-top inv-trapezoid", "[\\", "/]"],
      ["odd", ">", "]"],
    ] as const
  ).flatMap(([names, open, close]) => names.split(" ").map((name) => [name, [open, close]] as const)),
);

function adaptNodes(source: string): string {
  // `A e1@--> B` names its edge `e1`, as Mermaid reads it; `e1@{ ... }` then sets how the edge moves.
  const edges = new Set(Array.from(source.matchAll(/([^\s"[\](){}|@]+)@(?=[^{"])/g), (match) => match[1]));
  return replaceData(source, (id, data) => {
    if (edges.has(id)) return "";
    const label = dataValue(data, "label");
    // An id right before `@{` is needed for the older syntax; `A["x"]@{ ... }` keeps `A["x"]`.
    if (id === "" || label === undefined) return id;
    const [open, close] = SHAPES.get(dataValue(data, "shape") ?? "") ?? ["[", "]"];
    return `${id}${open}"${label.replace(/"/g, "#quot;")}"${close}`;
  });
}

/**
 * Puts what `replace` returns in place of each `id@{ ... }`, id included. Data follows an id or the
 * closing bracket of a node; `@{` in the text of a node or an edge, quoted or not, is text and
 * stays. Quoted text inside the braces may hold `}`, as Mermaid reads it.
 */
function replaceData(source: string, replace: (id: string, data: string) => string): string {
  let out = "";
  let from = 0;
  let quoted = false;
  let depth = 0; // inside the brackets around a node's text
  let piped = false; // inside an edge's `|text|`
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (depth === 0 && !piped && source.startsWith("@{", index)) {
      const id = /[^\s"[\](){}|&;]*$/.exec(source.slice(from, index))?.[0] ?? "";
      if (id === "" && !"])}".includes(source[index - 1] ?? " ")) continue;
      let end = index + 2;
      for (let inString = false; end < source.length && (inString || source[end] !== "}"); end += 1) {
        if (source[end] === '"') inString = !inString;
      }
      if (end === source.length) break;
      out += source.slice(from, index - id.length) + replace(id, source.slice(index + 2, end));
      from = end + 1;
      index = end;
    } else if (char === "|" && depth === 0) piped = !piped;
    else if ("[({".includes(char)) depth += 1;
    else if ("])}".includes(char)) depth = Math.max(0, depth - 1);
  }
  return out + source.slice(from);
}

/**
 * A value from the YAML inside `@{ ... }`, quoted or not; enough for the keys read here. On one
 * line the braces hold a flow mapping, where a comma ends a value.
 */
function dataValue(data: string, key: string): string | undefined {
  const plain = data.includes("\n") ? "[^\\n]*" : "[^,\\n]*";
  const match = new RegExp(`(?:^|[\\s,])["']?${key}["']?\\s*:[ \\t]*(?:"((?:[^"\\\\]|\\\\.)*)"|'((?:[^']|'')*)'|(${plain}))`).exec(data);
  if (!match) return undefined;
  const value = match[1]?.replace(/\\(["\\])/g, "$1") ?? match[2]?.replace(/''/g, "'") ?? match[3].trim();
  return value === "" ? undefined : value;
}

function adaptAnnotations(source: string): string {
  return source.replace(/<<([A-Za-z][^<>\n]*?)>>/g, "<< $1 >>");
}

function adaptStates(source: string): string {
  return source.replace(/<<(choice|fork|join)>>/gi, "[[$1]]");
}
