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

test("an image among text, in a list, a quote, a row of no table or indented code stays a link where it is", () => {
  for (const body of [
    `Before ![ok](${BADGE}) after`,
    `- ![ok](${BADGE})`,
    `> ![ok](${BADGE})`,
    `| ![ok](${BADGE}) |`,
    // A line of dashes with another number of cells, or a second row of no dashes, makes no table.
    `| ![ok](${BADGE}) | b |\n| --- |`,
    `| ![ok](${BADGE}) | b |\n| c | d |`,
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

const REPO = "acme/widgets";
const issue = (number, repo = REPO) => `https://github.com/${repo}/issues/${number}`;

test("#123 and owner/repo#123 link to the issue or pull request, given the repository a bare #123 is in", () => {
  assert.equal(cleanMarkdown("Fixes #12 and other-org/lib.js#3.", REPO), `Fixes [#12](${issue(12)}) and [other-org/lib.js#3](${issue(3, "other-org/lib.js")}).`);
  // Off a pull request's screen there is no repository, and nothing changes.
  assert.equal(cleanMarkdown("Fixes #12."), "Fixes #12.");
  for (const [text, linked] of [
    ["#7 first", `[#7](${issue(7)}) first`],
    ["(#7), #8.", `([#7](${issue(7)})), [#8](${issue(8)}).`],
    ["## Related #7", `## Related [#7](${issue(7)})`],
    ["- [ ] #7", `- [ ] [#7](${issue(7)})`],
    ["> see #7", `> see [#7](${issue(7)})`],
    ["| #7 | done |", `| [#7](${issue(7)}) | done |`],
    ["**#7** and _#8_", `**[#7](${issue(7)})** and _[#8](${issue(8)})_`],
    ["対応しました#7、（#8）を参照", `対応しました[#7](${issue(7)})、（[#8](${issue(8)})）を参照`],
    // A nested list item is as far in as indented code, and gets its links all the same.
    ["- item\n    - nested #7", `- item\n    - nested [#7](${issue(7)})`],
    // Past a link, an address or code, a reference links again.
    ["[x](https://example.com) https://example.com `y` #7", `[x](https://example.com) https://example.com \`y\` [#7](${issue(7)})`],
  ]) {
    assert.equal(cleanMarkdown(text, REPO), linked, text);
  }
  assert.deepEqual(markdownBlocks("Fixes #12", REPO), [{ kind: "markdown", text: `Fixes [#12](${issue(12)})` }]);
});

test("in a text on an enterprise's host, references lead to repositories of that host", () => {
  assert.equal(
    cleanMarkdown("Fixes #12 and other-org/lib.js#3, since 00e13f7b40.", `acme.ghe.com/${REPO}`),
    "Fixes [#12](https://acme.ghe.com/acme/widgets/issues/12) and [other-org/lib.js#3](https://acme.ghe.com/other-org/lib.js/issues/3), since [00e13f7b40](https://acme.ghe.com/acme/widgets/commit/00e13f7b40).",
  );
});

test("a # that is no reference, and one in code, a link or an address, stays as it is", () => {
  for (const text of [
    "`#7` and ``x #8``",
    "```\n#7\n```",
    "Before\n\n    indented code #7\n\tand #8",
    "[see #7](https://example.com/7) and [![ci #8](https://example.com/b.svg)](https://example.com/ci)",
    // In an address, and in a tag that stays text, `#7` follows a mark it would link after elsewhere.
    "<https://example.com/a,#7> https://example.com/b,#8 www.example.com/c,#9",
    '<abbr title="#7">x</abbr>',
    "&#123; and &#x7B;",
    "PR#7, v1#2, a/b/c#3, \\#4, ##5, my_org/repo#6",
    "#0, #07, #7a, # 7, #1234567890",
  ]) {
    assert.equal(cleanMarkdown(text, REPO), cleanMarkdown(text), text);
  }
});

const text = (value) => ({ kind: "markdown", text: value });
const pictures = (...images) => ({ kind: "images", images });

test("a table with images in it becomes a block, its cells taken apart into images and Markdown", () => {
  const body = [
    "Compare:",
    "",
    "| Before | After | Note |",
    "| :--: | --: | --- |",
    '| ![old](https://example.com/old.png) | ![new](https://example.com/new.png)<br>For #3<br>new **look** | <img width="120" src="https://example.com/a.png"> <br> <img src="https://example.com/b.png"> |',
    "| `a \\| b` | one more cell than the heading | | dropped |",
    "| short row |",
    "",
    "Done.",
  ].join("\n");
  assert.deepEqual(markdownBlocks(body, REPO), [
    text("Compare:"),
    {
      kind: "table",
      align: ["center", "right", null],
      header: [[text("Before")], [text("After")], [text("Note")]],
      rows: [
        [
          [pictures(image("https://example.com/old.png", { alt: "old" }))],
          [pictures(image("https://example.com/new.png", { alt: "new" })), text(`For [#3](${issue(3)})  \nnew **look**`)],
          [pictures(image("https://example.com/a.png", { width: 120 }), image("https://example.com/b.png"))],
        ],
        // An escaped pipe stays in its cell, inline code too; the cells past the headings' go.
        [[text("`a | b`")], [text("one more cell than the heading")], []],
        // A row with fewer cells gets empty ones.
        [[text("short row")], [], []],
      ],
    },
    text("Done."),
  ]);
});

test("a table without images, and one in a code block, stay Markdown", () => {
  const table = "| a | b |\n| --- | --- |\n| 1 | 2 |";
  assert.deepEqual(markdownBlocks(table), [text(table)]);
  const fenced = "```\n| ![x](https://example.com/x.png) |\n| --- |\n```";
  assert.deepEqual(markdownBlocks(fenced), [text(fenced)]);
  const indented = "Code:\n\n    | ![x](https://example.com/x.png) |\n    | --- |";
  assert.equal(markdownBlocks(indented).every((block) => block.kind === "markdown"), true);
  // A table ends at a line with no pipe; that line is text again.
  const [tableBlock, after] = markdownBlocks("| ![x](https://example.com/x.png) |\n|---|\nafter");
  assert.equal(tableBlock.kind, "table");
  assert.deepEqual(after, text("after"));
});

const commit = (sha) => `https://github.com/${REPO}/commit/${sha}`;

test("a commit's hash links to the commit in the repository, as GitHub links one", () => {
  const full = "59ea1a483aa105a2ea815f4c84c6660d939ef084";
  for (const [line, linked] of [
    ["Fixed in 00e13f7b40.", `Fixed in [00e13f7b40](${commit("00e13f7b40")}).`],
    ["00e13f7b40", `[00e13f7b40](${commit("00e13f7b40")})`],
    [`${full} で直しました`, `[${full}](${commit(full)}) で直しました`],
    ["直しました（abc1234）、**1a2b3c4**", `直しました（[abc1234](${commit("abc1234")})）、**[1a2b3c4](${commit("1a2b3c4")})**`],
  ]) {
    assert.equal(cleanMarkdown(line, REPO), linked, line);
  }
  // Off a pull request's screen there is no repository, and nothing changes.
  assert.equal(cleanMarkdown("Fixed in 00e13f7b40."), "Fixed in 00e13f7b40.");
});

test("hex that is likely no commit's hash, or one in code, a link or an address, stays text", () => {
  for (const line of [
    // Only digits, as a date; only letters, as a word; too short; too long; capitals, all or some.
    "20261222 defaced abc123 00E13F7B40 00e13F7b40",
    "a".repeat(20) + "1".repeat(21),
    "`00e13f7b40` and [00e13f7b40](https://example.com/c)",
    "https://github.com/acme/widgets/commit/00e13f7b40",
    // A UUID, a color or an anchor, a fork's user@hash, a version, a path, 0x, a digest.
    "d691f3a2-1b2c-4d5e-8f90-1234567890ab",
    "#00e13f7, user@00e13f7b40, v1.00e13f7, path/00e13f7b40, 0x1234abcd, " + "sha256:" + "ab12".repeat(16),
  ]) {
    assert.equal(cleanMarkdown(line, REPO), cleanMarkdown(line), line);
  }
});
