// Registered words: readings typed in Settings become what chibi-yomi takes, and a word it refuses never stops a text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { katakana, usableWords } from "../server/words.ts";

test("a reading typed in hiragana becomes katakana", () => {
  assert.equal(katakana("とおって"), "トオッテ");
  assert.equal(katakana(" らーめん "), "ラーメン");
  assert.equal(katakana("ゔぁいおりん"), "ヴァイオリン");
});

test("a reading in katakana stays as it is, with its accent mark", () => {
  assert.equal(katakana("フカ'ツ"), "フカ'ツ");
});

test("the apostrophes a Japanese keyboard types become the accent mark", () => {
  assert.equal(katakana("ふか’つ"), "フカ'ツ");
  assert.equal(katakana("＇さくら"), "'サクラ");
});

test("words are passed on as pairs, and one that chibi-yomi refuses is logged and left out", (t) => {
  const log = t.mock.method(console, "error", () => {});
  const reader = { word_error: (word) => (word === "壊れた語" ? "no such reading" : undefined) };
  const words = [
    { word: "通って", reading: "トオッテ" },
    { word: "壊れた語", reading: "?" },
    { word: "Claude Code", reading: "クロードコード" },
  ];
  assert.deepEqual(usableWords(reader, words), [
    ["通って", "トオッテ"],
    ["Claude Code", "クロードコード"],
  ]);
  assert.equal(log.mock.callCount(), 1);
  assert.match(log.mock.calls[0].arguments[0], /no such reading/);
});
