/**
 * The quote "引用して返信" puts in the overview's comment box, as GitHub's "Quote reply" writes it:
 * each line of the comment after "> ".
 *
 * This module has no imports so that it can run outside the Paseo bundle as well.
 */

/** Lines of a comment a quote takes. The comment box shows the quote, so the user can cut it further. */
export const QUOTE_LINES = 10;

/**
 * The quote of a comment, followed by an empty line for the reply, or "" for a comment with no
 * text. Hidden template notes (`<!-- -->`) are left out, and a longer comment ends in "> …".
 */
export function quoteOf(body: string): string {
  const text = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\n|\s+$/g, "");
  if (text.trim() === "") return "";
  const lines = text.split("\n");
  const quoted = lines.slice(0, QUOTE_LINES).map((line) => (line.trim() === "" ? ">" : `> ${line}`));
  if (lines.length > QUOTE_LINES) quoted.push("> …");
  return `${quoted.join("\n")}\n\n`;
}
