// What a writer cannot see in the original and pays for later: settings of a
// well-known library, and habits that make a port slow. Each number was measured
// on 2026-12-27, and a line appears only when the code has the construct.

interface Advice {
  /** Finds the construct in the original. */
  find: RegExp;
  text: string;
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
  { find: /\.shift\(\)|\.pop\(0\)/, text: "A list that loses its first item is a `VecDeque`: `remove(0)` moves all the others each time." },
];

const BY_TARGET: Readonly<Partial<Record<string, readonly Advice[]>>> = { rust: RUST };

/** The advice for a port of this code in the language `target`. */
export const adviceFor = (target: string, code: string): string[] => (BY_TARGET[target] ?? []).filter((a) => a.find.test(code)).map((a) => a.text);
