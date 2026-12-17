/**
 * Splits an assistant reply into plain Markdown and GitHub-style alert callouts.
 *
 * A callout is a blockquote whose first line is `> [!TYPE]`, optionally followed by a title on
 * the same line. Every following line that starts with `>` belongs to its body. Markers inside
 * fenced code blocks are ignored, and a marker that is still being streamed (`> [!WARN`) does not
 * match yet, so it shows as an ordinary blockquote until the closing `]` arrives.
 *
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

export const CALLOUT_VARIANTS = ["note", "tip", "important", "warning", "caution", "details"] as const;

export type CalloutVariant = (typeof CALLOUT_VARIANTS)[number];

export type Segment =
  | { kind: "markdown"; text: string }
  | { kind: "callout"; variant: CalloutVariant; title: string; body: string };

const MARKER = /^ {0,3}>[ \t]?\[!(note|tip|important|warning|caution|details)\](?:[ \t]+(.*?))?[ \t]*$/i;
const QUOTE = /^ {0,3}>/;
const QUOTE_PREFIX = /^ {0,3}>[ \t]?/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const QUICK_CHECK = /\[!(?:note|tip|important|warning|caution|details)\]/i;

type Fence = { char: string; length: number };

function openFence(line: string): Fence | null {
  const match = FENCE_OPEN.exec(line);
  if (!match) return null;
  const marker = match[1];
  // A backtick fence cannot have backticks in its info string.
  if (marker[0] === "`" && line.slice(match[0].length).includes("`")) return null;
  return { char: marker[0], length: marker.length };
}

function closesFence(line: string, fence: Fence): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) return false;
  for (const ch of trimmed) {
    if (ch !== fence.char) return false;
  }
  return line.length - line.trimStart().length <= 3;
}

function trimBlankLines(lines: string[]): string[] {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start++;
  while (end > start && lines[end - 1].trim() === "") end--;
  return lines.slice(start, end);
}

export function splitCallouts(text: string): Segment[] {
  const lines = text.split("\n");
  const segments: Segment[] = [];
  let buffer: string[] = [];
  let fence: Fence | null = null;

  const flush = () => {
    const markdown = trimBlankLines(buffer).join("\n");
    if (markdown !== "") segments.push({ kind: "markdown", text: markdown });
    buffer = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (fence) {
      buffer.push(line);
      if (closesFence(line, fence)) fence = null;
      continue;
    }

    const opened = openFence(line);
    if (opened) {
      fence = opened;
      buffer.push(line);
      continue;
    }

    // The marker must open the blockquote, as on GitHub. A marker in the middle of a quote is text.
    const startsQuote = i === 0 || !QUOTE.test(lines[i - 1]);
    const match = startsQuote ? MARKER.exec(line) : null;
    if (!match) {
      buffer.push(line);
      continue;
    }

    const body: string[] = [];
    let next = i + 1;
    while (next < lines.length && QUOTE.test(lines[next])) {
      body.push(lines[next].replace(QUOTE_PREFIX, ""));
      next++;
    }

    flush();
    segments.push({
      kind: "callout",
      variant: match[1].toLowerCase() as CalloutVariant,
      title: (match[2] ?? "").trim(),
      body: trimBlankLines(body).join("\n"),
    });
    i = next - 1;
  }

  flush();
  return segments;
}

/** True when the reply contains at least one callout that the renderer would draw. */
export function hasCallout(text: string): boolean {
  if (!QUICK_CHECK.test(text)) return false;
  return splitCallouts(text).some((segment) => segment.kind === "callout");
}
