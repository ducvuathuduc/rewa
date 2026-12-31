// The commands and options of a program, read from its help text and from its
// source. The help text is what its users see. The source also knows what the
// help does not show, in the forms of the common libraries and in comparisons
// with the words of the command line.

import { PATH, all, closing, familyOf, texts, withoutComments } from "./source-text.js";

export interface Choice {
  kind: "command" | "option";
  /** Every way to write it, the one for people first: `--force`, `-f`. */
  names: string[];
  /** File and line, or the case whose output lists it. */
  at: string;
}

const OPTION = /^--?[A-Za-z?][\w-]*/;
/** `-f, --force <level>`, `-f|--force`, `--[no-]color` and `--x / --no-x` as names. */
const optionNames = (words: string): string[] =>
  words.split(/[\s,|/]+/).flatMap((w) => (/^--\[no-?\]/.test(w) ? [w.replace(/^--\[no-?\]/, "--"), w.replace(/[[\]]/g, "")] : [w])).map((w) => OPTION.exec(w.trim())?.[0]).filter((w) => w !== undefined);
const COMMAND = /^[A-Za-z][\w:.-]*$/;
/** Every name once, long ones first. */
const unique = (names: readonly string[]): string[] => [...new Set(names)].sort((a, b) => Number(b.startsWith("--")) - Number(a.startsWith("--")));

/** What one help text lists. */
export function choicesOfHelp(said: string, at: string): Choice[] {
  const out: Choice[] = [];
  const lines = said.replace(/\u001b\[[\d;]*m/g, "").split(/\r?\n/);
  const usage = lines.filter((l) => /\busage\b/i.test(l)).join(" ");
  // argparse names its commands in braces, and three dots stand for their own arguments.
  for (const m of all(usage, /\{([\w,:-]+)\}\s+\.\.\./g)) for (const name of m[1]!.split(",")) out.push({ kind: "command", names: [name], at });
  let commands = false;
  let deep = 0;
  const listed: { words: string; deep: number }[] = [];
  for (const line of lines) {
    if (line.trim() === "") continue;
    const indent = line.search(/\S/);
    const title = /^\s*([^:]*?):?\s*$/.exec(line)?.[1] ?? "";
    if (indent <= deep && !/^\s*-/.test(line) && (/:\s*$/.test(line) || (indent === 0 && title === title.toUpperCase()))) {
      commands = /\b(?:sub)?commands?\b/i.test(title) && !/\b(?:options|flags)\b/i.test(title);
      deep = indent;
      continue;
    }
    if (indent > deep && /^\s+-/.test(line)) {
      // The names end where two spaces, or a description behind one name, begin.
      const names = optionNames(line.trim().split(/\s{2,}|\t/)[0]!.split(/\s(?=[^-<[(|/,\s])/)[0]!);
      if (names.length > 0) out.push({ kind: "option", names: unique(names), at });
    } else if (commands && indent > deep) listed.push({ words: line.trim(), deep: indent });
    else if (indent <= deep) commands = false;
  }
  // A line that goes on below a description stands further in.
  const first = Math.min(...listed.map((l) => l.deep));
  const rows = listed.filter((l) => l.deep === first).map((l) => l.words.split(/\s{2,}|\t/)[0]!.split(/\s+(?=[<[(])/)[0]!);
  // yargs writes the name of the program in front of each.
  const program = rows.map((r) => r.split(/\s+/)[0]!);
  const same = rows.every((r) => /\s/.test(r)) && new Set(program).size === 1 && usage.includes(program[0]!);
  for (const row of rows) {
    const names = (same ? row.replace(/^\S+\s+/, "") : row).split(/\s*[,|]\s*/).map((n) => n.split(/\s/)[0]!).filter((n) => COMMAND.test(n));
    if (names.length > 0) out.push({ kind: "command", names, at });
  }
  return out;
}

/** Whether a program printed its help: it was asked for it, or it says how it is used. */
export const isHelp = (args: readonly string[], said: string): boolean => /^\s*(?:options|flags|commands|usage)\b/im.test(said) && (args.some((a) => /^(?:-h|--?help|-\?|\/\?|help)$/.test(a)) || /\busage\b/i.test(said.split("\n").slice(0, 5).join("\n")));

interface Line { at: number; option?: string[]; command?: string[] }

/** What the source files declare. `own`: names of the programs themselves, which are no commands of theirs. */
export function choicesIn(files: ReadonlyMap<string, string>, own: ReadonlySet<string>): Choice[] {
  const out: Choice[] = [];
  // A module may add options to a parser that another one makes.
  const parses = [...files].some(([file, body]) => familyOf(file) === "python" && /\bargparse\b/.test(body));
  for (const [file, body] of files) {
    const family = familyOf(file);
    const code = withoutComments(body, family ?? (/\.(?:sh|pl|pm|ex|exs|ps1)$/.test(file) ? "ruby" : "java"));
    const found = [...declared(code, family, parses), ...compared(code, family)];
    for (const { at, option, command } of found) {
      const line = `${file}:${code.slice(0, at).split("\n").length}`;
      if (option !== undefined && option.length > 0) out.push({ kind: "option", names: unique(option), at: line });
      const names = (command ?? []).filter((n) => COMMAND.test(n) && !own.has(n));
      if (names.length > 0) out.push({ kind: "command", names: unique(names), at: line });
    }
  }
  return out;
}

const dashed = (name: string): string => (name.startsWith("-") ? name : name.length === 1 ? `-${name}` : `--${name}`);

/** Declarations of the libraries that read a command line. `parses`: some file of the program uses argparse. */
function declared(code: string, family: ReturnType<typeof familyOf>, parses: boolean): Line[] {
  const out: Line[] = [];
  const inside = (m: RegExpExecArray): string => ((open) => code.slice(open + 1, closing(code, open)))(m.index + m[0].length - 1);
  const flat = (words: string): string => words.split(/\s*[,)]/)[0]!;
  /** Options and commands as texts of a call: `.option("-f, --force")`, `.command("add <name>")`. */
  const calls = (option: RegExp | undefined, command?: RegExp): void => {
    if (option !== undefined) for (const m of all(code, option)) out.push({ at: m.index, option: texts(inside(m).split(/\bfunction\b|=>|\bdo\b/)[0]!).filter((t) => t.startsWith("-")).flatMap(optionNames) });
    if (command !== undefined) for (const m of all(code, command)) out.push({ at: m.index, command: (texts(inside(m).split(/\]/)[0]!)[0] ?? "").split(/\s/)[0]!.split("|") });
  };
  if (family === "script" && /["'](?:commander|yargs(?:\/yargs)?|cac|sade|caporal|@caporal\/core|vorpal|meow|minimist|mri|arg|gluegun|citty|clipanion|@oclif\/core|node:util|util|command-line-args)["']/.test(code)) {
    calls(/\.(?:option|requiredOption|globalOption|addOption)\s*\(/g, /\.command\s*\(/g);
    // yargs: `.option("force", { alias: "f" })` and `.options({ force: { alias: "f" } })`
    for (const m of all(code, new RegExp(String.raw`\.option\s*\(\s*${PATH}\s*,\s*\{`, "g"))) if (COMMAND.test(m.groups!.path!)) out.push({ at: m.index, option: [m.groups!.path!, ...texts(/\balias\s*:\s*(\[[^\]]*\]|["'][^"']*["'])/.exec(code.slice(m.index, closing(code, m.index + m[0].length - 1)))?.[1] ?? "")].map(dashed) });
    for (const m of all(code, /(?:\.options\s*\(\s*\{|\bparseArgs\s*\(\s*\{[\s\S]*?\boptions\s*:\s*\{|\bflags\s*(?::|=)\s*\{|\bmeow\s*\([\s\S]*?\bflags\s*:\s*\{)/g)) {
      const open = m.index + m[0].length - 1;
      const to = closing(code, open);
      for (let at = open + 1; at < to; ) {
        const key = /^[\s,]*(?:["']([\w-]+)["']|([\w$]+))\s*:\s*(?:Flags\.\w+\s*\(\s*)?\{/.exec(code.slice(at, to));
        if (key === null) break;
        const from = at + key[0].length - 1;
        const end = closing(code, from);
        const alias = /\b(?:alias|short|char|shortFlag)\s*:\s*(\[[^\]]*\]|["'][^"']*["'])/.exec(code.slice(from, end))?.[1] ?? "";
        out.push({ at: at + key[0].search(/[\w"']/), option: [(key[1] ?? key[2]!).replace(/[A-Z]/g, (c) => (/\bmeow\b|\bflags\b/.test(m[0]) ? `-${c.toLowerCase()}` : c)), ...texts(alias)].map(dashed) });
        at = end + (/^\}\s*\)/.test(code.slice(end)) ? code.slice(end).indexOf(")") + 1 : 1);
      }
    }
  } else if (family === "python") {
    // A browser that Selenium starts takes its options by a call with the same name.
    if (/\bargparse\b/.test(code) || (parses && !/\b(?:selenium|webdriver)\b/i.test(code))) calls(/\.add_argument\s*\(/g, /\.add_parser\s*\(/g);
    if (/\boptparse\b/.test(code)) calls(/\.add_option\s*\(/g);
    if (/\b(?:click|typer)\b/.test(code)) {
      calls(/@?\b(?:click|typer)\.(?:option|Option)\s*\(/g);
      const commands = all(code, new RegExp(String.raw`@(\w+)\.(?:command|group)\s*\(\s*(?:name\s*=\s*)?(?:${PATH})?[^\n]*\)[^\n]*\n(?:\s*@[^\n]*\n|\s*\)\s*\n|[ \t]+[^\n]*\n)*?\s*(?:async\s+)?def\s+(?<fn>\w+)`, "g")).filter((m) => m[1] !== "click");
      // An app of typer with one command has no name for it.
      if (!(commands.length === 1 && /\btyper\b/.test(code) && !/\.callback\s*\(/.test(code))) for (const m of commands) out.push({ at: m.index, command: [m.groups!.path ?? m.groups!.fn!.replaceAll("_", "-").replace(/-(?:command|cmd)$/, "")] });
    }
  } else if (family === "go") {
    if (/"flag"|\bpflag\b|\bcobra\b/.test(code)) for (const m of all(code, /\b(?:flag|pflag|\w*[fF]lags|\w*[fF]lagSet|fs|[\w.]+\.(?:Persistent)?Flags\(\))\.(?:Bool|Int|Int64|Uint|Uint64|String|Duration|Float64|StringSlice|StringArray|IntSlice|Count|Text|Func|BoolFunc)?(?:Var)?P?\s*\(/g)) {
      if (/\.(?:P?)\s*\($/.test(m[0])) continue;
      const names = texts(flat(inside(m).replace(/^\s*&[^,]*,\s*/, "")) + (/P\s*\($/.test(m[0]) ? `,${inside(m).replace(/^\s*&[^,]*,\s*/, "").split(",")[1] ?? ""}` : "")).filter((n) => n !== "");
      if (names.length > 0 && names.every((n) => COMMAND.test(n))) out.push({ at: m.index, option: names.map((n) => (/"flag"/.test(code) && !/\bcobra\b|\bpflag\b/.test(code) ? `-${n}` : dashed(n))) });
    }
    if (/\bcobra\b/.test(code)) for (const m of all(code, new RegExp(String.raw`(?:\b(?<name>\w+)\s*(?::?=)\s*|\breturn\s+)?&?cobra\.Command\s*\{[^{}]*?\bUse\s*:\s*${PATH}`, "g"))) if (!/^root/i.test(m.groups!.name ?? "")) out.push({ at: m.index, command: [m.groups!.path!.split(/\s/)[0]!] });
    if (/\bflag\.NewFlagSet\b/.test(code)) calls(undefined, /\bflag\.NewFlagSet\s*\(/g);
    if (/urfave\/cli/.test(code)) {
      for (const m of all(code, new RegExp(String.raw`\bcli\.\w+Flag\s*\{\s*Name\s*:\s*${PATH}(?<more>[^}]*)`, "g"))) out.push({ at: m.index, option: [...m.groups!.path!.split(/\s*,\s*/), ...texts(/\bAliases\s*:\s*\[\]string\s*(\{[^\n]*)/.exec(code.slice(m.index, m.index + 400))?.[1]?.split("}")[0] ?? "")].map(dashed) });
      for (const c of all(code, /\bCommands\s*:\s*\[\]\*?cli\.Command\s*\{/g)) for (const m of all(code.slice(c.index, closing(code, c.index + c[0].length - 1)), new RegExp(String.raw`\{\s*Name\s*:\s*${PATH}`, "g"))) if (!/Flag$/.test(code.slice(0, c.index + m.index).trimEnd())) out.push({ at: c.index + m.index, command: [m.groups!.path!] });
    }
  } else if (family === "java") {
    if (/\bpicocli\b/.test(code)) {
      calls(/@(?:CommandLine\.)?Option\s*\(/g);
      for (const m of all(code, new RegExp(String.raw`@(?:CommandLine\.)?Command\s*\([^)]*?\bname\s*=\s*${PATH}`, "g"))) out.push({ at: m.index, command: [m.groups!.path!] });
    }
    if (/\bjcommander\b/.test(code)) calls(/@Parameter\s*\(/g);
    if (/\bcommons\.cli\b/.test(code)) for (const m of all(code, /\.addOption\s*\(|\bnew\s+Option\s*\(|\bOption\.builder\s*\(/g)) out.push({ at: m.index, option: [...texts(inside(m).split(/,\s*(?:true|false)\b/)[0]!).slice(0, 2), ...texts(/\.longOpt\s*\(([^)]*)\)/.exec(code.slice(m.index, m.index + 300))?.[1] ?? "")].filter((n) => COMMAND.test(n)).map(dashed) });
  } else if (family === "ruby") {
    if (/\bOptionParser\b|\boptparse\b/.test(code)) for (const m of all(code, /\.on(?:_tail|_head)?\s*\(?(?=\s*["'])/g)) out.push({ at: m.index, option: texts(code.slice(m.index, m.index + 400).split(/\bdo\b|\)\s*\{|\n\s*\n/)[0]!).filter((t) => t.startsWith("-")).flatMap(optionNames) });
    if (/\bThor\b/.test(code)) {
      for (const m of all(code, new RegExp(String.raw`^\s*desc\s*\(?\s*${PATH}`, "gm"))) out.push({ at: m.index + m[0].search(/\S/), command: [m.groups!.path!.split(/\s/)[0]!] });
      for (const m of all(code, /^\s*(?:class_option|method_option|option)\s*\(?\s*:(\w+)([^\n]*)/gm)) out.push({ at: m.index + m[0].search(/\S/), option: [`--${m[1]!.replaceAll("_", "-")}`, ...texts(/\baliases:\s*(\[[^\]]*\]|["'][^"']*["'])/.exec(m[2]!)?.[1] ?? "").map(dashed)] });
    }
  } else if (family === "php") {
    if (/\bSymfony\\Component\\Console\b/.test(code)) {
      for (const m of all(code, new RegExp(String.raw`(?:->|\bnew\s+Input)(?:addOption|Option)\s*\(\s*${PATH}\s*(?:,\s*(?<q2>["'])(?<short>\w)\k<q2>)?`, "g"))) out.push({ at: m.index, option: [m.groups!.path!, ...(m.groups!.short === undefined ? [] : [m.groups!.short])].map(dashed) });
      for (const m of all(code, new RegExp(String.raw`(?:->setName\s*\(\s*|\bAsCommand\s*\(\s*(?:name\s*:\s*)?|\$defaultName\s*=\s*)${PATH}`, "g"))) out.push({ at: m.index, command: [m.groups!.path!] });
    }
    for (const m of all(code, new RegExp(String.raw`\$signature\s*=\s*${PATH}`, "g"))) out.push({ at: m.index, command: [m.groups!.path!.split(/\s/)[0]!] }, ...all(m.groups!.path!, /\{--(?:(\w)\|)?([\w-]+)/g).map((o) => ({ at: m.index, option: [`--${o[2]}`, ...(o[1] === undefined ? [] : [`-${o[1]}`])] })));
    for (const m of all(code, /\bgetopt\s*\(\s*["']([^"']*)["']\s*(?:,\s*(\[[^\]]*\]))?/g)) out.push(...all(m[1]!, /\w/g).map((o) => ({ at: m.index, option: [`-${o[0]}`] })), ...texts(m[2] ?? "").map((o) => ({ at: m.index, option: [`--${o.replace(/:+$/, "")}`] })));
  } else if (family === "csharp") {
    if (/\bSystem\.CommandLine\b/.test(code)) {
      calls(/\bnew\s+Option\s*(?:<[^>]*>)?\s*\(/g);
      for (const m of all(code, new RegExp(String.raw`\bnew\s+Command\s*\(\s*${PATH}`, "g"))) out.push({ at: m.index, command: [m.groups!.path!] });
    }
    if (/\bCommandLine\b/.test(code)) {
      for (const m of all(code, /\[Option\s*\(\s*(?:'(\w)'\s*,\s*)?(?:"([\w-]+)")?/g)) out.push({ at: m.index, option: [...(m[2] === undefined ? [] : [`--${m[2]}`]), ...(m[1] === undefined ? [] : [`-${m[1]}`])] });
      for (const m of all(code, /\[Verb\s*\(\s*"([\w-]+)"/g)) out.push({ at: m.index, command: [m[1]!] });
    }
    if (/\bSpectre\.Console\.Cli\b|\bMcMaster\b/.test(code)) {
      calls(/(?:\[CommandOption|\.Option|\[Option)\s*(?:<[^>]*>)?\s*\(/g);
      for (const m of all(code, new RegExp(String.raw`\.(?:AddCommand\s*<[^>]*>|Command)\s*\(\s*${PATH}`, "g"))) out.push({ at: m.index, command: [m.groups!.path!] });
    }
  }
  return out;
}

/** A file that reads the command line itself. */
const READS_WORDS = /\bargv\b|\bARGV\b|\bos\.Args\b|\bargc\b|\benv::args\b|\b[Ss]tring\s*(?:\[\s*\]|\.\.\.)\s*args\b|\bArray<String>/;

/** Programs that read their words themselves: `arg === "--force"`, `case "--force":`, and `process.argv[2] === "add"`. */
function compared(code: string, family: ReturnType<typeof familyOf>): Line[] {
  if (!READS_WORDS.test(code)) return [];
  const options: (Line & { end: number; option: string[] })[] = [];
  // `-name` with one dash is a form of Go, Java and C. Elsewhere it is a number, or the option of another program.
  const word = family === "go" || family === "java" || family === undefined ? String.raw`["'](--?[A-Za-z][\w-]*\w|-[A-Za-z?])[=:]?["']` : String.raw`["'](--[A-Za-z][\w-]*\w|-[A-Za-z?])=?["']`;
  const put = (m: RegExpExecArray, option: string[]): void => void options.push({ at: m.index, end: m.index + m[0].length, option });
  // A word that is handed to another program stands in a list or behind a comma, never in a comparison.
  for (const m of all(code, new RegExp(String.raw`(?:[=!]==?\s*|\b(?:case|when)\s+|\.(?:includes|indexOf|startsWith|equals|equalsIgnoreCase|Equals|contains|Contains|has|index|include\?|start_with\?|startswith)\s*\(\s*|\bstrn?cmp\s*\([^,()]*(?:\[[^\]]*\])?\s*,\s*)${word}`, "g"))) put(m, [m[1]!]);
  for (const m of all(code, new RegExp(String.raw`${word}\s*(?:===?\s*[\w.$[\]]+|\.equals\s*\(|\s+in\s+(?:sys\.argv|args|argv)\b)`, "g"))) put(m, [m[1]!]);
  for (const m of all(code, /\bin\s*[([{]\s*((?:["']--?[A-Za-z][\w-]*["']\s*,?\s*)+)[)\]}]|\b(?:case|when)\s+((?:["']--?[A-Za-z][\w-]*["']\s*[,|]\s*)+["']--?[A-Za-z][\w-]*["'])/g)) put(m, texts(m[1] ?? m[2]!));
  const out: Line[] = [];
  let last: (typeof options)[number] | undefined;
  for (const o of options.sort((a, b) => a.at - b.at)) {
    // Names in one condition, or in cases with nothing between them, are one option.
    const between = last === undefined ? "" : code.slice(last.end, o.at);
    // Two long names are two options that are treated alike.
    if (last !== undefined && [...last.option, ...o.option].filter((n) => n.startsWith("--")).length < 2 && (/^[\s:]*$/.test(between) || !/[\n{}?;]|&&|\belse\b/.test(between))) {
      last.option.push(...o.option);
      last.end = Math.max(last.end, o.end);
    } else out.push((last = o));
  }
  // The first word of the command line, and the variable that gets it.
  const first = String.raw`(?:process\.argv\s*\[\s*2\s*\]|process\.argv\.slice\(2\)\s*\[\s*0\s*\]|os\.Args\s*\[\s*1\s*\]|sys\.argv\s*\[\s*1\s*\]|\bargv\s*\[\s*1\s*\]|\$argv\s*\[\s*1\s*\]|\bARGV\s*(?:\[\s*0\s*\]|\.(?:shift|first))${/\b[Ss]tring\s*(?:\[\s*\]|\.\.\.)\s*args\b|\bArray<String>/.test(code) ? String.raw`|\bargs\s*\[\s*0\s*\]` : ""})`;
  const given = [String.raw`([\w$]+)\s*(?::\s*\w+\s*)?:?=\s*(?:await\s+)?${first}(?!\s*[=!]=)`, String.raw`\b(?:const|let|var)\s*\[\s*([\w$]+)[^\]]*\]\s*=\s*process\.argv\.slice\(\s*2\s*\)`, String.raw`\b(?:const|let|var)\s*\[\s*(?:\w*\s*,\s*){2}([\w$]+)[^\]]*\]\s*=\s*process\.argv\b`];
  const names = given.flatMap((re) => all(code, new RegExp(re, "g")).map((m) => m[1]!)).filter((n) => !/^(?:file|path|name|input|n|i|x|port|source|dir|url)\w*$/i.test(n));
  const subject = `(?:${[first, ...new Set(names.map((n) => String.raw`(?<![\w.$])${n.replace("$", "\\$")}\b`))].join("|")})`;
  const plain = String.raw`["']([A-Za-z][\w:-]*)["']`;
  for (const m of all(code, new RegExp(String.raw`${subject}\s*===?\s*${plain}|\bstrcmp\s*\(\s*${subject}\s*,\s*${plain}|${plain}\s*\.equals\s*\(\s*${subject}`, "g"))) out.push({ at: m.index, command: [(m[1] ?? m[2] ?? m[3])!] });
  for (const s of all(code, new RegExp(String.raw`\b(?:switch|match|case)\s*\(?\s*${subject}\s*\)?\s*(?:\{|:|\n)`, "g"))) {
    // A block in braces, or everything that stands further in.
    const to = s[0].endsWith("{") ? closing(code, s.index + s[0].length - 1) : s.index + s[0].length + (/\n(?=\S)/.exec(code.slice(s.index + s[0].length))?.index ?? code.length);
    for (const m of all(code.slice(s.index, to), /\b(?:case|when)\s+((?:["'][A-Za-z][\w:-]*["']\s*[,|]?\s*)+)/g)) for (const name of texts(m[1]!)) out.push({ at: s.index + m.index, command: [name] });
  }
  return out;
}
