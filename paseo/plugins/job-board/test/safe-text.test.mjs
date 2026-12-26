import assert from "node:assert/strict";
import { test } from "node:test";
import MarkdownIt from "markdown-it";
import { cleanDetail, noteParts } from "../client/safe-text.ts";

const ZWSP = "\u200b";

/**
 * A Markdown parser set up as Paseo sets up the one its Markdown view uses: no HTML, addresses
 * linked by themselves, and file:// links allowed. Paseo 0.22 has markdown-it 10; the tests use the
 * latest, which reads links, images and definitions the same way.
 */
const md = new MarkdownIt({ html: false, linkify: true });
const validateLink = md.validateLink.bind(md);
md.validateLink = (url) => url.trim().toLowerCase().startsWith("file://") || validateLink(url);

/** Where the links of a Markdown text lead, and the images it would load, as Paseo would read them. */
function targetsOf(markdown) {
  const links = [];
  const images = [];
  const walk = (tokens) => {
    for (const token of tokens) {
      if (token.type === "link_open") links.push(token.attrGet("href"));
      if (token.type === "image") images.push(token.attrGet("src"));
      if (token.children) walk(token.children);
    }
  };
  walk(md.parse(markdown, {}));
  return { links, images };
}

/** Asserts that the cleaned text loads no image and links nowhere but the web. */
function assertSafe(input, repo = null) {
  const cleaned = cleanDetail(input, repo);
  const { links, images } = targetsOf(cleaned);
  assert.deepEqual(images, [], `an image would load from ${JSON.stringify(input)}`);
  for (const link of links) assert.match(link, /^https?:\/\//i, `${JSON.stringify(input)} links to ${link}`);
  return { cleaned, links };
}

test("a note links its web addresses, without the punctuation after them", () => {
  assert.deepEqual(noteParts("See https://example.com/a. Then (https://example.com/b) and https://example.com/c_(d)!", null), [
    { text: "See " },
    { text: "https://example.com/a", url: "https://example.com/a" },
    { text: ". Then (" },
    { text: "https://example.com/b", url: "https://example.com/b" },
    { text: ") and " },
    { text: "https://example.com/c_(d)", url: "https://example.com/c_(d)" },
    { text: "!" },
  ]);
});

test("a note's address ends where Japanese text starts", () => {
  assert.deepEqual(noteParts("https://example.com/pullのレビュー待ち", null), [
    { text: "https://example.com/pull", url: "https://example.com/pull" },
    { text: "のレビュー待ち" },
  ]);
});

test("a note links #123 to the workspace's repository, and owner/repo#123 to its own", () => {
  assert.deepEqual(noteParts("PR #31 の続き（other/tool#7）", "me/dotfiles"), [
    { text: "PR " },
    { text: "#31", url: "https://github.com/me/dotfiles/issues/31" },
    { text: " の続き（" },
    { text: "other/tool#7", url: "https://github.com/other/tool/issues/7" },
    { text: "）" },
  ]);
});

test("references in the workspace of an enterprise's repository lead to its host, and other owners' to github.com", () => {
  const repo = "acme.ghe.com/Org/app";
  assert.deepEqual(noteParts("#31、Org/server#7、me/dotfiles#2", repo), [
    { text: "#31", url: "https://acme.ghe.com/Org/app/issues/31" },
    { text: "、" },
    { text: "Org/server#7", url: "https://acme.ghe.com/Org/server/issues/7" },
    { text: "、" },
    { text: "me/dotfiles#2", url: "https://github.com/me/dotfiles/issues/2" },
  ]);
  const { cleaned } = assertSafe("#31 and Org/server#7", repo);
  assert.equal(cleaned, "[#31](https://acme.ghe.com/Org/app/issues/31) and [Org/server#7](https://acme.ghe.com/Org/server/issues/7)");
});

test("a note leaves #123 as text without a repository, and when it is stuck to a word", () => {
  assert.deepEqual(noteParts("#31 and other/tool#7", null), [
    { text: "#31 and " },
    { text: "other/tool#7", url: "https://github.com/other/tool/issues/7" },
  ]);
  assert.deepEqual(noteParts("PR#31, #31a, a/#31, &#31;", "me/dotfiles"), [{ text: "PR#31, #31a, a/#31, &#31;" }]);
});

test("a note links nothing but the web", () => {
  for (const note of ["javascript:alert(1)", "file:///etc/passwd", "paseo://agent/x", "mailto:a@b.co", "https://github.com@evil.example/"]) {
    assert.ok(
      noteParts(note, null).every((part) => part.url === undefined || /^https?:\/\/[^@]*$/.test(part.url)),
      note,
    );
  }
});

test("a detail keeps its web links, with their titles", () => {
  const { cleaned, links } = assertSafe('Read [the PR](https://github.com/a/b/pull/1 "PR") and https://example.com.');
  assert.equal(cleaned, 'Read [the PR](https://github.com/a/b/pull/1 "PR") and https://example.com.');
  assert.deepEqual(links, ["https://github.com/a/b/pull/1", "https://example.com"]);
});

test("a detail's links to anything but the web stay text", () => {
  for (const input of [
    "[x](file:///etc/passwd)",
    "[x](/home/me/secret.txt)",
    "[x](notes/plan.md)",
    "[x](paseo://agent/abc)",
    "[x](javascript:alert(1))",
    "[x](<file:///a b>)",
    "[x](data:text/html;base64,AAAA)",
    "[x](vscode://file/etc/hosts)",
    "[a [nested] label](file:///etc)",
    "[x]\n(file:///etc)",
  ]) {
    const { links } = assertSafe(input);
    assert.deepEqual(links, [], input);
  }
  // The address in the label still links by itself, as text would.
  assert.deepEqual(assertSafe("[a [b] https://example.com/q](file:///etc)").links, ["https://example.com/q"]);
  assert.equal(cleanDetail("[x](file:///etc/passwd)", null), `[x]${ZWSP}(file:///etc/passwd)`);
});

test("a detail's images become links to them, and load nothing", () => {
  const { cleaned, links } = assertSafe("![diagram](https://example.com/a.png) ![x](file:///a.png) ![y][ref]\n\n[ref]: https://example.com/b.png");
  assert.ok(cleaned.startsWith(`!${ZWSP}[diagram](https://example.com/a.png)`));
  // The broken definition is text, whose address links by itself.
  assert.deepEqual(links, ["https://example.com/a.png", "https://example.com/b.png"]);
});

test("a kept link closes no image opened before it", () => {
  for (const input of ["![\\[ok](https://example.com/a.png)", "![`x`[ok](https://example.com/a.png)", "![a\n[ok](https://example.com/a.png)"]) {
    assertSafe(input);
  }
});

test("a reference after ! links, and is no image", () => {
  const { cleaned } = assertSafe("!#12 and !a/b#3", "me/dotfiles");
  assert.equal(cleaned, `!${ZWSP}[#12](https://github.com/me/dotfiles/issues/12) and !${ZWSP}[a/b#3](https://github.com/a/b/issues/3)`);
});

test("a detail's reference definitions are broken, so references link nowhere", () => {
  for (const input of [
    "[x]: file:///etc/passwd\n\nSee [x] and [y][x].",
    "- [x]: file:///etc/passwd\n- [x]",
    "> [x]: paseo://agent/a\n> [x]",
    '[x]: <file:///etc> "t"\n[x]',
    "[x]:\nfile:///etc\n\n[x]",
  ]) {
    assert.deepEqual(assertSafe(input).links, [], input);
  }
});

test("a detail's autolinks, e-mail addresses and other schemes stay text", () => {
  for (const input of [
    "<file:///etc/passwd>",
    "<mailto:a@b.co>",
    "<a@b.co>",
    "Write to me@example.com or mailto:me@example.com",
    "MAILTO:me@example.com",
    "ftp://example.com/file",
    "a //example.com/x and x//example.com",
    "a;b@example.com and a:b@example.com",
  ]) {
    assert.deepEqual(assertSafe(input).links, [], input);
  }
});

test("a detail's web addresses stay whole, even with @ or // in them", () => {
  const { links } = assertSafe("https://example.com/u@b.co/x//y?next=mailto:a@b.co and <https://example.com/z>");
  assert.deepEqual(links, ["https://example.com/u@b.co/x//y?next=mailto:a@b.co", "https://example.com/z"]);
});

test("a detail's code blocks keep their text, but links in them are broken too", () => {
  const { cleaned, links } = assertSafe("```\nconst a = [1](2);\n[x]: file:///etc\n```\n\n[x]");
  assert.deepEqual(links, []);
  assert.equal(cleaned.replaceAll(ZWSP, ""), "```\nconst a = [1](2);\n[x]: file:///etc\n```\n\n[x]");
});

test("a detail links #123 outside code and links", () => {
  const { cleaned } = assertSafe(
    "PR #31 and other/tool#7\n\n`#5` [see #6](https://example.com) https://example.com/#8\n\n```\n#9\n```\n    #10",
    "me/dotfiles",
  );
  assert.equal(
    cleaned,
    "PR [#31](https://github.com/me/dotfiles/issues/31) and [other/tool#7](https://github.com/other/tool/issues/7)\n\n" +
      "`#5` [see #6](https://example.com) https://example.com/#8\n\n```\n#9\n```\n    #10",
  );
});

/** A small, fixed random source, so that a failure can be run again. */
function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x80000000;
  };
}

test("no mix of link syntax links anywhere but the web", () => {
  const pieces = [
    "[", "]", "(", ")", "<", ">", "!", ":", " ", "\n", "\n\n", "`", "```\n", "> ", "- ", "1. ", "    ", "\\", '"', "'",
    "x", "label", "file:///etc/passwd", "paseo://agent/a", "javascript:alert(1)", "mailto:", "me@example.com", "ftp://h/x",
    "//h.example/x", "https://example.com/p", "www.example.com", "#12", "a/b#3", "data:image/png;base64,AA", "<file:///x>",
  ];
  const next = random(20261222);
  for (let round = 0; round < 3000; round += 1) {
    let input = "";
    const length = 1 + Math.floor(next() * 14);
    for (let index = 0; index < length; index += 1) input += pieces[Math.floor(next() * pieces.length)];
    assertSafe(input, "me/dotfiles");
  }
});
