// Source code as text, for what REWA reads in it without a compiler: comments
// are gone, texts are known as texts, and every place stays where it was.

export type Family = "script" | "python" | "go" | "java" | "ruby" | "php" | "csharp";
const FAMILIES: readonly [RegExp, Family][] = [[/\.[cm]?[jt]sx?$/, "script"], [/\.py$/, "python"], [/\.go$/, "go"], [/\.(?:java|kt)$/, "java"], [/\.(?:rb|ru)$/, "ruby"], [/\.php$/, "php"], [/\.cs$/, "csharp"]];
export const familyOf = (path: string): Family | undefined => FAMILIES.find(([end]) => end.test(path))?.[1];

/** Texts are kept: a "//" in one begins no comment. */
const STRING = String.raw`("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'`;
const TICKS = "|`(?:\\\\[\\s\\S]|[^`\\\\])*`)";
const COMMENTS: Readonly<Record<Family, RegExp>> = {
  script: new RegExp(String.raw`\/\*[\s\S]*?\*\/|\/\/[^\n]*|${STRING}${TICKS}`, "g"),
  go: new RegExp(String.raw`\/\*[\s\S]*?\*\/|\/\/[^\n]*|${STRING}${TICKS}`, "g"),
  java: new RegExp(String.raw`\/\*[\s\S]*?\*\/|\/\/[^\n]*|${STRING})`, "g"),
  csharp: new RegExp(String.raw`\/\*[\s\S]*?\*\/|\/\/[^\n]*|${STRING})`, "g"),
  // Older PHP programs write their routes into the comment above a method.
  php: new RegExp(String.raw`\/\*(?![^@]*@Route\()[\s\S]*?\*\/|\/\/[^\n]*|#(?!\[)[^\n]*|${STRING})`, "g"),
  python: new RegExp(String.raw`"""[\s\S]*?"""|'''[\s\S]*?'''|#[^\n]*|${STRING})`, "g"),
  ruby: new RegExp(String.raw`^=begin[\s\S]*?^=end|#[^\n]*|${STRING})`, "gm"),
};
/** The code with spaces for its comments, so that every place stays where it is. */
export const withoutComments = (text: string, family: Family): string => text.replace(COMMENTS[family], (all: string, kept: string | undefined) => kept ?? all.replace(/[^\n]/g, " "));

/** The code with spaces for what stands in its texts: a brace or a semicolon in a path ends nothing. */
export const withoutTexts = (code: string): string => code.replace(new RegExp(STRING + TICKS, "g"), (all) => all[0] + " ".repeat(all.length - 2) + all[0]);

/** Where the bracket that opens at `from` closes. */
export function closing(code: string, from: number): number {
  let deep = 0;
  for (let i = from; i < code.length; i++) {
    const c = code[i]!;
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < code.length && code[i] !== c && (c === "`" || code[i] !== "\n"); i++) if (code[i] === "\\") i++;
    } else if (c === "(" || c === "[" || c === "{") deep++;
    else if ((c === ")" || c === "]" || c === "}") && --deep === 0) return i;
  }
  return code.length;
}

/** A text in the code; `n` counts them when a pattern has two. */
const text = (name = "path", n = ""): string => `[rf@$]?(?<q${n}>["'\`])(?<${name}>(?:\\\\.|(?!\\k<q${n}>)[^\\\\\\n])*)\\k<q${n}>`;
export const PATH = text();
export const all = (code: string, re: RegExp): RegExpExecArray[] => [...code.matchAll(re)] as RegExpExecArray[];
/** Every text in a piece of code. */
export const texts = (code: string): string[] => all(code, new RegExp(PATH, "g")).map((m) => m.groups!.path!);
