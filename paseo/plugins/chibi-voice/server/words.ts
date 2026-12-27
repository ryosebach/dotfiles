import type { Word } from "../shared/speech";

/** The part of chibi-yomi's Reader that says why a word and its reading cannot be used. */
interface WordChecker {
  word_error(word: string, reading: string): string | undefined;
}

/** A reading as chibi-yomi takes it: hiragana becomes katakana, and the ’ that a Japanese keyboard types becomes '. */
export function katakana(reading: string): string {
  return reading
    .trim()
    .replace(/[ぁ-ゖ]/g, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60))
    .replace(/[‘’＇]/g, "'");
}

/**
 * The registered words as `speak` takes them. chibi-tts refuses the whole text when one of them cannot be used, so
 * such a word is logged and left out.
 */
export function usableWords(reader: WordChecker, words: readonly Word[]): [word: string, reading: string][] {
  const usable: [string, string][] = [];
  for (const { word, reading } of words) {
    const error = reader.word_error(word, reading);
    if (error) console.error(`[chibi-voice] leaving out a registered word: ${error}`);
    else usable.push([word, reading]);
  }
  return usable;
}
