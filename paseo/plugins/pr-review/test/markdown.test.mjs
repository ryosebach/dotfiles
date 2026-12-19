// GitHub Markdown made ready for the screen: what stays as it was, and the lines of images taken
// apart to be drawn at their own size.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanMarkdown, loadsOnOpen, markdownBlocks } from "../client/markdown.ts";

const BADGE = "https://img.shields.io/badge/review-ok-blue.svg";
const image = (src, more = {}) => ({ alt: "", src, href: null, width: null, height: null, ...more });

test("cleaning drops comments, makes images links and leaves code as it is", () => {
  const body = [
    "<!-- template: say why -->",
    "Fixes the thing ![diagram](https://example.com/d.png) here.",
    "<details><summary>More</summary>",
    "",
    "```md",
    "![kept](https://example.com/k.png) <!-- kept -->",
    "```",
    "",
    "Inline `![code](x.png)` stays.",
    "</details>",
  ].join("\n");
  assert.equal(
    cleanMarkdown(body),
    [
      "Fixes the thing [画像: diagram](https://example.com/d.png) here.",
      "**More**",
      "",
      "```md",
      "![kept](https://example.com/k.png) <!-- kept -->",
      "```",
      "",
      "Inline `![code](x.png)` stays.",
    ].join("\n"),
  );
});

test("a line of nothing but badges becomes a block of images, between the text around it", () => {
  const body = [`![ok](${BADGE}) [![ci](${BADGE}?label=ci)](https://example.com/ci)`, "", "Looks good.", "", `![last](${BADGE})`].join("\n");
  assert.deepEqual(markdownBlocks(body), [
    { kind: "images", images: [image(BADGE, { alt: "ok" }), image(`${BADGE}?label=ci`, { alt: "ci", href: "https://example.com/ci" })] },
    { kind: "markdown", text: "Looks good." },
    { kind: "images", images: [image(BADGE, { alt: "last" })] },
  ]);
});

test("an <img> keeps the size its tag asks for, and the tags that only lay images out are passed over", () => {
  const body = '<p align="center"><img width="300" alt="shot" src="https://example.com/a.png"> <a href="https://example.com/b"><img src="https://example.com/b.png" height="40px"></a><br></p>';
  assert.deepEqual(markdownBlocks(body), [
    {
      kind: "images",
      images: [
        image("https://example.com/a.png", { alt: "shot", width: 300 }),
        image("https://example.com/b.png", { href: "https://example.com/b", height: 40 }),
      ],
    },
  ]);
  assert.deepEqual(markdownBlocks('<img src="https://example.com/c.png" width="50%">'), [{ kind: "images", images: [image("https://example.com/c.png")] }]);
});

test("an image among text, in a list, a quote, a table or indented code stays a link where it is", () => {
  for (const body of [
    `Before ![ok](${BADGE}) after`,
    `- ![ok](${BADGE})`,
    `> ![ok](${BADGE})`,
    `| ![ok](${BADGE}) |`,
    `    ![ok](${BADGE})`,
    `  ![ok](${BADGE})`,
  ]) {
    const blocks = markdownBlocks(body);
    assert.equal(blocks.length, 1, body);
    assert.equal(blocks[0].kind, "markdown", body);
    assert.match(blocks[0].text, /\[画像: ok\]/, body);
  }
  assert.deepEqual(markdownBlocks("```\n![ok](x.png)\n```"), [{ kind: "markdown", text: "```\n![ok](x.png)\n```" }]);
});

test("an <img> with no source, comments around images, and an empty body", () => {
  // As before, an <img> with nothing to show is dropped.
  assert.deepEqual(markdownBlocks('<img alt="nothing">'), []);
  assert.deepEqual(markdownBlocks(`<!-- note -->\n![ok](${BADGE}) <!-- trailing -->`), [{ kind: "images", images: [image(BADGE, { alt: "ok" })] }]);
  assert.deepEqual(markdownBlocks("<!-- only a comment -->\n"), []);
  assert.deepEqual(markdownBlocks(""), []);
});

test("only badges load as the screen opens; uploads and other sites stay links", () => {
  for (const src of [BADGE, "https://badgen.net/badge/a/b", "HTTPS://IMG.SHIELDS.IO/badge/x-y-z"]) assert.equal(loadsOnOpen(src), true, src);
  for (const src of [
    "http://img.shields.io/badge/x-y-z",
    "https://img.shields.io.example.com/badge/x",
    "https://github.com/user-attachments/assets/0000",
    "https://example.com/shields.png",
    "//img.shields.io/badge/x-y-z",
  ]) {
    assert.equal(loadsOnOpen(src), false, src);
  }
});
