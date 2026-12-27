// A function that REWA compared says something about the program only when the
// program uses it. A port may hold one that is right and that nothing calls,
// while its server does the same work in another place. This looks for the
// names in the text of the port, so it takes no compiler and little time.

import { bodyOf } from "../adapters/lang/literals.js";

const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|specs?)\/|[._-](?:test|spec)\.\w+$|Tests?\.\w+$/;
/** Lines that only bring a name in or hand it to other files. */
const PASSED_ON = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?(?:use|mod)\b[^;]*;|^[ \t]*(?:import|export)\b[^;\n(]*\bfrom\b.*$|^[ \t]*from[ \t]+\S+[ \t]+import[ \t]+(?:\([^)]*\)|.*$)|^[ \t]*export\s*\{[^}]*\}|\bmodule\.exports\s*=\s*\{[^{}()]*\}/gm;
const COMMENT = /\/\*[\s\S]*?\*\/|^[ \t]*(?:\/\/|#(?!\[|include|define)).*$/gm;
const code = (text: string): string => text.replace(/^[ \t]*#\[cfg\(test\)\]\s*mod\b[\s\S]*/m, "").replace(COMMENT, "").replace(PASSED_ON, "");

/** `deepQuery`, `deep_query` and `DeepQuery` are one name. */
const plain = (name: string): string => name.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
/** `Math.round` is no use of a function `round` of the program. */
const NOT_BUILT_IN = String.raw`(?<![\w$]|\b(?:Math|math|Number|String|Array|Object|JSON|console)\.)`;
/** A name in front of `::` is a module or a type. */
const NAME = new RegExp(String.raw`${NOT_BUILT_IN}[\p{L}_$][\p{L}\p{N}_$]*(?![\p{L}\p{N}_$]|::)`, "gu");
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

/**
 * The functions among `names` that nothing in the port uses although other code of the original calls them. Both
 * programs are given as the text of each file.
 */
export function unusedInPort(names: readonly string[], port: ReadonlyMap<string, string>, original: ReadonlyMap<string, string>): string[] {
  const plainTexts = (texts: ReadonlyMap<string, string>): Map<string, string> => new Map([...texts].filter(([f]) => !TEST_FILE.test(f)).map(([f, t]) => [f, code(t)]));
  const [there, before] = [plainTexts(port), plainTexts(original)];
  const [inPort, inOriginal] = [namesIn(there), namesIn(before)];
  /** Whether a piece of the program outside of the function itself fits. */
  const outside = (texts: ReadonlyMap<string, string>, at: { ways: Set<string>; files: Set<string> }, fits: (way: string) => RegExp): boolean =>
    [...at.files].some((f) => [...at.ways].some((way) => fits(way).test([...at.ways].reduce((text, w) => bodyOf(text, w)?.split("\n").reduce((t, line) => t.replace(line, ""), text) ?? text, texts.get(f)!))));
  return names.filter((name) => {
    const [own, was] = [inPort.get(plain(name)), inOriginal.get(plain(name))];
    if (own === undefined || was === undefined || own.count > MANY) return false;
    const word = (way: string): string => way.replace(/\$/g, "\\$&");
    return !outside(there, own, (way) => new RegExp(`${NOT_BUILT_IN}${word(way)}(?![\\w$]|::)`)) && outside(before, was, (way) => new RegExp(`${NOT_BUILT_IN}${word(way)}\\s*\\(|\\(\\s*${word(way)}\\s*\\)`));
  });
}
