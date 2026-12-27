// What one function is made of: its own text and the constants, tables,
// patterns, types and helpers it uses, in its own file and in the others of its
// program. What stands there decides which way the function goes, so inputs are
// made from it. A reader for text of any language; TypeScript asks its compiler
// instead (SignatureCache.textOf in node.ts).

import { readFileSync } from "node:fs";
import { basename, dirname, extname } from "node:path";
import { sourceFiles } from "../authored.js";
import { bodyOf, saidIn } from "./literals.js";

export type Said = ReturnType<typeof saidIn> & {
  /** It raises to a power or calls a function such as sin or log10. No standard says what the last digit of those is. */
  approximate?: true;
};

const POWERS = "pow|powf|powi|exp|exp2|exp10|expm1|exp_m1|ln|ln_1p|log1p|log2|log10|sin|cos|tan|asin|acos|atan|atan2|sin_cos|sinh|cosh|tanh|asinh|acosh|atanh|cbrt|hypot";
/** `log` alone is mostly a line in a log, so it needs the name of the library. */
const APPROXIMATE = new RegExp(`[\\w)\\]]\\s*\\*\\*=?\\s*[\\w(+-]|\\b(?:${POWERS})\\s*\\(|\\b(?:math|mathf|std|cmath)\\s*(?:\\.|::)\\s*log\\s*\\(`, "i");

const NAMED = /\b(?:function\*?|def|fun|fn|func|class|struct|enum|interface|type|object|module|record|trait|let|var|val|define)\s+(?:\([^)]*\)\s*)?(?:mut\s+|self\.)?([A-Za-z_$][\w$]*)/;
/** `NAME = `, `NAME: T = `, `NAME := `, `T NAME = ` and `T NAME(`. */
const GIVEN = /^\s*(?:[\w:<>[\],?.*&$]+\s+)*?[*&$]*([A-Za-z_][\w]*)\s*(?:(?::[^=(]*)?(?::=|=(?![=>]))|(?:<[^>]*>)?\()/;
/** How much one function can bring along. */
const MOST = { texts: 80, length: 150_000, block: 8_000, places: 4 };
/** Members of a class in another file are indented once. */
const MEMBER = 4;

interface CodeFile {
  lines: string[];
  /** Lines that define a name. */
  names: Map<string, number[]>;
  /** Names of the file and its folder, which is how Go, Python and Rust call a part of a program. */
  called: Set<string>;
}

const deep = (l: string): number => l.length - l.trimStart().length;

export function codeFile(code: string, path = ""): CodeFile {
  const lines = code.split(/\r?\n/);
  const names = new Map<string, number[]>();
  lines.forEach((l, i) => {
    if (l.trim() === "") return;
    const found = NAMED.exec(l)?.[1] ?? GIVEN.exec(l)?.[1];
    if (found !== undefined) names.set(found, [...(names.get(found) ?? []), i]);
  });
  return { lines, names, called: new Set([basename(path, extname(path)), basename(dirname(path))].map((n) => n.toLowerCase())) };
}

/** A definition: its first line and what is indented deeper. */
function blockAt({ lines }: CodeFile, at: number): string {
  const end = lines.findIndex((l, i) => i > at && l.trim() !== "" && deep(l) <= deep(lines[at]!) && !/^\s*[)\]}]/.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join("\n");
}

/** The text of a function and of what it uses; empty when `code` does not define it. */
export function nearText(code: string, symbol: string, others: () => readonly CodeFile[] = () => []): string {
  const file = codeFile(code);
  const name = symbol.split(/\W+/).filter(Boolean).at(-1) ?? symbol;
  const start = bodyOf(code, name);
  if (start === undefined) return "";
  const own = Math.max(0, file.lines.indexOf(start.split("\n")[0]!));
  const depth = deep(file.lines[own]!);
  const texts = [start];
  const seen = new Set([name]);
  let length = start.length;
  const add = (text: string): void => {
    texts.push(text);
    length += text.length;
  };
  let rest: readonly CodeFile[] | undefined;
  for (let i = 0; i < texts.length && texts.length < MOST.texts && length < MOST.length; i++) {
    const text = texts[i]!;
    for (const { 0: word, index } of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
      const before = /(?:([\w$]+)\s*)?(?:\?\.|\.|::|->)\s*$/.exec(text.slice(Math.max(0, index - 60), index));
      const key = before === null ? word : `${before[1] ?? "?"}.${word}`;
      if (seen.has(word) || seen.has(key)) continue;
      // Only what stands beside the function or further out: a name inside another function is another thing.
      const here = (file.names.get(word) ?? []).filter((at) => deep(file.lines[at]!) <= depth);
      seen.add(here.length > 0 ? word : key);
      for (const at of here) {
        const block = blockAt(file, at);
        // The class around the function is not something it uses.
        if (!(at < own && at + block.split("\n").length > own)) add(block);
      }
      if (here.length > 0) continue;
      const owner = before?.[1];
      if (before !== null && owner === undefined) continue;
      rest ??= others();
      const from = owner === undefined ? rest : rest.filter((f) => f.names.has(owner) || f.called.has(owner.toLowerCase()));
      const places = from.flatMap((f) => (f.names.get(word) ?? []).filter((at) => deep(f.lines[at]!) <= MEMBER).map((at) => blockAt(f, at)));
      // A name that many files define says nothing about this function.
      if (places.length <= MOST.places) for (const block of places) if (block.length <= MOST.block) add(block);
    }
  }
  return texts.join("\n");
}

/** Reads what the functions of one program say; the files of a program are read once. */
export class NearReader {
  private readonly programs = new Map<string, CodeFile[]>();

  /** Undefined when the function says nothing itself: then the whole file is the best guess. */
  read(root: string, unitFile: string, code: string, symbol: string): Said | undefined {
    return saidOf(this.text(root, unitFile, code, symbol));
  }

  /** The text of a function and of what it uses, in its own file and in the others of its program. */
  text(root: string, unitFile: string, code: string, symbol: string): string {
    const others = (): CodeFile[] => {
      const key = `${root}\0${unitFile}`;
      let files = this.programs.get(key);
      if (files === undefined) {
        files = sourceFiles(root, unitFile).slice(1).map((path) => codeFile(readFileSync(path, "utf8"), path));
        // One program at a time: a large one is a few megabytes.
        this.programs.clear();
        this.programs.set(key, files);
      }
      return files;
    };
    return nearText(code, symbol, others);
  }
}

/** What a text says, or undefined when that is nothing. */
export function saidOf(text: string): Said | undefined {
  const said: Said = { ...saidIn(text), ...(APPROXIMATE.test(text) ? { approximate: true } : {}) };
  return said.strings.length + said.numbers.length + said.patterns.length === 0 && said.approximate === undefined ? undefined : said;
}
