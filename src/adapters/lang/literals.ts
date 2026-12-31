// Literals in source text of any language with C-like or script-like syntax:
// the strings a program and its tests mention, and the arguments of test calls
// written out as plain values. A reader for values, not for programs: whatever
// it does not know is skipped, never guessed.

import { type Canonical, bytes, entriesOf, float, int, list, nul, set, str, undef } from "../../engine/canonical.js";
import type { CanonicalType, ObjectField } from "../../engine/types.js";
import { redact } from "../../redact.js";

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", a: "\x07", e: "\x1b", "0": "\0" };

interface Text {
  value: string;
  end: number;
  /** Holds `${...}` or a similar insertion, so its value is not known. */
  open: boolean;
}

/** The string literal that starts at `i`, or undefined. */
function readString(s: string, i: number): Text | undefined {
  let at = i;
  let raw = false;
  const prefix = /^(?:@\$?|\$@?|[rR]|[bu]|L|u8)(?=["'])/.exec(s.slice(i, i + 3));
  if (prefix !== null) {
    if (i > 0 && /\w/.test(s[i - 1]!)) return undefined;
    raw = /[@rR]/.test(prefix[0]);
    at += prefix[0].length;
  }
  const q = s[at];
  if (q !== '"' && q !== "'" && q !== "`") return undefined;
  const triple = q !== "`" && s.startsWith(q.repeat(3), at);
  const close = triple ? q.repeat(3) : q;
  let value = "";
  let open = prefix !== null && prefix[0].includes("$");
  for (let j = at + close.length; j < s.length; ) {
    if (s.startsWith(close, j)) {
      if (raw && !triple && s[j + 1] === q && prefix![0].includes("@")) {
        value += q; // C# "" inside @"..."
        j += 2;
        continue;
      }
      return { value: triple ? value.replace(/^\r?\n/, "") : value, end: j + close.length, open };
    }
    const c = s[j]!;
    if (c === "\n" && !triple && q !== "`" && !raw) return undefined;
    if (c === "\\" && !raw) {
      const code = /^\\(?:u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2}))/.exec(s.slice(j, j + 12));
      if (code !== null) {
        const n = Number.parseInt(code[1] ?? code[2] ?? code[3]!, 16);
        value += n > 0x10ffff ? "" : code[2] === undefined ? String.fromCodePoint(n) : String.fromCharCode(n);
        j += code[0].length;
        continue;
      }
      const e = s[j + 1] ?? "";
      value += ESCAPES[e] ?? e;
      j += 2;
      continue;
    }
    if ((c === "$" || c === "#") && /[{\w]/.test(s[j + 1] ?? "") && q !== "'") open ||= c === "$" || s[j + 1] === "{";
    value += c;
    j++;
  }
  return undefined;
}

/** Position after a comment that starts at `i`, or `i`. */
function skipComment(s: string, i: number): number {
  if (s.startsWith("//", i) || (s[i] === "#" && !/[[{]/.test(s[i + 1] ?? ""))) {
    const end = s.indexOf("\n", i);
    return end === -1 ? s.length : end;
  }
  if (s.startsWith("/*", i)) {
    const end = s.indexOf("*/", i + 2);
    return end === -1 ? s.length : end + 2;
  }
  return i;
}

function* strings(text: string): Generator<Text & { start: number }> {
  for (let i = 0; i < text.length; ) {
    const after = skipComment(text, i);
    if (after > i) {
      i = after;
      continue;
    }
    const s = readString(text, i);
    if (s === undefined) {
      i++;
      continue;
    }
    yield { ...s, start: i };
    i = s.end;
  }
}

/** The text of a function: its first line and what is indented deeper. */
export function bodyOf(code: string, symbol: string): string | undefined {
  const name = symbol.replace(/[^\w]/g, "\\$&");
  const lines = code.split(/\r?\n/);
  const deep = (l: string): number => l.length - l.trimStart().length;
  const blockAt = (at: number): string => {
    const end = lines.findIndex((l, i) => i > at && l.trim() !== "" && deep(l) <= deep(lines[at]!) && !/^\s*[)\]}]/.test(l));
    return lines.slice(at, end < 0 ? undefined : end).join("\n");
  };
  // `new Range(x)` and `Range(x)` run the constructor, which a class may take from another one.
  // A class comes before a function: `class Problem(Exception)` would otherwise look like a call with a return type.
  const at = lines.findIndex((l) => new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:[\\w.]+\\s*=\\s*)?class\\s+${name}\\b`).test(l));
  if (at >= 0) {
    const cls = blockAt(at);
    const body = cls.slice(lines[at]!.length);
    const base = /\bextends\s+([\w$]+)|^\s*class\s+\w+\(\s*(\w+)/.exec(lines[at]!);
    const from = base?.[1] ?? base?.[2];
    const makes = ["__init__", "__post_init__"].find((m) => cls.includes(`def ${m}(`)) ?? "constructor";
    const seen = new Set<string>([makes]);
    // A constructor that calls a method of its own object reaches what that method does.
    const collect = (text: string | undefined): string | undefined => {
      if (text === undefined) return undefined;
      let out = text;
      for (const m of text.matchAll(/\b(?:this|self)\.#?(\w+)\s*\(/g)) {
        const member = m[1]!;
        if (seen.has(member)) continue;
        seen.add(member);
        const next = bodyOf(body, member);
        if (next !== undefined) out += "\n" + (collect(next) ?? "");
      }
      return out;
    };
    const made = collect(bodyOf(body, makes));
    // A constructor that calls `super(...)` reaches the constructor of its base.
    if (made !== undefined && from !== undefined && from !== symbol && /\bsuper\s*(?:\(|\.)/.test(made)) {
      const parent = bodyOf(code, from);
      if (parent !== undefined) return `${made}\n${parent}`;
    }
    return made ?? (from === undefined || from === symbol ? undefined : bodyOf(code, from));
  }
  // `return parse(x)` has the look of a typed definition, `double parse(x)`. A method may name what it returns: `parse(x: string): number {`.
  const defines = new RegExp(`^\\s*(?:(?:async|static|get|set)\\s+|\\*\\s*)*${name}\\s*\\([^;{}]*\\)\\s*(?::[^;{}]*)?\\{|(?:\\b(?:function\\*?|def|fun|fn|func)\\s+(?:\\([^)]*\\)\\s*)?(?:self\\.)?${name}\\b|\\b${name}\\s*(?::[^=]*)?=|^\\s*(?!(?:return|await|throw|new|else|yield|case|in|not|raise|assert|print|del|import|from|with|if|elif|while|for|except|try|class|def|let|const|var|using)\\b)(?:[\\w:<>\\[\\],?.*&]+\\s+)+[*&]*${name}\\s*\\()`);
  const bodies = lines.flatMap((line, at) => (defines.test(line) ? [blockAt(at)] : []));
  return bodies.length > 0 ? bodies.join("\n") : undefined;
}

/** What stands before the text of a pattern in the languages REWA reads. */
const PATTERN_CALL = /(?:\bre\.\w+|\bPattern\.\w+|\bRegex(?:Builder)?(?:::new)?|\bRegExp|\bregexp\.\w+|\bRegex\.\w+|\bpreg_\w+|\.(?:matches|replaceAll|replaceFirst|split|match|matchAll|IsMatch|Match|Matches))\s*(?:<[\w<>, ]*>)?\(\s*$/;
const PATTERN_LITERAL = /(?<=(?:^|[=(,:[!&|?{;~]|\b(?:return|when|if|unless|and|or|not|in))\s*)(?:\/(?![*/\s])((?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)\/[a-z]*|%r\{([^}\n]+)\})/gm;

/** The regular expressions of a program, without what surrounds them. */
export function patternLiterals(text: string): string[] {
  const out = new Set<string>();
  for (let i = 0; i < text.length; ) {
    const s = skipComment(text, i) > i ? undefined : readString(text, i);
    if (s === undefined) {
      i = Math.max(i + 1, skipComment(text, i));
      continue;
    }
    const isPattern = PATTERN_CALL.test(text.slice(Math.max(0, i - 80), i)) || /^\s*\.(?:toRegex|r)\b/.test(text.slice(s.end, s.end + 12));
    // PHP writes its patterns with a sign on both ends.
    if (isPattern && !s.open && s.value !== "") out.add(/^([/#~%@!])([\s\S]+)\1[a-zA-Z]*$/.exec(s.value)?.[2] ?? s.value);
    i = s.end;
  }
  for (const m of text.matchAll(PATTERN_LITERAL)) out.add(m[1] ?? m[2]!);
  return [...out];
}

/** What a piece of program says: its texts, its numbers and its patterns. */
export const saidIn = (text: string): { strings: string[]; numbers: string[]; patterns: string[]; lookedFor?: string[] } => {
  const longer = lookedFor(text);
  return { strings: [...new Set(stringLiterals(text))].filter((s) => s.length <= 64), numbers: numberLiterals(text), patterns: patternLiterals(text), ...(longer.length > 0 ? { lookedFor: longer } : {}) };
};

/** Other texts of the same call: `startswith(("http://", "https://"))`. */
const BEFORE_IT = String.raw`\s*\(\s*(?:[^()"'\x60\n]*,\s*)?(?:[([]\s*(?:(["'])[^"'\n]*\1\s*,\s*)*)?`;
/** How code asks what a text starts with, what it ends with and what is in it: what stands before the literal. */
const LOOKS = {
  start: new RegExp(String.raw`(?:starts?_?with\??|hasPrefix)${BEFORE_IT}$|(?:\[\s*0?\s*:\s*\w+\s*\]|\[\s*0\s*\]|\.(?:charAt|at)\(\s*0\s*\)|\.(?:slice|substring|substr)\(\s*0\s*,[^()\n]*\))\s*[!=]==?\s*$`, "i"),
  end: new RegExp(String.raw`(?:ends?_?with\??|hasSuffix)${BEFORE_IT}$|(?:\[\s*-\d+\s*:?\s*\]|\.(?:slice|at)\(\s*-\d+\s*\))\s*[!=]==?\s*$`, "i"),
  inside: /\b(?:(?:last)?indexOf|includes?\??|contains|r?find|r?index|r?partition|r?split|str_contains|strpos|explode)\s*\(\s*(?:[^()"'`\n]*,\s*)?$/i,
};
const IS_IN = /^\s+(?:not\s+)?in\s+[\w$.]+/;
const MOST_LOOKED_FOR = 60;

/** Texts with what a program looks for in the place where it looks: a function that wants "attr[name]" answers nothing to every other text. */
export function lookedFor(text: string): string[] {
  const found: Record<keyof typeof LOOKS, { value: string; at: number }[]> = { start: [], end: [], inside: [] };
  for (const { value, open, start, end } of strings(text)) {
    if (open || value === "" || value.length > 64) continue;
    const before = text.slice(Math.max(0, start - 200), start);
    const place = (Object.keys(LOOKS) as (keyof typeof LOOKS)[]).find((k) => LOOKS[k].test(before)) ?? (IS_IN.test(text.slice(end, end + 80)) ? "inside" : undefined);
    if (place !== undefined) found[place].push({ value, at: start });
  }
  const nearest = (to: { at: number }, all: readonly { value: string; at: number }[]): string[] => [...all].sort((a, b) => Math.abs(a.at - to.at) - Math.abs(b.at - to.at)).slice(0, 3).map((x) => x.value);
  const out = [
    ...found.start.flatMap((s) => nearest(s, found.end).flatMap((e) => [`${s.value}Ab 1${e}`, `${s.value}${e}`])),
    ...found.start.flatMap((s) => [`${s.value}Ab 1`, ...nearest(s, found.inside).map((i) => `${s.value}Ab 1${i}b`)]),
    ...found.end.map((e) => `Ab 1${e.value}`),
    ...found.inside.flatMap(({ value }) => [`Ab 1${value}b`, `${value}b`]),
  ];
  // A text that looks like a secret is not kept as it is in a record, so it could not be compared.
  return [...new Set(out)].filter((t) => redact(t, []) === t).slice(0, MOST_LOOKED_FOR);
}

export function stringLiterals(text: string): string[] {
  const out: string[] = [];
  for (const s of strings(text)) if (!s.open && s.value !== "") out.push(s.value);
  return out;
}

const WRITTEN_NUMBER = /(?<![\w.$])(?:(?<=(?:^|[(,=<>!&|?:[{;]|return)\s*)-)?\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?(?=[A-Za-z]{0,2}\d{0,3}\b)/gm;

/** Numbers written in a program, plain and once each: its limits, where a port is wrong by one. */
export function numberLiterals(text: string): string[] {
  const out = new Set<string>();
  for (const [s] of text.matchAll(WRITTEN_NUMBER)) {
    const n = Number(s.replaceAll("_", ""));
    if (Number.isFinite(n) && Math.abs(n) > 2 || !Number.isInteger(n)) out.add(String(n));
  }
  return [...out].filter((s) => /^-?\d+(\.\d+)?$/.test(s));
}

/** Every string in a value, keys included. */
export function stringsIn(c: Canonical, out: Set<string>): void {
  if (c.t === "str") out.add(c.v);
  else if (c.t === "list" || c.t === "set") c.v.forEach((x) => stringsIn(x, out));
  else if (c.t === "map") c.v.forEach(([k, v]) => (stringsIn(k, out), stringsIn(v, out)));
}

const CASE_CALL = /\b(?:[tT]o(?:Locale)?(?:Lower|Upper)(?:Case|Invariant)?|lowercase|uppercase|(?:mb_)?strto(?:lower|upper)|uc(?:words|first)|downcase|upcase|capitalize|swapcase|casefold|title|\.(?:lower|upper))\b|\.(?:lower|upper)\(/;

/** Letters whose other case languages write differently, for a program that changes the case of text. */
export function caseLetters(text: string): string[] {
  return CASE_CALL.test(text) ? ["\u0130", "\u0391\u03a3", "Stra\u00dfe"] : [];
}

/** Where a value goes into fixed text: `${x}`, `#{x}`, `{x}`, `$x` and `%s`. */
const INSERTION = /[$#]?\{[^{}]*\}|\$\w+|%[-+ #0-9.]*[A-Za-z]/;

/**
 * The fixed text of a program: its string literals as they are (`whole`), and
 * from those with values in them the pieces that read as words (`parts`).
 */
export function fixedText(text: string): { whole: string[]; parts: string[] } {
  const whole: string[] = [];
  const parts: string[] = [];
  for (const s of strings(text)) {
    if (!s.open && s.value !== "") whole.push(s.value);
    for (const piece of s.value.split(INSERTION)) {
      const p = piece.trim();
      if (p.length >= 6 && /\p{L}/u.test(p) && /\s/.test(p)) parts.push(p);
    }
  }
  return { whole, parts };
}

const NUMBER = /^[-+]?(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)(?:(?:[iu](?:8|16|32|64|128|size)|f(?:32|64))\b|[uU]?[lL]{1,2}|[dDfFmMnuU])?/;
/** What Rust, C++ and Go write around a plain value: `Some(1)`, `String::from("a")`, `std::string("a")`, `ptr(1)`, `[]byte("a")`; and after it. */
const HOLDER = /^(?:(?:std::)?(?:Some|Ok|String::from|Box::new|Cow::from|string|make_optional|optional(?:<[\w:<>, ]*>)?)|(?:\w+\.)?(?:[pP]tr(?:To)?|[tT]oPtr|pointer\.To)(?:\[[\w.]+\])?|new|u?int(?:8|16|32|64)?|float(?:32|64)|\[\](?:byte|rune))\s*\(/;
/** An object made by its class: `Line(`, `const Line(`, `new Line(`. */
const MAKER = /^(?:new\s+|const\s+)?(?:\w+\.)*[A-Z]\w*\s*\(/;
/** Go names the type of a literal: `[]string{`, `map[string][]int{`, `&pkg.Line{`. Inside another one it leaves the name out. */
const GO_TYPE = /^(?:\[(?:\d+|\.{3})?\]|map\[[\w.*]+\]|\*)*(?:struct\{\}|interface\{\}|[A-Za-z_][\w.]*)?\{/;
const CONVERSION = /^\.(?:to_string|to_owned|to_vec|into|as_str|as_slice|clone|iter|into_iter)\(\)/;
/** Words around the members of a collection: `List.of(`, `new int[]{`, `listOf(`, `array(`, `std::vector<int>{`, `[`, `{`. */
const COLLECTION = /^(?:std::\w+\s*(?:<[^(){}]*>)?\s*\{|new\s+[\w.<>,?\s]*(?:\[\s*\])?\s*(?:\(\s*\))?\s*\{|(?:const\s+)?(?:<[\w<>,?\s]*>\s*)?\[|\{|(?:[\w.]+\.)?(?:of|asList|entry|listOf|mutableListOf|arrayListOf|setOf|mutableSetOf|arrayOf|intArrayOf|doubleArrayOf|longArrayOf|mapOf|mutableMapOf|array|vec!|vector|Set\.new)\s*(?:<[^()]*>)?\s*[([])/;
const CLOSER: Record<string, string> = { "[": "]", "{": "}", "(": ")" };

class Unknown extends Error {}

const BYTES = { t: "list", of: { t: "int" } } as const;
const plainWord = (s: string): string => s.replaceAll("_", "").toLowerCase();

/** End of the expression at `i`: the next ",", ":" or closing bracket outside of strings and brackets. */
function expressionEnd(s: string, i: number): number {
  for (let depth = 0; i < s.length; ) {
    const after = readString(s, i)?.end ?? skipComment(s, i);
    if (after > i) {
      i = after;
      continue;
    }
    const c = s[i]!;
    if (depth === 0 && /[,:)\]}]/.test(c)) return i;
    depth += "([{".includes(c) ? 1 : ")]}".includes(c) ? -1 : 0;
    i++;
  }
  return i;
}

/** A name for a value: `in`, `tt.in`, `tt.args.in`. */
const NAME = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*){0,3}(?!\w|\.\w|[({[])/;
/** Where the values of one row of a table test are: a name -> its place in the text, or the zero value of its type. */
type RowValues = Map<string, number | "zero">;

/** What a parameter or field that is left out gets, when its type has a place for that. */
const missing = (type: CanonicalType | undefined): Canonical => {
  if (type?.t === "union" && type.of.some((m) => m.t === "undefined")) return undef;
  if (type?.t === "null" || (type?.t === "union" && type.of.some((m) => m.t === "null"))) return nul;
  throw new Unknown();
};

const zeroOf = (type: CanonicalType | undefined): Canonical => {
  switch (type?.t) {
    case "str":
      return str("");
    case "bool":
      return { t: "bool", v: false };
    case "int":
      return int(0);
    case "float":
      return float(0);
    case "list":
      return list([]);
    case "set":
      return set([]);
    case "map":
      return type.object ? entriesOf((type.fields ?? []).map((f): [Canonical, Canonical] => [str(f.name), zeroOf(f.type)]), { object: true }) : { t: "map", v: [] };
    case "union":
      if (type.of.some((m) => m.t === "null")) return nul;
  }
  throw new Unknown();
};

class Values {
  /** Set once a literal names its type, as in Go. */
  private typed = false;

  constructor(readonly s: string, public i: number, readonly row: RowValues = new Map()) {}

  space(): void {
    for (;;) {
      while (/\s/.test(this.s[this.i] ?? "")) this.i++;
      const after = skipComment(this.s, this.i);
      if (after === this.i) return;
      this.i = after;
    }
  }

  /** One value of the wanted type, or of any type; throws Unknown for anything that is not a plain literal. */
  value(type: CanonicalType | undefined): Canonical {
    this.space();
    const borrow = /^&(?:mut\b)?/.exec(this.s.slice(this.i, this.i + 5));
    if (borrow !== null) {
      this.i += borrow[0].length;
      return this.value(type);
    }
    const named = NAME.exec(this.s.slice(this.i, this.i + 120))?.[0];
    const place = named === undefined ? undefined : this.row.get(named);
    if (place !== undefined) {
      this.i += named!.length;
      return place === "zero" ? zeroOf(type) : new Values(this.s, place).value(type);
    }
    const holder = HOLDER.exec(this.s.slice(this.i, this.i + 60));
    if (holder !== null) {
      this.i += holder[0].length;
      const held = this.value(type);
      if (!this.closed(")")) throw new Unknown();
      return held;
    }
    const plain = this.plain(type);
    for (let c = CONVERSION.exec(this.s.slice(this.i, this.i + 20)); c !== null; c = CONVERSION.exec(this.s.slice(this.i, this.i + 20))) this.i += c[0].length;
    return plain;
  }

  private plain(type: CanonicalType | undefined): Canonical {
    const options = type === undefined ? [] : type.t === "union" ? type.of : [type];
    const has = (t: string): true | undefined => (type === undefined || options.some((m) => m.t === t) ? true : undefined);
    const rest = this.s.slice(this.i, this.i + 400);
    const word = /^(?:null|nil|None|nullptr|std::nullopt|undefined|true|false|True|False|TRUE|FALSE|NULL)\b/.exec(rest)?.[0];
    if (word !== undefined) {
      this.i += word.length;
      if (/^true$|^false$/i.test(word)) {
        if (has("bool") === undefined) throw new Unknown();
        return { t: "bool", v: word.toLowerCase() === "true" };
      }
      if (has("null") === undefined) throw new Unknown();
      return nul;
    }
    const text = readString(this.s, this.i);
    if (text !== undefined) {
      const letter = this.s[this.i] === "'" && [...text.value].length === 1;
      if (text.open || (has("str") ?? has("bytes") ?? (letter ? has("int") : undefined)) === undefined) throw new Unknown();
      this.i = text.end;
      if (has("str")) return str(text.value);
      return has("bytes") ? bytes(Buffer.from(text.value, "utf8")) : int(text.value.codePointAt(0)!);
    }
    const n = NUMBER.exec(rest)?.[0];
    if (n !== undefined) {
      this.i += n.length;
      const digits = n.replace(/_/g, "").replace(/^\+/, "");
      const rusty = digits.replace(/(?:[iu](?:8|16|32|64|128|size)|(?<!^-?0[xX][0-9a-fA-F]*)f(?:32|64))$/, "");
      const bare = /^-?0[xX]/.test(rusty) ? rusty.replace(/[lLuUn]+$/, "") : rusty.replace(/[lLuUdDfFmMn]+$/, "");
      if (/^-?(?:0[xX][0-9a-fA-F]+|\d+)$/.test(bare) && has("int") !== undefined) return int(bare.startsWith("-") ? -BigInt(bare.slice(1)) : BigInt(bare));
      if (has("float") === undefined) throw new Unknown();
      return float(bare.startsWith("-") ? -Number(bare.slice(1)) : Number(bare));
    }
    const object = options.find((m) => m.t === "map" && m.fields !== undefined) as { fields: ObjectField[] } | undefined;
    const maker = object === undefined ? undefined : MAKER.exec(rest)?.[0];
    if (maker !== undefined) {
      this.i += maker.length;
      return this.struct(")", object!.fields, false);
    }
    const go = GO_TYPE.exec(rest)?.[0];
    const open = go ?? COLLECTION.exec(rest)?.[0];
    if (open === undefined) throw new Unknown();
    this.i += open.length;
    this.typed ||= go !== undefined && go !== "{";
    const close = CLOSER[open.at(-1)!]!;
    const into = options.find((m) => m.t === "list" || m.t === "set" || m.t === "map") ?? (has("bytes") && type !== undefined ? BYTES : undefined);
    if (type !== undefined && into === undefined) throw new Unknown();
    if (into === BYTES) return bytes(Uint8Array.from((this.items(close, into.of) as { v: string }[]).map((x) => Number(x.v))));
    if (this.typed && into?.t === "map" && into.fields !== undefined) return this.struct(close, into.fields, true);
    if (into?.t === "map" || (into === undefined && this.pairs())) {
      const entries: [Canonical, Canonical][] = [];
      let names = false;
      if (close === "}" && into?.fields !== undefined && this.inOrder()) {
        // `{"pen", 2}` in C++: the fields in their order.
        for (const f of into.fields) {
          if (this.closed(close)) return entriesOf(entries, { object: true });
          entries.push([str(f.name), this.value(f.type)]);
          this.comma(close);
        }
      }
      while (!this.closed(close)) {
        // `{{"a", 1}, {"b", 2}}` in C++.
        if (this.s[this.i] === "{" && into?.t === "map" && into.fields === undefined) {
          this.i++;
          const key = this.value(into.key);
          this.comma("}");
          entries.push([key, this.value(into.value)]);
          if (!this.closed("}")) throw new Unknown();
          this.comma(close);
          continue;
        }
        // `name: 1` in Ruby and JavaScript and `.name = 1` in C++, where the key is a word.
        if (/^\.[A-Za-z_]\w*\s*=/.test(this.s.slice(this.i, this.i + 80))) this.i++;
        const word = /^([A-Za-z_]\w*)\s*(?::(?!:)|=(?![=>]))/.exec(this.s.slice(this.i, this.i + 80));
        const key = word === null ? this.value(into?.key) : str(word[1]!);
        names ||= word !== null;
        if (word !== null) this.i += word[1]!.length;
        this.space();
        const sep = /^(?:=>|=|:|,|to\b)/.exec(this.s.slice(this.i, this.i + 3));
        if (sep === null) throw new Unknown();
        this.i += sep[0].length;
        const field = into?.fields?.find((f) => key.t === "str" && f.name === key.v);
        entries.push([key, this.value(field?.type ?? into?.value)]);
        this.comma(close);
      }
      return entriesOf(entries, names || into?.object ? { object: true } : {});
    }
    const items = this.items(close, into?.of);
    return into?.t === "set" ? set(items) : list(items);
  }

  /** The members of a list written as the last arguments of a call. */
  rest(of: CanonicalType): Canonical[] {
    return this.items(")", of);
  }

  private items(close: string, of: CanonicalType | undefined): Canonical[] {
    const items: Canonical[] = [];
    while (!this.closed(close)) {
      items.push(this.value(of));
      this.space();
      // A set in Go is a map without values: `map[string]struct{}{"a": {}}`.
      if (this.typed && this.s[this.i] === ":") this.i = expressionEnd(this.s, this.i + 1);
      this.comma(close);
    }
    return items;
  }

  /**
   * The fields of `Line{Name: "pen"}`, `Line{"pen", 2}` and `Line(name: "pen")`. In a Go literal (`zero`) one that
   * is not given has its zero value; a constructor names every field, because its parameters may have another order.
   */
  private struct(close: string, fields: readonly ObjectField[], zero: boolean): Canonical {
    const given = new Map<ObjectField, Canonical>();
    while (!this.closed(close)) {
      const word = this.word();
      const field = word === undefined ? (zero ? fields[given.size] : undefined) : fields.find((f) => plainWord(f.name) === plainWord(word));
      if (field === undefined) throw new Unknown();
      given.set(field, this.value(field.type));
      this.comma(close);
    }
    return entriesOf(fields.map((f): [Canonical, Canonical] => [str(f.name), given.get(f) ?? (zero ? zeroOf(f.type) : missing(f.type))]), { object: true });
  }

  /** The name in front of a value, `name: 1` or `name = 1`; it is read over. */
  word(known?: readonly string[]): string | undefined {
    const m = /^([A-Za-z_]\w*)\s*(?::(?!:)|=(?![=>]))/.exec(this.s.slice(this.i, this.i + 80));
    if (m === null || known?.includes(m[1]!) === false) return undefined;
    this.i += m[0].length;
    return m[1]!;
  }

  /** Whether the collection that was just opened holds keys and values. */
  pairs(): boolean {
    const from = this.i;
    try {
      this.space();
      if (/^[A-Za-z_]\w*\s*:(?!:)/.test(this.s.slice(this.i, this.i + 80))) return true;
      this.value(undefined);
      this.space();
      return /^(?:=>|:(?!:))/.test(this.s.slice(this.i, this.i + 2));
    } catch (e) {
      if (!(e instanceof Unknown)) throw e;
      return false;
    } finally {
      this.i = from;
    }
  }

  /** Whether the braces that were just opened hold values without names. */
  inOrder(): boolean {
    const from = this.i;
    try {
      this.value(undefined);
      this.space();
      return /[,}]/.test(this.s[this.i] ?? "");
    } catch (e) {
      if (!(e instanceof Unknown)) throw e;
      return false;
    } finally {
      this.i = from;
    }
  }

  closed(close: string): boolean {
    this.space();
    if (this.s[this.i] !== close) {
      if (this.i >= this.s.length) throw new Unknown();
      return false;
    }
    this.i++;
    return true;
  }

  comma(close: string): void {
    this.space();
    if (this.s[this.i] === ",") this.i++;
    else if (this.s[this.i] !== close) throw new Unknown();
  }
}

/** Names and types of the fields of the struct whose body starts at `i`, just after its "{"; and where it ends. */
function goFields(s: string, i: number): { fields: { name: string; type: string }[]; end: number } {
  const fields: { name: string; type: string }[] = [];
  const end = s.length;
  while (i < end) {
    const names = /^(?:\s|\/\/[^\n]*|;)*(\w+(?:\s*,\s*\w+)*)[ \t]+/.exec(s.slice(i, i + 400));
    if (names === null) break;
    i += names[0].length;
    const from = i;
    for (let depth = 0; i < end && (depth > 0 || !/[\n;}]/.test(s[i]!)); i++) depth += "([{".includes(s[i]!) ? 1 : ")]}".includes(s[i]!) ? -1 : 0;
    fields.push(...names[1]!.split(/\s*,\s*/).map((name) => ({ name, type: s.slice(from, i).trim() })));
  }
  return { fields, end: s.indexOf("}", i) + 1 };
}

/** The fields of a struct type: written out, or by the name of a type declared in the same text. */
function goStruct(s: string, type: string): { name: string; type: string }[] {
  if (/^struct\s*\{/.test(type)) return goFields(type, type.indexOf("{") + 1).fields;
  const name = /^\*?(\w+)$/.exec(type)?.[1];
  const declared = name === undefined ? null : new RegExp(`\\b${name}\\s+struct\\s*\\{`).exec(s);
  return declared === null ? [] : goFields(s, declared.index + declared[0].length).fields;
}

/**
 * The rows of the table a Go test walks through around the call at `at`:
 * `for _, tt := range tests`, where the call gets `tt.in`. Each row tells where
 * the values are, by the names the call uses.
 */
function goRows(s: string, at: number, args: string): RowValues[] {
  const used = new Set([...args.matchAll(/(?<![\w.])[A-Za-z_]\w*/g)].map((m) => m[0]));
  const before = s.slice(0, at);
  const loop = [...before.matchAll(/\bfor\s+(\w+)(?:\s*,\s*(\w+))?\s*:=\s*range\s+/g)].filter((m) => used.has(m[1]!) || used.has(m[2] ?? "")).at(-1);
  /** Where the value given to a variable starts. */
  const valueOf = (name: string): number | undefined => {
    const m = [...before.matchAll(new RegExp(`\\b${name}\\s*(?::=|=(?!=))\\s*`, "g"))].at(-1);
    return m === undefined ? undefined : m.index + m[0].length;
  };
  const locals: RowValues = new Map();
  for (const name of used) {
    const place = name === loop?.[1] || name === loop?.[2] ? undefined : valueOf(name);
    if (place !== undefined) locals.set(name, place);
  }
  if (loop === undefined) return [locals];
  const from = loop.index + loop[0].length;
  const variable = /^(\w+)\s+\{/.exec(s.slice(from, from + 80))?.[1];
  let i = variable === undefined ? from : valueOf(variable);
  if (i === undefined) return [locals];
  const head = /^(\[(?:\d+|\.{3})?\]|map\[[\w.*]+\])\s*(struct\s*\{)?/.exec(s.slice(i, i + 80));
  if (head === null) return [locals];
  const typeFrom = i + head[1]!.length;
  i = head[2] === undefined ? s.indexOf("{", i) : goFields(s, i + head[0].length).end;
  const type = s.slice(typeFrom, i).trim();
  const bind = (row: RowValues, name: string, type: string, place: number | "zero"): void => {
    row.set(name, place);
    const fields = goStruct(s, type);
    const open = place === "zero" ? null : /^&?[\w.]*(?:struct\s*\{[^{}]*\})?\{/.exec(s.slice(place, place + 400));
    if (fields.length === 0 || (open === null && place !== "zero")) return;
    const given = new Map<string, number>();
    if (open !== null) {
      members(place as number + open[0].length, (key, value) => given.set(key ?? fields[given.size]?.name ?? "", value));
    }
    for (const f of fields) bind(row, `${name}.${f.name}`, f.type, given.get(f.name) ?? "zero");
  };
  /** Calls `each` for every member of the literal that was just opened, with the place of its key when it has one. */
  const members = (start: number, each: (key: string | undefined, value: number, keyAt?: number) => void): void => {
    const v = new Values(s, start);
    for (v.space(); v.i < s.length && s[v.i] !== "}"; v.space()) {
      const first = v.i;
      const end = expressionEnd(s, first);
      if (s[end] === ":") {
        v.i = end + 1;
        v.space();
        each(s.slice(first, end).trim(), v.i, first);
        v.i = expressionEnd(s, v.i);
      } else {
        each(undefined, first);
        v.i = end;
      }
      if (s[v.i] === ",") v.i++;
    }
  };
  const rows: RowValues[] = [];
  members(i + 1, (_, value, keyAt) => {
    const row: RowValues = new Map(locals);
    if (keyAt !== undefined) row.set(loop[1]!, keyAt);
    if (loop[2] !== undefined) bind(row, loop[2], type, value);
    rows.push(row);
  });
  return rows;
}

/** Argument lists of the calls to `name` whose arguments are all plain values of the declared types. `optional` marks parameters without a type that a call may leave out. */
export function literalCalls(text: string, name: string, types: readonly (CanonicalType | undefined)[], names: readonly string[] = [], optional: readonly boolean[] = []): { calls: Canonical[][]; skipped: number } {
  const calls: Canonical[][] = [];
  let skipped = 0;
  const call = new RegExp(`(?<![\\w$])${name.replace(/[^\w]/g, "\\$&")}\\s*(?:<[\\w<>,?\\s]*>)?\\s*\\(`, "g");
  const read = (at: number, row: RowValues): Canonical[] => {
    const v = new Values(text, at, row);
    const args: (Canonical | undefined)[] = [];
    for (let next = 0; !v.closed(")"); next++) {
      const word = v.word(names);
      const at = word === undefined ? next : names.indexOf(word);
      const type = types[at];
      if (at >= types.length || args[at] !== undefined) throw new Unknown();
      const from = v.i;
      try {
        args[at] = v.value(type);
        if (text.startsWith("...", v.i)) v.i += 3;
        v.comma(")");
      } catch (e) {
        // The last list may be given member by member: Join("a", "b").
        if (!(e instanceof Unknown) || type?.t !== "list" || at < types.length - 1) throw e;
        v.i = from;
        args[at] = list(v.rest(type.of));
        break;
      }
    }
    return types.map((type, i) => args[i] ?? (optional[i] ? undef : missing(type)));
  };
  const go = /^func\s/m.test(text);
  for (const m of text.matchAll(call)) {
    const at = m.index + m[0].length;
    const rows = go ? goRows(text, m.index, text.slice(at, at + 400).split("\n", 1)[0]!) : [];
    for (const row of rows.length === 0 ? [new Map()] : rows) {
      try {
        calls.push(read(at, row));
      } catch (e) {
        if (!(e instanceof Unknown)) throw e;
        skipped++;
      }
    }
  }
  return { calls, skipped };
}
