/**
 * A small syntax highlighter for diff lines. Plugins cannot load a highlighting library, so this
 * covers what a review needs most: comments, strings, numbers, keywords, literal values, types,
 * function names and keys, for the languages common in pull requests.
 *
 * It reads one line at a time. A block comment or a multi-line string carries over to the next line
 * of the same file, so the old side (deleted lines) and the new side (added lines) keep their own
 * state, and both start over where lines are hidden: at a hunk, unless the lines right above it are
 * shown, and after an expander.
 *
 * This module has only type imports so that it can run outside the Paseo bundle as well.
 */

import type { DiffRow } from "./diff";

export type TokenKind = "plain" | "comment" | "string" | "number" | "keyword" | "literal" | "type" | "function" | "property" | "tag";

export type Token = { text: string; kind: TokenKind };

type StringRule = { open: string; close: string; multiline: boolean; escape: boolean };

export type Grammar = {
  lineComments: readonly string[];
  blockComments: readonly (readonly [string, string])[];
  /** Longer openers first, so a triple quote is not read as an empty string. */
  strings: readonly StringRule[];
  keywords: ReadonlySet<string>;
  literals: ReadonlySet<string>;
  types: ReadonlySet<string>;
  /** Reads a capitalized identifier as a type or class name. */
  capitalizedTypes: boolean;
  caseInsensitive: boolean;
  /** Reads `key:` (YAML, JSON keys) and `name =` at the start of a line (TOML) as keys. */
  keys: "colon" | "equals" | null;
  /** Reads `<tag` and `attribute=` in markup. */
  markup: boolean;
};

export type ScanState = { inside: { kind: "comment" | "string"; close: string; escape: boolean } | null };

export const START: ScanState = { inside: null };

const words = (text: string) => new Set(text.split(/\s+/).filter(Boolean));

const C_STYLE = { lineComments: ["//"], blockComments: [["/*", "*/"]] as const };
const DOUBLE: StringRule = { open: '"', close: '"', multiline: false, escape: true };
const SINGLE: StringRule = { open: "'", close: "'", multiline: false, escape: true };
const BACKTICK: StringRule = { open: "`", close: "`", multiline: true, escape: true };

function grammar(spec: Partial<Grammar> & Pick<Grammar, "keywords">): Grammar {
  return {
    lineComments: [],
    blockComments: [],
    strings: [DOUBLE, SINGLE],
    literals: words("true false null"),
    types: new Set(),
    capitalizedTypes: false,
    caseInsensitive: false,
    keys: null,
    markup: false,
    ...spec,
  };
}

const JS_KEYWORDS =
  "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends " +
  "finally for from function get if implements import in infer instanceof interface is keyof let namespace new of override " +
  "package private protected public readonly return satisfies set static super switch this throw try type typeof var void while with yield";

const GRAMMARS = {
  js: grammar({
    ...C_STYLE,
    strings: [DOUBLE, SINGLE, BACKTICK],
    keywords: words(JS_KEYWORDS),
    literals: words("true false null undefined NaN Infinity"),
    types: words("string number boolean any unknown never object symbol bigint"),
    capitalizedTypes: true,
  }),
  go: grammar({
    ...C_STYLE,
    strings: [DOUBLE, { open: "`", close: "`", multiline: true, escape: false }, SINGLE],
    keywords: words(
      "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var",
    ),
    literals: words("true false nil iota"),
    types: words(
      "any bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr",
    ),
  }),
  python: grammar({
    lineComments: ["#"],
    strings: [
      { open: '"""', close: '"""', multiline: true, escape: true },
      { open: "'''", close: "'''", multiline: true, escape: true },
      DOUBLE,
      SINGLE,
    ],
    keywords: words(
      "and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield",
    ),
    literals: words("True False None self cls"),
    types: words("int float str bool list dict set tuple bytes object"),
    capitalizedTypes: true,
  }),
  ruby: grammar({
    lineComments: ["#"],
    keywords: words(
      "alias and begin break case class def defined? do else elsif end ensure for if in module next not or redo rescue retry return self super then undef unless until when while yield require attr_accessor attr_reader private protected public",
    ),
    literals: words("true false nil"),
    capitalizedTypes: true,
  }),
  rust: grammar({
    ...C_STYLE,
    strings: [DOUBLE],
    keywords: words(
      "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self static struct super trait type unsafe use where while",
    ),
    literals: words("true false None Some Ok Err Self"),
    types: words("bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize String Vec Option Result Box"),
    capitalizedTypes: true,
  }),
  cLike: grammar({
    ...C_STYLE,
    keywords: words(
      "abstract async await auto break case catch class const constexpr continue data default delete do else enum explicit export extends extern final finally for fun func get goto guard if implements import in init inline interface internal is let namespace new object open operator override package private protected public readonly register return sealed set static struct super switch template this throw throws try typedef typename union using val var virtual void volatile when where while with yield",
    ),
    literals: words("true false null nil nullptr NULL"),
    types: words("bool boolean byte char double float int long short signed unsigned size_t string String Int Long Double Float Boolean Unit Any"),
    capitalizedTypes: true,
  }),
  shell: grammar({
    lineComments: ["#"],
    keywords: words(
      "if then else elif fi for while until do done case esac in function return local export readonly declare unset source alias set shift exit break continue",
    ),
  }),
  yaml: grammar({
    lineComments: ["#"],
    keywords: new Set(),
    literals: words("true false null yes no on off ~"),
    keys: "colon",
  }),
  json: grammar({ strings: [DOUBLE], keywords: new Set(), keys: "colon" }),
  toml: grammar({ lineComments: ["#", ";"], keywords: new Set(), keys: "equals" }),
  css: grammar({
    blockComments: [["/*", "*/"]],
    keywords: words("important media import supports keyframes font-face include mixin extend use forward if else each return"),
    literals: new Set(),
    keys: "colon",
  }),
  markup: grammar({ blockComments: [["<!--", "-->"]], keywords: new Set(), literals: new Set(), markup: true }),
  sql: grammar({
    lineComments: ["--"],
    blockComments: [["/*", "*/"]],
    strings: [SINGLE, DOUBLE],
    keywords: words(
      "add all alter and as asc begin between by case check column commit constraint create cross default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not null offset on or order outer primary references returning right rollback select set table then transaction truncate union unique update using values view when where with",
    ),
    literals: words("true false null"),
    types: words("int integer bigint smallint text varchar char boolean bool date timestamp timestamptz numeric decimal float real json jsonb uuid serial"),
    caseInsensitive: true,
  }),
  make: grammar({
    lineComments: ["#"],
    keywords: words("ifeq ifneq ifdef ifndef else endif include define endef export override unexport vpath .PHONY"),
  }),
  docker: grammar({
    lineComments: ["#"],
    keywords: words("from run cmd label expose env add copy entrypoint volume user workdir arg onbuild stopsignal healthcheck shell as"),
    caseInsensitive: true,
  }),
  lua: grammar({
    lineComments: ["--"],
    blockComments: [["--[[", "]]"]],
    keywords: words("and break do else elseif end for function goto if in local not or repeat return then until while"),
    literals: words("true false nil"),
  }),
} satisfies Record<string, Grammar>;

const BY_EXTENSION: Record<string, Grammar> = {
  ts: GRAMMARS.js, tsx: GRAMMARS.js, mts: GRAMMARS.js, cts: GRAMMARS.js,
  js: GRAMMARS.js, jsx: GRAMMARS.js, mjs: GRAMMARS.js, cjs: GRAMMARS.js,
  go: GRAMMARS.go,
  py: GRAMMARS.python, pyi: GRAMMARS.python,
  rb: GRAMMARS.ruby, rake: GRAMMARS.ruby, gemspec: GRAMMARS.ruby,
  rs: GRAMMARS.rust,
  java: GRAMMARS.cLike, kt: GRAMMARS.cLike, kts: GRAMMARS.cLike, scala: GRAMMARS.cLike, swift: GRAMMARS.cLike,
  c: GRAMMARS.cLike, h: GRAMMARS.cLike, cc: GRAMMARS.cLike, cpp: GRAMMARS.cLike, hpp: GRAMMARS.cLike, m: GRAMMARS.cLike, mm: GRAMMARS.cLike,
  cs: GRAMMARS.cLike, dart: GRAMMARS.cLike, php: GRAMMARS.cLike, proto: GRAMMARS.cLike, graphql: GRAMMARS.cLike, gql: GRAMMARS.cLike,
  sh: GRAMMARS.shell, bash: GRAMMARS.shell, zsh: GRAMMARS.shell, fish: GRAMMARS.shell,
  yml: GRAMMARS.yaml, yaml: GRAMMARS.yaml,
  json: GRAMMARS.json, jsonc: GRAMMARS.json, json5: GRAMMARS.json,
  toml: GRAMMARS.toml, ini: GRAMMARS.toml, cfg: GRAMMARS.toml, conf: GRAMMARS.toml,
  css: GRAMMARS.css, scss: GRAMMARS.css, sass: GRAMMARS.css, less: GRAMMARS.css,
  html: GRAMMARS.markup, htm: GRAMMARS.markup, xml: GRAMMARS.markup, svg: GRAMMARS.markup, vue: GRAMMARS.markup, svelte: GRAMMARS.markup,
  sql: GRAMMARS.sql,
  mk: GRAMMARS.make,
  lua: GRAMMARS.lua,
};

const BY_NAME: Record<string, Grammar> = {
  makefile: GRAMMARS.make, gnumakefile: GRAMMARS.make,
  dockerfile: GRAMMARS.docker, containerfile: GRAMMARS.docker,
  ".bashrc": GRAMMARS.shell, ".zshrc": GRAMMARS.shell, ".bash_profile": GRAMMARS.shell, ".profile": GRAMMARS.shell, ".envrc": GRAMMARS.shell,
  ".gitconfig": GRAMMARS.toml, ".editorconfig": GRAMMARS.toml,
  gemfile: GRAMMARS.ruby, rakefile: GRAMMARS.ruby,
};

/** The grammar for a file path, or null for files drawn without colors (Markdown, plain text). */
export function grammarFor(path: string): Grammar | null {
  const name = (path.split("/").pop() ?? path).toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (name.startsWith("dockerfile")) return GRAMMARS.docker;
  const dot = name.lastIndexOf(".");
  return dot > 0 || (dot === 0 && name.length > 1) ? (BY_EXTENSION[name.slice(dot + 1)] ?? null) : null;
}

const NUMBER = /^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.\d[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)[a-zA-Z]*/;
const IDENTIFIER = /^[A-Za-z_$][\w$?-]*/;
const PLAIN_IDENTIFIER = /^[A-Za-z_$][\w$]*/;

/** Where `close` ends a string or comment that starts at `from`, skipping escaped quotes. */
function findClose(text: string, from: number, close: string, escape: boolean): number {
  let at = text.indexOf(close, from);
  while (at >= 0 && escape) {
    let slashes = 0;
    for (let index = at - 1; index >= from && text[index] === "\\"; index -= 1) slashes += 1;
    if (slashes % 2 === 0) break;
    at = text.indexOf(close, at + 1);
  }
  return at;
}

function nextVisible(text: string, from: number): string {
  for (let index = from; index < text.length; index += 1) {
    if (text[index] !== " " && text[index] !== "\t") return text[index];
  }
  return "";
}

export function tokenizeLine(text: string, rules: Grammar, state: ScanState): { tokens: Token[]; state: ScanState } {
  const tokens: Token[] = [];
  const push = (part: string, kind: TokenKind) => {
    if (part === "") return;
    const last = tokens[tokens.length - 1];
    if (last && last.kind === kind) last.text += part;
    else tokens.push({ text: part, kind });
  };
  let inside = state.inside;
  let index = 0;
  const atLineStart = (at: number) => text.slice(0, at).trim() === "" || /^\s*-\s*$/.test(text.slice(0, at));

  while (index < text.length) {
    if (inside) {
      const end = findClose(text, index, inside.close, inside.escape);
      if (end < 0) {
        push(text.slice(index), inside.kind);
        index = text.length;
        break;
      }
      push(text.slice(index, end + inside.close.length), inside.kind);
      index = end + inside.close.length;
      inside = null;
      continue;
    }
    const lineComment = rules.lineComments.find((open) => text.startsWith(open, index));
    if (lineComment) {
      push(text.slice(index), "comment");
      break;
    }
    const block = rules.blockComments.find(([open]) => text.startsWith(open, index));
    if (block) {
      push(block[0], "comment");
      index += block[0].length;
      inside = { kind: "comment", close: block[1], escape: false };
      continue;
    }
    const string = rules.strings.find((rule) => text.startsWith(rule.open, index));
    if (string) {
      const start = index;
      index += string.open.length;
      const end = findClose(text, index, string.close, string.escape);
      if (end < 0) {
        push(text.slice(start), "string");
        index = text.length;
        if (string.multiline) inside = { kind: "string", close: string.close, escape: string.escape };
        break;
      }
      index = end + string.close.length;
      // A quoted key in JSON or YAML reads as a key.
      push(text.slice(start, index), rules.keys === "colon" && nextVisible(text, index) === ":" ? "property" : "string");
      continue;
    }
    const rest = text.slice(index);
    const previous = index > 0 ? text[index - 1] : "";
    if (/[\d.]/.test(text[index]) && !/[\w$]/.test(previous)) {
      const number = NUMBER.exec(rest);
      if (number && /\d/.test(number[0])) {
        push(number[0], "number");
        index += number[0].length;
        continue;
      }
    }
    if (rules.markup && text[index] === "<") {
      const tag = /^<\/?([A-Za-z][\w:.-]*)/.exec(rest);
      if (tag) {
        push(tag[0].slice(0, tag[0].length - tag[1].length), "plain");
        push(tag[1], "tag");
        index += tag[0].length;
        continue;
      }
    }
    const identifier = (rules.keys === null ? PLAIN_IDENTIFIER : IDENTIFIER).exec(rest);
    if (identifier) {
      const word = identifier[0];
      const key = rules.caseInsensitive ? word.toLowerCase() : word;
      const after = nextVisible(text, index + word.length);
      let kind: TokenKind = "plain";
      if (rules.keys === "colon" && after === ":" && atLineStart(index)) kind = "property";
      else if (rules.keys === "equals" && after === "=" && atLineStart(index)) kind = "property";
      else if (rules.markup && after === "=") kind = "property";
      else if (rules.keywords.has(key)) kind = "keyword";
      else if (rules.literals.has(key)) kind = "literal";
      else if (rules.types.has(key)) kind = "type";
      else if (after === "(") kind = "function";
      else if (rules.capitalizedTypes && /^[A-Z][a-z]/.test(word)) kind = "type";
      push(word, kind);
      index += word.length;
      continue;
    }
    push(text[index], "plain");
    index += 1;
  }
  return { tokens, state: { inside } };
}

/**
 * Tokens for every row that shows code, by row index. Old and new lines keep separate state; a
 * hunk header or a gap of hidden lines starts both over.
 */
export function highlightRows(rows: readonly DiffRow[], rules: Grammar | null): (Token[] | null)[] {
  if (!rules) return rows.map(() => null);
  let oldSide = START;
  let newSide = START;
  return rows.map((row, index) => {
    switch (row.kind) {
      case "hunk":
        // Shown lines right above the hunk run straight into it.
        if (rows[index - 1]?.kind === "expanded") return null;
        oldSide = START;
        newSide = START;
        return null;
      case "expander":
        oldSide = START;
        newSide = START;
        return null;
      case "del": {
        const result = tokenizeLine(row.text, rules, oldSide);
        oldSide = result.state;
        return result.tokens;
      }
      case "add": {
        const result = tokenizeLine(row.text, rules, newSide);
        newSide = result.state;
        return result.tokens;
      }
      case "context":
      case "expanded": {
        // A line both sides share: read it as the new file does, then both sides agree again.
        const result = tokenizeLine(row.text, rules, newSide);
        newSide = result.state;
        oldSide = result.state;
        return result.tokens;
      }
      default:
        return null;
    }
  });
}
