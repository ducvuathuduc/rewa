// A function that REWA compared says something about the program only when the
// program uses it. A port may hold one that is right and that nothing calls,
// while its server does the same work in another place. This looks for the
// names in the text of the port, so it takes no compiler and little time.

import { blockAt } from "./units.js";

const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?)\/|[._-](?:test|spec)\.\w+$|Tests?\.\w+$/;
/** Lines that only bring a name in or hand it to other files. */
const PASSED_ON = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?(?:use|mod)\b[^;]*;|^[ \t]*(?:import|export)\b[^;\n(]*\bfrom\b.*$|^[ \t]*from[ \t]+\S+[ \t]+import[ \t]+(?:\([^)]*\)|.*$)|^[ \t]*export\s*\{[^}]*\}|\bmodule\.exports\s*=\s*\{[^{}()]*\}/gm;
/** In these languages `//` starts a comment anywhere; in Python, Ruby, Elixir and Perl it is an operator or a literal. */
const SLASH_COMMENTS = /\.(?:[cm]?[jt]sx?|vue|svelte|java|kt|kts|scala|groovy|cs|php|dart|go|rs|c|cc|cpp|cxx|h|hh|hpp|hxx|swift|zig|proto)$/i;
/** In these languages `#` starts a comment anywhere; `#[` stays (PHP attributes) and `$#` stays (Perl). */
const HASH_COMMENTS = /\.(?:py|rb|php|pl|pm|exs?|r)$/i;
/** A text and a comment. What looks like the begin of a comment may stand in a text: `"image/*"`. `quoted`: what may stand between single quotes. */
const textOrComment = (quoted: string, slash: boolean, hash: boolean): RegExp => {
  const line = [slash ? String.raw`\/\/[^\n]*` : String.raw`^[ \t]*\/\/.*$`, hash ? String.raw`(?<!\$)#(?!\[)[^\n]*` : String.raw`^[ \t]*#(?!\[|include|define).*$`].join("|");
  return new RegExp(String.raw`("(?:\\[\s\S]|[^"\\])*"|'(?:\\[^\n]|[^'\\\n])${quoted}'|${"`"}(?:\\[\s\S]|[^${"`"}\\])*${"`"})|\/\*[\s\S]*?\*\/|${line}`, "gm");
};
/** In these languages a text may stand between single quotes. In the others one character does, and Rust begins a lifetime with one. */
const SINGLE_QUOTED = /\.(?:[cm]?[jt]sx?|vue|svelte|py|php|rb|dart|lua|p[lm]|exs?|groovy)$/;
const patternFor = (file: string): RegExp => textOrComment(SINGLE_QUOTED.test(file) ? "*" : "", SLASH_COMMENTS.test(file), HASH_COMMENTS.test(file));
/** A module of tests ends with the brace below its first line. */
const TESTS = /^([ \t]*)#\[cfg\(test\)\]\s*mod\b[^{;]*(?:;|\{(?:[\s\S]*?^\1\}|[\s\S]*))/gm;
/** The text of a file without its tests, its comments and the lines that only bring names in. A name that comes in as another one stays when the file uses that. */
function code(file: string, text: string): string {
  const all = text.replace(TESTS, "").replace(patternFor(file), (_, kept: string | undefined) => kept ?? "");
  const rest = all.replace(PASSED_ON, "");
  const renamed = [...all.matchAll(PASSED_ON)].flatMap(([line]) => [...line.matchAll(/([\w$]+)\s+as\s+([\w$]+)/g)]).filter((m) => new RegExp(String.raw`(?<![\w$])${escaped(m[2]!)}(?![\w$])`).test(rest));
  return [rest, ...renamed.map((m) => m[1]!)].join("\n");
}

/** `deepQuery`, `deep_query` and `DeepQuery` are one name. */
const plain = (name: string): string => name.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
/** `Math.round` is no use of a function `round` of the program. */
const NOT_BUILT_IN = String.raw`(?<![\w$]|\b(?:Math|math|Number|String|Array|Object|JSON|console)\.)`;
/** A name in front of `::` is a module or a type, but `parse::<T>(x)` calls a function. */
const NAME = new RegExp(String.raw`${NOT_BUILT_IN}[\p{L}_$][\p{L}\p{N}_$]*(?![\p{L}\p{N}_$]|::(?!<))`, "gu");
/** A name that stands in more places than this is used somewhere. */
const MANY = 6;

/** Each name of a program with the ways to write it and the files it stands in. */
function namesIn(texts: ReadonlyMap<string, string>): Map<string, { count: number; ways: Set<string>; files: Set<string> }> {
  const out = new Map<string, { count: number; ways: Set<string>; files: Set<string> }>();
  for (const [file, text] of texts) {
    for (const [word] of text.matchAll(NAME)) {
      const known = out.get(plain(word)) ?? { count: 0, ways: new Set(), files: new Set() };
      known.count++;
      known.ways.add(word);
      known.files.add(file);
      out.set(plain(word), known);
    }
  }
  return out;
}

const escaped = (way: string): string => way.replace(/\$/g, "\\$&");
/** A line in which a function is written, by its word for that or by the type in front of its name. `match parse(x) {` only calls it. */
const written = (way: string): RegExp => new RegExp(String.raw`\b(?:fn|func|function\*?|def|fun|sub|const|let|var|val)\s+(?:\([^)]*\)\s*)?(?:self\.)?${escaped(way)}(?![\w$])|^[ \t]*(?!(?:return|match|if|while|for|switch|else|throw|new|yield|await|case|in|do|not|and|or)\b)(?:[\w<>\[\],.?*&:]+[ \t]+)+${escaped(way)}[ \t]*\([^;]*(?:\{|=>.*)[ \t]*$`);
/** The text without the function itself: what it calls inside of itself is no use of it. */
function withoutItself(text: string, way: string): string {
  const at = text.split(/\r?\n/).findIndex((l) => written(way).test(l));
  return at < 0 ? text : text.replace(/\r\n/g, "\n").replace(blockAt(text, at), "");
}

/**
 * The functions among `names` that nothing in the port uses although other code of the original calls them. Both
 * programs are given as the text of each file.
 */
export function unusedInPort(names: readonly string[], port: ReadonlyMap<string, string>, original: ReadonlyMap<string, string>): string[] {
  const plainTexts = (texts: ReadonlyMap<string, string>): Map<string, string> => new Map([...texts].filter(([f]) => !TEST_FILE.test(f)).map(([f, t]) => [f, code(f, t)]));
  const [there, before] = [plainTexts(port), plainTexts(original)];
  const [inPort, inOriginal] = [namesIn(there), namesIn(before)];
  /** Whether a piece of the program outside of the function itself fits. */
  const outside = (texts: ReadonlyMap<string, string>, at: { ways: Set<string>; files: Set<string> }, fits: (way: string) => RegExp): boolean =>
    [...at.files].some((f) => [...at.ways].some((way) => fits(way).test([...at.ways].reduce(withoutItself, texts.get(f)!))));
  return names.filter((name) => {
    const [own, was] = [inPort.get(plain(name)), inOriginal.get(plain(name))];
    if (own === undefined || was === undefined || own.count > MANY) return false;
    return !outside(there, own, (way) => new RegExp(`${NOT_BUILT_IN}${escaped(way)}(?![\\w$]|::(?!<))`)) && outside(before, was, (way) => new RegExp(`${NOT_BUILT_IN}${escaped(way)}\\s*\\(|\\(\\s*${escaped(way)}\\s*\\)`));
  });
}
