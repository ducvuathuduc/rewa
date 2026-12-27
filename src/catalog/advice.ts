// What a writer cannot see in the original and pays for later: settings of a
// well-known library, and habits that make a port slow. Each number was measured
// on 2026-12-27, and a line appears only when the code has the construct.

import { CRATES } from "./crates.js";

interface Advice {
  /** Finds the construct in the original. */
  find: RegExp;
  text: string;
  /** Only for originals in these languages. */
  from?: readonly string[];
}

const PATTERN = /new RegExp\(|\.(?:match|matchAll|replace|replaceAll|split|search|test|exec)\(|\bre\.(?:compile|match|fullmatch|search|sub|split|findall|finditer)\(|preg_\w+\(|Regex(?:p)?\b/;

const RUST: readonly Advice[] = [
  {
    find: /\bJSON\.(?:parse|stringify)\(|\bjson\.(?:loads?|dumps?)\(|json_(?:en|de)code\(/,
    text: '`serde_json` reads about one computed number in ten wrong in the last digit and sorts the keys of an object. Write `serde_json = { version = "1", features = ["float_roundtrip", "preserve_order"] }`.',
  },
  {
    find: PATTERN,
    text: 'Compile a pattern once, not at each call: `static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\\w+").unwrap());`. In a loop it is some hundred times slower.',
  },
  { find: /\(\?<?[=!]|\\[1-9]/, text: "The crate `regex` has no look-around and no back-references. Take `fancy-regex` for such a pattern, or test it in code." },
  { find: /\bconsole\.log\(|\bprocess\.stdout\.write\(|\bprint\(|\bsys\.stdout\.write\(|\becho\b/, text: "Write longer output through one `BufWriter::new(io::stdout().lock())` and call `flush` before the program ends. `println!` for each line is about ten times slower." },
  {
    from: ["python", "ruby"],
    find: /\bint\b|\/\/|\*\*|\bsum\(|\.to_i\b|\bInteger\b/,
    text: "Whole numbers of the original have no limit, an `i64` ends at 64 bits. Write `overflow-checks = true` under `[profile.release]` in Cargo.toml: the program then stops there and does not go on with a wrong number. Take `num-bigint` where the original really counts further.",
  },
  { find: /\.shift\(\)|\.pop\(0\)/, text: "A list that loses its first item is a `VecDeque`: `remove(0)` moves all the others each time." },
];

const BY_TARGET: Readonly<Partial<Record<string, readonly Advice[]>>> = { rust: RUST };

/** The advice for a port of this code from one language to another. */
export const adviceFor = (source: string, target: string, code: string): string[] =>
  (BY_TARGET[target] ?? []).filter((a) => (a.from === undefined || a.from.includes(source)) && a.find.test(code)).map((a) => a.text);

/** What takes the place of the outside libraries of an original, where somebody has compared the two. */
export function librariesFor(source: string, target: string, packages: readonly string[]): string[] {
  if (target !== "rust") return [];
  const registry = /^(?:type|java)script$/.test(source) ? "npm" : source === "python" ? "pypi" : undefined;
  return CRATES.filter((c) => c.registry === registry && packages.some((p) => p === c.package || p.startsWith(`${c.package}/`))).map((c) => `${c.package}: ${c.crate}${c.version === "" ? "" : ` ${c.version}`}, ${c.use}.${c.note === "" ? "" : ` ${c.note}`}`);
}
