// Suggested changes in line comments: which lines one starts from, how it is fenced, and where it
// goes in the text being written.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePatch } from "../shared/diff.ts";
import { insertBlock, suggestedLinesOf, suggestionBlock } from "../client/suggestion.ts";

const PATCH = ["@@ -8,4 +8,5 @@", " const a = 1;", "-const b = 2;", "+const b = 3;", "+const c = `x`;", " const d = 4;", " const e = 5;"].join("\n");
const rows = parsePatch(PATCH);
const right = (start, end = start) => ({ start: { side: "RIGHT", line: start }, end: { side: "RIGHT", line: end } });

test("a suggestion starts from the new file's lines the comment is on", () => {
  assert.deepEqual(suggestedLinesOf(rows, right(9)), ["const b = 3;"]);
  assert.deepEqual(suggestedLinesOf(rows, right(8, 10)), ["const a = 1;", "const b = 3;", "const c = `x`;"], "a deleted line in between is left out");
  assert.deepEqual(suggestedLinesOf(rows, right(11, 12)), ["const d = 4;", "const e = 5;"]);
});

test("no suggestion goes on the old file's lines, across sides, or on lines the rows do not have", () => {
  assert.equal(suggestedLinesOf(rows, { start: { side: "LEFT", line: 9 }, end: { side: "LEFT", line: 9 } }), null);
  assert.equal(suggestedLinesOf(rows, { start: { side: "LEFT", line: 9 }, end: { side: "RIGHT", line: 10 } }), null);
  assert.equal(suggestedLinesOf(rows, right(12, 14)), null);
  assert.equal(suggestedLinesOf(rows, right(10, 9)), null);
});

test("the block is fenced with more backticks than its lines hold", () => {
  assert.equal(suggestionBlock(["a", "b"]), "```suggestion\na\nb\n```");
  assert.equal(suggestionBlock(["```ts", "x", "```"]), "````suggestion\n```ts\nx\n```\n````");
  assert.equal(suggestionBlock([""]), "```suggestion\n\n```");
});

test("the block goes in on lines of its own, and the caret ends on its last line of code", () => {
  const block = "```suggestion\nnew line\n```";
  const lastCode = (result) => result.text.slice(0, result.caret).split("\n").at(-1);
  let result = insertBlock("", 0, block);
  assert.equal(result.text, block);
  assert.equal(lastCode(result), "new line");
  assert.equal(result.text[result.caret], "\n");

  result = insertBlock("Use the constant:", 17, block);
  assert.equal(result.text, `Use the constant:\n${block}`);
  assert.equal(lastCode(result), "new line");

  result = insertBlock("before after", 7, block);
  assert.equal(result.text, `before \n${block}\nafter`);
  assert.equal(lastCode(result), "new line");

  result = insertBlock("line one\n", 99, block);
  assert.equal(result.text, `line one\n${block}`);
});

import { markdownBlocks } from "../client/markdown.ts";
import { changeLinesOf } from "../client/suggestion.ts";

test("a suggestion block is taken out of the comment, and any other code block stays", () => {
  const body = ["Use the constant:", "", "```suggestion", "const b = LIMIT;", "```", "", "```ts", "const x = 1;", "```"].join("\n");
  assert.deepEqual(markdownBlocks(body), [
    { kind: "markdown", text: "Use the constant:" },
    { kind: "suggestion", lines: ["const b = LIMIT;"] },
    { kind: "markdown", text: "```ts\nconst x = 1;\n```" },
  ]);
  // A longer fence holds a code fence inside; a fence left open runs to the end; an empty one deletes.
  assert.deepEqual(markdownBlocks("````suggestion\n```js\nx\n```\n````"), [{ kind: "suggestion", lines: ["```js", "x", "```"] }]);
  assert.deepEqual(markdownBlocks("```suggestion\nlast line"), [{ kind: "suggestion", lines: ["last line"] }]);
  assert.deepEqual(markdownBlocks("```suggestion\n```"), [{ kind: "suggestion", lines: [] }]);
});

test("a suggested change shows the lines it takes out and puts in, and the lines it keeps", () => {
  assert.deepEqual(changeLinesOf(["a", "b", "c"], ["a", "B", "c"]), [
    { kind: "same", text: "a" },
    { kind: "del", text: "b" },
    { kind: "add", text: "B" },
    { kind: "same", text: "c" },
  ]);
  assert.deepEqual(changeLinesOf(["a"], ["a", "added"]), [
    { kind: "same", text: "a" },
    { kind: "add", text: "added" },
  ]);
  assert.deepEqual(changeLinesOf(["a", "gone"], []), [
    { kind: "del", text: "a" },
    { kind: "del", text: "gone" },
  ]);
  // Deletions come before additions within a run of changes, as a diff reads.
  assert.deepEqual(
    changeLinesOf(["x", "y"], ["p", "q"]).map((line) => line.kind),
    ["del", "del", "add", "add"],
  );
  assert.deepEqual(changeLinesOf(["same"], ["same"]), [{ kind: "same", text: "same" }]);
});
