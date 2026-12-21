// The quote "引用して返信" puts in the overview's comment box (client/quote.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { QUOTE_LINES, quoteOf } from "../client/quote.ts";

test("each line of the comment goes after \"> \", empty ones as \">\", with an empty line for the reply", () => {
  assert.equal(quoteOf("見直しました。\n\n- 1 つ目\n- 2 つ目"), "> 見直しました。\n>\n> - 1 つ目\n> - 2 つ目\n\n");
});

test("template notes, Windows line ends and empty lines around the text are left out", () => {
  assert.equal(quoteOf("\r\n<!-- テンプレートの説明 -->\r\n\r\n直しました\r\n\r\n"), "> 直しました\n\n");
});

test("a long comment is quoted up to its first lines, and ends in \"> …\"", () => {
  const lines = Array.from({ length: QUOTE_LINES + 3 }, (_, index) => `行 ${index + 1}`);
  const quote = quoteOf(lines.join("\n")).trimEnd().split("\n");
  assert.equal(quote.length, QUOTE_LINES + 1);
  assert.equal(quote[QUOTE_LINES - 1], `> 行 ${QUOTE_LINES}`);
  assert.equal(quote.at(-1), "> …");
});

test("indentation inside the comment stays, as code in it needs", () => {
  assert.equal(quoteOf("```ts\n  const one = 1;\n```"), "> ```ts\n>   const one = 1;\n> ```\n\n");
});

test("a comment with no text gives no quote", () => {
  assert.equal(quoteOf(""), "");
  assert.equal(quoteOf("<!-- 何も書かれていない -->\n  \n"), "");
});
