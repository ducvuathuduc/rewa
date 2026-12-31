// Texts that fit a regular expression. A program that starts with a pattern
// turns random text away at the door, and then nothing behind the pattern is
// ever compared. The patterns come from programs in many languages, so this
// reads what their dialects share and passes over the rest: a text that does
// not fit after all is one more input, not a mistake.

import { Prng } from "./prng.js";
import type { CanonicalType } from "./types.js";

const WORD = "abcxyzABZ019_";
const DIGIT = "0123456789";
const SPACE = " ";
/** What `.` and an excluding class pick from; the combining mark stands alone so it counts as one. */
const ANY = "\u0301ab1 -Z.,/:_@é";
/** Letters, with vowel signs kept on the letter they belong to: one choice is one letter with its marks. */
const ALPHA = "abcxyzABZé";
const LETTER = `${ALPHA}किस्त्रीสรุปน้ำe\u0301`;
/** Repeats of `*`, `+` and `{2,}` beyond the least number, and the longest repeat written out. */
const MORE = 3;
const LONGEST = 64;
const MAX_LENGTH = 400;

const CLASSES: Record<string, string> = { d: DIGIT, w: WORD, s: SPACE, h: SPACE, v: "\n", D: "ab -Z", W: " -.,/:@", S: "ab1-Z", H: "ab1", V: "ab1", R: "\n", X: "a" };
const CONTROL: Record<string, string> = { n: "\n", t: "\t", r: "\r", f: "\f", e: "\x1b", a: "\x07", "0": "\0" };
const POSIX: Record<string, string> = { alpha: ALPHA, digit: DIGIT, alnum: WORD.replace("_", ""), space: SPACE, upper: "ABXYZ", lower: "abxyz", punct: "-.,/:;!?", word: WORD, xdigit: "0123456789abcdefABCDEF", blank: SPACE };
/** Unicode groups by the first letter of their name: `\p{L}`, `\p{Lu}`, `\p{Nd}`. */
const group = (name: string): string => (/^(?:Lu|Upper)/.test(name) ? "ABXÉ" : /^(?:Ll|Lower)/.test(name) ? "abxé" : /^(?:N|Digit|IsDigit)/.test(name) ? DIGIT : /^(?:Z|White|IsWhite|Space)/.test(name) ? SPACE : /^(?:P|S)/.test(name) ? "-.,!?" : LETTER);

type Node =
  | { kind: "text"; of: string }
  | { kind: "either"; of: Node[] }
  | { kind: "row"; of: Node[] }
  | { kind: "group"; of: Node; n: number; name?: string }
  | { kind: "same"; as: number | string }
  | { kind: "repeat"; of: Node; min: number; max: number };

class Reader {
  private i = 0;
  private groups = 0;

  constructor(private readonly s: string) {}

  read(): Node {
    const row = this.either();
    if (this.i < this.s.length) this.i++; // A closing bracket too many.
    return row;
  }

  private either(): Node {
    const of = [this.row()];
    while (this.s[this.i] === "|") {
      this.i++;
      of.push(this.row());
    }
    return of.length === 1 ? of[0]! : { kind: "either", of };
  }

  private row(): Node {
    const of: Node[] = [];
    while (this.i < this.s.length && this.s[this.i] !== "|" && this.s[this.i] !== ")") {
      const one = this.one();
      if (one !== undefined) of.push(this.repeated(one));
    }
    return { kind: "row", of };
  }

  private one(): Node | undefined {
    const c = this.s[this.i++]!;
    if (c === "^" || c === "$") return undefined;
    if (c === ".") return { kind: "text", of: ANY };
    if (c === "[") return { kind: "text", of: this.set() };
    if (c === "\\") return this.escape();
    if (c !== "(") return { kind: "text", of: String.fromCodePoint(this.s.codePointAt(this.i - 1)!) === c ? c : ((this.i += 1), String.fromCodePoint(this.s.codePointAt(this.i - 2)!)) };
    const open = /^\?(?:P?<([A-Za-z_]\w*)>|'(\w+)'|P=(\w+)\)|([a-zA-Z-]*):|([a-zA-Z-]+)\)|(<?[=!])|>|#[^)]*\))/.exec(this.s.slice(this.i));
    if (open === null) return this.inside({ n: ++this.groups });
    this.i += open[0].length;
    const [all, name, quoted, again, , , look] = open;
    if (again !== undefined) return { kind: "same", as: again };
    if (all.endsWith(")")) return undefined; // `(?i)` or a comment.
    if (name !== undefined || quoted !== undefined) return this.inside({ n: ++this.groups, name: name ?? quoted });
    const held = this.inside({ n: 0 });
    // What must stand beside a text, or must not, is not part of it.
    return look === undefined ? held : undefined;
  }

  private inside(o: { n: number; name?: string }): Node {
    const of = this.either();
    this.i++;
    return { kind: "group", of, ...o };
  }

  private escape(): Node | undefined {
    const rest = this.s.slice(this.i);
    const c = rest[0] ?? "\\";
    this.i++;
    if (/[AZzbBG<>]/.test(c)) return undefined;
    if (/[1-9]/.test(c)) return { kind: "same", as: Number(c) };
    const again = /^k(?:<(\w+)>|\{(\w+)\}|'(\w+)')/.exec(rest);
    if (again !== null) {
      this.i += again[0].length - 1;
      return { kind: "same", as: again[1] ?? again[2] ?? again[3]! };
    }
    if (rest.startsWith("Q")) {
      const end = rest.indexOf("\\E");
      const text = rest.slice(1, end < 0 ? undefined : end);
      this.i += text.length + (end < 0 ? 0 : 2);
      return { kind: "row", of: [...text].map((of): Node => ({ kind: "text", of })) };
    }
    return { kind: "text", of: this.escaped(rest) };
  }

  /** The characters one escape stands for; moves behind it (its first letter is read already). */
  private escaped(rest: string): string {
    const code = /^(?:u\{([\da-fA-F]+)\}|x\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|x([\da-fA-F]{2}))/.exec(rest);
    if (code !== null) {
      this.i += code[0].length - 1;
      const n = Number.parseInt(code[1] ?? code[2] ?? code[3] ?? code[4]!, 16);
      return n <= 0x10ffff ? String.fromCodePoint(n) : "a";
    }
    const named = /^([pP])(?:\{\^?([\w=]+)\}|(\w))/.exec(rest);
    if (named !== null) {
      this.i += named[0].length - 1;
      return named[1] === "P" ? ANY : group((named[2] ?? named[3]!).replace(/^.*=/, ""));
    }
    return CLASSES[rest[0]!] ?? CONTROL[rest[0]!] ?? rest[0] ?? "\\";
  }

  /** `[...]`: the characters to pick from. */
  private set(): string {
    const not = this.s[this.i] === "^";
    if (not) this.i++;
    let out = "";
    let from: string | undefined;
    for (let first = true; this.i < this.s.length && (first || this.s[this.i] !== "]"); first = false) {
      const posix = /^\[:\^?(\w+):\]/.exec(this.s.slice(this.i));
      if (posix !== null) {
        this.i += posix[0].length;
        out += POSIX[posix[1]!] ?? "a";
        continue;
      }
      const at = this.s[this.i++]!;
      if (at === "-" && from !== undefined && this.s[this.i] !== "]" && this.i < this.s.length) {
        const c = this.s[this.i++]!;
        const to = c === "\\" ? (this.i++, this.escaped(this.s.slice(this.i - 1))) : c;
        out += range(from, to);
        from = undefined;
        continue;
      }
      const chars = at === "\\" ? (this.i++, this.escaped(this.s.slice(this.i - 1))) : at;
      out += chars;
      from = [...chars].length === 1 ? chars : undefined;
    }
    this.i++;
    if (!not) return out === "" ? "a" : out;
    return [...ANY, ...WORD].filter((c) => !out.includes(c)).join("") || "~";
  }

  private repeated(of: Node): Node {
    const m = /^(?:([*+?])|\{(\d*)(,?)(\d*)\})[?+]?/.exec(this.s.slice(this.i));
    if (m === null || (m[1] === undefined && m[2] === "" && m[4] === "")) return of;
    this.i += m[0].length;
    if (m[1] !== undefined) return { kind: "repeat", of, min: m[1] === "+" ? 1 : 0, max: m[1] === "?" ? 1 : MORE };
    const min = Math.min(Number(m[2] || 0), LONGEST);
    return { kind: "repeat", of, min, max: m[3] === "" ? min : m[4] === "" ? min + MORE : Math.min(Number(m[4]), LONGEST) };
  }
}

/** Both ends of `a-z`, their neighbours and one between. */
function range(from: string, to: string): string {
  const [a, b] = [from.codePointAt(0)!, to.codePointAt(0)!];
  if (b < a) return from;
  return [...new Set([a, Math.min(a + 1, b), (a + b) >> 1, Math.max(b - 1, a), b])].filter((n) => n < 0xd800 || n > 0xdfff).map((n) => String.fromCodePoint(n)).join("");
}

const alike = new Map<string, readonly string[]>();
/** The values of a type to choose from, when it does not take every one: those it names, or some that fit its pattern. */
export function allowed(type: CanonicalType): readonly string[] | undefined {
  if (type.t !== "str" || type.like === undefined) return "values" in type ? type.values : undefined;
  let texts = alike.get(type.like);
  if (texts === undefined) {
    const rng = new Prng(1);
    texts = [...new Set(Array.from({ length: 24 }, (_, n) => matching(type.like!, rng, n < 12 ? n : undefined)))].slice(0, 12);
    alike.set(type.like, texts);
  }
  return texts;
}

/** The longest list of characters or ways written out one by one. */
const FEW = 12;

/** The choices a text node offers: a letter and the marks that follow it stay one choice. */
function choices(of: string): string[] {
  const out: string[] = [];
  for (const c of of) {
    if (out.length > 0 && /\p{M}/u.test(c)) out[out.length - 1] += c;
    else out.push(c);
  }
  return out;
}

/**
 * A text the pattern accepts, as far as its dialect is known here. With `turn`
 * 0, 1, 2 ... every one of a few ways and characters gets its turn: `[smhd]`
 * gives the four units, not three of them by luck.
 */
export function matching(pattern: string, rng: Prng, turn?: number): string {
  const groups = new Map<number | string, string>();
  const pick = <T>(items: readonly T[]): T => (turn !== undefined && items.length <= FEW ? items[turn % items.length]! : rng.pick(items));
  const write = (n: Node): string => {
    switch (n.kind) {
      case "text":
        return pick(choices(n.of));
      case "either":
        return write(pick(n.of));
      case "row":
        return n.of.map(write).join("");
      case "group": {
        const text = write(n.of);
        if (n.n > 0) groups.set(n.n, text);
        if (n.name !== undefined) groups.set(n.name, text);
        return text;
      }
      case "same":
        return groups.get(n.as) ?? "";
      case "repeat": {
        // Both ends of `{3,20}` as often as anything between them.
        const times = n.max > n.min + MORE && rng.nextBool() ? rng.pick([n.min, n.max]) : rng.intIn(n.min, n.max);
        let out = "";
        for (let i = 0; i < times && out.length < MAX_LENGTH; i++) out += write(n.of);
        return out;
      }
    }
  };
  return write(new Reader(pattern).read());
}
