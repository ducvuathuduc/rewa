// The functions of the original that REWA can call: which ones a package has,
// what each one is called in the port and which declaration it needs there.
// Reading them needs the compiler of the original, so it happens once: `start`
// stores the names in the plan and the declarations beside it.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, join, posix, resolve, sep } from "node:path";
import type { DefaultRegistry } from "../adapters/index.js";
import { KitBuildError, inCase, nameOfFile } from "../adapters/lang/kit.js";
import { isOpen } from "../adapters/lang/learn.js";
import { bodyOf } from "../adapters/lang/literals.js";
import { codeFile } from "../adapters/lang/near.js";
import { PythonToolError } from "../adapters/lang/python.js";
import type { AdapterPair, SourceAdapter } from "../adapters/types.js";
import { inParallel } from "../engine/parallel.js";
import type { UnitRef, UnitSignature } from "../engine/types.js";
import { rewaVersion } from "../rewa/app/record.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import { languageName } from "../toolkit-cli/languages.js";
import { command, count, few } from "./answer.js";
import { lacks } from "./libraries.js";
import { eachModule, inModules, modulesOf } from "./modules.js";
import { type Plan, type PlannedPackage, type PlannedUnit, type Rewrite, type Uncalled, locked, meansUnit, readJson, readSkipped, writeJson } from "./state.js";

/** Languages that REWA reads file by file, so a folder of the project can be read without the rest. */
const BY_FILE = new Set(["typescript", "javascript", "python"]);
/** Languages in which only a run of the original may tell which functions there are, or what they take. */
const RUNS = new Set(["javascript", "python", "php", "ruby", "csharp"]);

/** What a reader says about a module that is only a program: no code from outside can call its functions. */
const NOTHING_TO_CALL = /has no package with an exported function outside main|^expected src\/lib\.rs in a Cargo package|^no public function in /;

/** Functions that could not be listed, with the reason. `dir`: the folder of their module, when that is not the project itself. */
export interface Unread {
  language: string;
  dir?: string;
  why: string;
}

export interface Found {
  units: UnitRef[];
  uncalled: (UnitRef & { reason: string })[];
  unread: (Unread & { packages: string[] })[];
  /** The folder in which the functions of a package were found, by its id, when that is not the project itself. */
  modules: Map<string, string>;
}

/** The nearest folder at or above `dir` that is no Python package: from inside of one, nothing sees its `__init__.py`. */
function abovePackage(root: string, dir: string): string {
  let at = dir;
  while (at !== "" && at !== "." && existsSync(join(root, at, "__init__.py"))) at = posix.dirname(at);
  return at === "." ? "" : at;
}

/**
 * The functions of these packages, as far as REWA can read their languages here. `from`: the folder that holds
 * their files, for languages that are read file by file. `whole`: read a language of one program from the project first.
 * `among`: every package of the plan, when these are only some.
 */
export async function findUnits(registry: DefaultRegistry, root: string, to: string, packages: readonly PlannedPackage[], o: { approved: boolean; from?: string; whole?: boolean; among?: readonly PlannedPackage[] }): Promise<Found> {
  const out: Found = { units: [], uncalled: [], unread: [], modules: new Map() };
  /** TypeScript and JavaScript have one reader, which reads both. */
  const read = new Map<string, Pick<Found, "units" | "uncalled">>();
  for (const language of new Set(packages.map((p) => p.language))) {
    const pair = `${language}->${to}`;
    const own = packages.filter((p) => p.language === language && p.part !== "outline");
    const unread = (why: string, of = own, dir = ""): void => void out.unread.push({ language, ...(dir === "" ? {} : { dir }), why, packages: of.map((p) => p.id) });
    if (!registry.has(pair)) {
      unread(`REWA cannot call ${languageName(language)} functions yet`);
      continue;
    }
    const source = registry.get(pair).source();
    if (source.listingRuns && !o.approved) {
      unread("listing them loads the files, which runs code in them. Allow it with --approve");
      continue;
    }
    const reader = language === "javascript" ? "typescript" : language;
    const list = async (dir: string): Promise<Pick<Found, "units" | "uncalled">> => {
      const key = `${reader}|${dir}`;
      const all = read.get(key) ?? { units: await source.discoverUnits(join(root, dir)), uncalled: (await source.leftOut?.(join(root, dir))) ?? [] };
      read.set(key, all);
      return all;
    };
    const byFile = BY_FILE.has(language);
    const modules = byFile ? [{ dirs: [language === "python" ? abovePackage(root, o.from ?? "") : (o.from ?? "")], packages: own }] : modulesOf(root, language, own, o.among ?? packages, o.whole !== false);
    try {
      const failed = await eachModule(modules, async (dir, of) => {
        const { units, uncalled } = await list(dir);
        const files = new Set(of.flatMap((p) => p.files.map((f) => f.path)));
        const inside = <U extends UnitRef>(all: readonly U[]): U[] => all.map((u) => ({ ...u, file: posix.join(dir, u.file) })).filter((u) => files.has(u.file));
        out.units.push(...inside(units));
        out.uncalled.push(...inside(uncalled));
        if (dir !== "" && !byFile) for (const p of of) out.modules.set(p.id, dir);
      });
      for (const f of failed) if (!NOTHING_TO_CALL.test(f.error.message.trim())) unread(firstProblem(f.error.message, root), f.packages, byFile ? "" : f.dir);
    } finally {
      source.dispose?.();
    }
  }
  return out;
}

/**
 * Finds the functions of a package that `start` left for later, because the original could not be read then or is
 * very large. Tells why, when it cannot find them now either.
 */
export async function findLater(registry: DefaultRegistry, r: Rewrite, p: PlannedPackage, approved: boolean): Promise<string | undefined> {
  if (p.units !== undefined || p.part === "outline") return undefined;
  const { of, ...way } = readTogether(r, p);
  const found = await findUnits(registry, r.root, r.plan.to, of, { approved, among: r.plan.packages, ...way });
  const why = found.unread.find((u) => u.packages.includes(p.id))?.why;
  if (why !== undefined) return why;
  const path = join(r.dir, "units.json");
  await locked(r.dir, () => {
    // Another agent may have done the same meanwhile: the first names stay.
    const known = existsSync(path) ? readJson<Record<string, Pick<PlannedPackage, "units" | "uncalled" | "module">>>(path) : {};
    for (const x of r.plan.packages) Object.assign(x, known[x.id]);
    const read = of.filter((x) => !found.unread.some((u) => u.packages.includes(x.id)));
    assignUnits(r.plan, r.root, found, read);
    for (const x of read) known[x.id] = { units: x.units, uncalled: x.uncalled, module: x.module };
    writeJson(path, known);
  });
  return undefined;
}

/** Functions that a plan lacks: each package with them alone, named so that no name is there twice. */
interface Lacking {
  of: ReadonlyMap<PlannedPackage, PlannedPackage>;
  /** Whether every language of the original could be read. If not, a later look may find more. */
  all: boolean;
}

/** The functions that this version of REWA finds in these packages and the plan of an older one lacks. */
export async function findLacking(registry: DefaultRegistry, r: Rewrite, packages: readonly PlannedPackage[], approved: boolean): Promise<Lacking> {
  const known = packages.filter((p) => p.units !== undefined && p.part !== "outline");
  const taken = readSkipped(r);
  const has = new Set(known.flatMap((p) => p.units!.map((u) => `${u.file}#${u.symbol}`)));
  const found = await findUnits(registry, r.root, r.plan.to, known, { approved, whole: r.plan.folders === undefined, among: r.plan.packages });
  const lacking = { ...found, units: found.units.filter((u) => !has.has(`${u.file}#${u.symbol}`) && !taken.some((t) => meansUnit(u, t.name))) };
  const out = new Map<PlannedPackage, PlannedPackage>();
  for (const p of known) {
    const { units: _, uncalled: __, ...rest } = p;
    const fresh: PlannedPackage = rest;
    assignUnits(r.plan, r.root, lacking, [fresh]);
    if (fresh.units!.length > 0) out.set(p, fresh);
  }
  return { of: out, all: found.unread.length === 0 };
}

/** Adds these functions to the plan. What this version says about the others that it cannot call takes the place of the older words. */
export const addLacking = (r: Rewrite, lacking: Lacking): Promise<void> =>
  locked(r.dir, () => {
    const path = join(r.dir, "units.json");
    const plan = readJson<Plan>(join(r.dir, "plan.json"));
    const known = existsSync(path) ? readJson<Record<string, Pick<PlannedPackage, "units" | "uncalled" | "module">>>(path) : {};
    for (const [{ id }, fresh] of lacking.of) {
      // As stored: here a function that a person took out is still in the list.
      const units = [...(known[id]?.units ?? plan.packages.find((p) => p.id === id)!.units ?? []), ...fresh.units!];
      known[id] = { units, uncalled: fresh.uncalled ?? [], ...(fresh.module === undefined ? {} : { module: fresh.module }) };
    }
    if (lacking.of.size > 0) writeJson(path, known);
    if (lacking.all) writeJson(join(r.dir, "plan.json"), { ...plan, rewa: rewaVersion() });
  });

/** One line for a plan that lacks functions, with the command that adds them. Reads the original only when another version of REWA made the plan. */
export async function lackingLine(ctx: CommandContext, r: Rewrite, packages: readonly PlannedPackage[], approved: boolean): Promise<{ names: string[]; line: string[] }> {
  const names = r.plan.rewa === rewaVersion() ? [] : namesOf(await findLacking(ctx.registry(), r, packages, approved));
  return { names, line: names.length === 0 ? [] : [`This version of REWA finds ${count(names.length, "function")} that the plan lacks: ${few(names, 8)}. Add ${names.length === 1 ? "it" : "them"}: ${command(ctx, r.root, `start --to ${r.plan.to} --approve`)}. What is written stays.`] };
}
export const namesOf = (lacking: Lacking): string[] => [...lacking.of.values()].flatMap((p) => p.units!.map((u) => u.name ?? u.symbol));

/** The packages whose functions are found together with those of `p`, and from where. */
function readTogether(r: Rewrite, p: PlannedPackage): { of: PlannedPackage[]; from?: string; whole?: boolean } {
  if (BY_FILE.has(p.language)) {
    const folders = p.files.map((f) => posix.dirname(f.path));
    return { of: [p], ...(folders.every((d) => d === folders[0]) && folders[0] !== "." ? { from: folders[0]! } : {}) };
  }
  const unknown = r.plan.packages.filter((x) => x.language === p.language && x.part !== "outline" && x.units === undefined);
  // `start` tried all of them as one program. In a very large project it left them out: then only the module of this one is read.
  if (r.plan.unread.some((u) => u.language === p.language)) return { of: unknown };
  const [own] = modulesOf(r.root, p.language, unknown, r.plan.packages, false).filter((m) => m.packages.includes(p));
  return { of: own!.packages, whole: false };
}

/** The line of a compiler's or runtime's output that says what is wrong, with paths from the project on. */
function firstProblem(output: string, root: string): string {
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  // Some tools name a file from the folder beside the project: `../project/src/a.go`.
  const beside = new RegExp(`(?<![\\w/])\\.\\./${basename(resolve(root)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`, "g");
  return (lines.find((l) => /\berror\b/i.test(l)) ?? lines[0] ?? "it does not load here").replaceAll(resolve(root) + sep, "").replaceAll("\\", "/").replace(beside, "").replace(/; to add it:$/, "").slice(0, 300);
}

/** What lets REWA read an original whose libraries are missing, and how its compiler or runtime says that they are. */
const LIBRARIES: Readonly<Record<string, { missing: RegExp; help: (where: string) => string }>> = {
  java: { missing: /package \S+ does not exist|cannot (?:find symbol|access)/, help: (where) => `Its libraries are missing: put their jars into target/dependency${where} (\`mvn dependency:copy-dependencies\`) or name them in REWA_CLASSPATH. ` },
  kotlin: { missing: /unresolved reference|cannot access/i, help: (where) => `Its libraries are missing: put their jars into target/dependency${where} or name them in REWA_CLASSPATH. ` },
  go: { missing: /no required module provides|missing go\.sum entry|cannot find module|module lookup disabled/, help: (where) => `Its modules are missing: run \`go mod download\`${where}. ` },
  php: { missing: /(?:class|interface|trait|function)\b.*\bnot found|undefined function/i, help: (where) => `Its libraries are missing: run \`composer install\`${where}. ` },
  ruby: { missing: /cannot load such file|uninitialized constant/, help: (where) => `Its libraries are missing: run \`bundle install\`${where}. ` },
};
/** What helps when the functions of a language could not be read for this reason. `dir`: the folder of the module. */
export function readable(language: string, why: string, dir?: string): string {
  const libraries = LIBRARIES[language];
  return libraries?.missing.test(why) === true ? libraries.help(dir === undefined ? "" : ` in ${dir}`) : "";
}

const lastName = (symbol: string): string => symbol.replace(/\(.*$/, "").split(/[.:\\#]+/).at(-1)!;
/** A method that REWA calls on an object, `Cart.add`. In the other languages a name with an owner is a function of the class itself. */
const isMethod = (language: string, unit: UnitRef): boolean => BY_FILE.has(language) && unit.symbol.includes(".");
type Listed = readonly Pick<PlannedPackage, "language" | "units">[];
/** The functions of these packages, and among them the methods. */
const numberOf = (packages: Listed): { all: number; methods: number } => ((all) => ({ all: all.length, methods: all.filter(Boolean).length }))(packages.flatMap((p) => (p.units ?? []).map((u) => isMethod(p.language, u))));
/** "1 function and 8 methods". */
export function howMany(packages: Listed): string {
  const { all, methods } = numberOf(packages);
  return [...(all > methods || all === 0 ? [count(all - methods, "function")] : []), ...(methods === 0 ? [] : [count(methods, "method")])].join(" and ");
}
/** What one of these is called, and what all of them are. */
export function whatTheyAre(packages: Listed): [one: string, many: string] {
  const { all, methods } = numberOf(packages);
  return methods === 0 ? ["function", "functions"] : methods === all ? ["method", "methods"] : ["function", "functions and methods"];
}
const plain = (name: string): string => name.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

/**
 * Gives these packages their functions, each with its name in the port where that is not its own: a default export
 * needs one, and so does the second function of the same name in a file. Go counts all files of a folder as one.
 */
export function assignUnits(plan: Plan, root: string, found: Pick<Found, "units" | "uncalled"> & Partial<Found>, packages: readonly PlannedPackage[]): void {
  const scope = (p: PlannedPackage, unit: UnitRef): string => {
    const to = p.files.find((f) => f.path === unit.file)!.to;
    return plan.to === "go" ? posix.dirname(to) : plan.to === "c" ? "" : to;
  };
  const taken = new Set(plan.packages.flatMap((p) => (p.units ?? []).filter((u) => !isMethod(p.language, u)).map((u) => `${scope(p, u)}|${plain(u.name ?? lastName(u.symbol))}`)));
  const group = <U extends UnitRef>(units: readonly U[]): Map<string, U[]> => {
    const out = new Map<string, U[]>();
    for (const u of units) out.set(u.file, [...(out.get(u.file) ?? []), u]);
    return out;
  };
  const [units, uncalled] = [group(found.units), group(found.uncalled)];
  for (const p of packages) {
    // The bodies come with the packages after an outline.
    if (p.units !== undefined || p.part === "outline") continue;
    const module = found.modules?.get(p.id);
    if (module !== undefined) p.module = module;
    p.units = p.files.flatMap((f) => units.get(f.path) ?? []).map((u): PlannedUnit => {
      // Its class tells a method from every other one of the same name.
      if (isMethod(p.language, u)) return { file: u.file, symbol: u.symbol };
      const own = lastName(u.symbol === "default" ? defaultName(readFileSync(join(root, u.file), "utf8"), u.file) : u.symbol);
      const owner = u.symbol.replace(/\(.*$/, "").split(/[.:\\#]+/).at(-2) ?? nameOfFile(u.file);
      const names = [own, inCase(`${owner}-${own}`, "camel"), ...Array.from({ length: 50 }, (_, i) => `${own}${i + 2}`)];
      const name = names.find((n) => !taken.has(`${scope(p, u)}|${plain(n)}`)) ?? own;
      taken.add(`${scope(p, u)}|${plain(name)}`);
      return { file: u.file, symbol: u.symbol, ...(name === lastName(u.symbol) ? {} : { name }) };
    });
    const left = p.files.flatMap((f) => uncalled.get(f.path) ?? []).map((u): Uncalled => ({ name: u.symbol === "default" ? nameOfFile(u.file) : u.symbol, reason: u.reason }));
    if (left.length > 0) p.uncalled = left;
  }
}

const defaultName = (text: string, file: string): string => /\bexport\s+default\s+(?:async\s+)?(?:function\b\s*\*?\s*)?(?!function\b|async\b|class\b|new\b|await\b)([A-Za-z_$][\w$]*)/.exec(text)?.[1] ?? nameOfFile(file);

// ---------------------------------------------------------------------------
// Declarations

/** One function of a package and the declaration its port needs. */
export interface Declared {
  unit: UnitRef;
  /** Its name in the port, in the spelling of the original. */
  name: string;
  port?: string;
  /** Parameters that REWA has no values for, so no call gives them. */
  never?: string[];
  /** Parameters nothing declares a type for: `port` has the one that calls of the original show. */
  found?: string[];
  /** The same as long as REWA may not call it: nobody knows yet what these are, or only what the tests give them. */
  undeclared?: string[];
  /** A method: making its object throws for some values. */
  makingThrows?: true;
  /** Why REWA cannot call it. */
  error?: string;
}

/** The words with a small or a capital letter in front: `remove` and `Remove`. */
const either = (words: string): string => words.split("|").map((w) => `[${w[0]!.toUpperCase()}${w[0]}]${w.slice(1)}`).join("|");
/**
 * Code that changes files or a database, starts programs or talks to other computers, in any language. A check of a
 * whole project calls every function it finds, with values such as "" and ".": never one that could delete something.
 */
const ACTS = new RegExp(
  [
    // Files, by names that mean nothing else.
    String.raw`\b(?:${either("unlink|rmdir|rmtree|rimraf|mkdir|mkdtemp|writeFile|appendFile|copyFile|createWriteStream|ftruncate|fwrite|fputs|deleteRecursively|writeAsString|writeAsBytes|writeText|writeBytes")}|makedirs|file_put_contents|write_text|write_bytes|FileWriter|FileOutputStream|StreamWriter|ofstream|FileUtils|OpenOptions|O_(?:WRONLY|RDWR|CREATE|APPEND|TRUNC))`,
    String.raw`\b(?:rm|cp|rename|truncate|chmod|chown|symlink|link|delete|create)Sync\b|\bawait\s+(?:rm|cp|rename|truncate|chmod|symlink)\s*\(`,
    // Names that others use as well, so what stands before or in them counts.
    String.raw`\b(?:fs|fsp|fse|fsPromises|os|shutil|File|Files|IO|Directory|filesystem)\s*(?:\.|::)\s*(?:promises\.)?(?:${either("rm|cp|remove|delete|rename|move|copy|create|write|append|output|empty|truncate|chmod|chown|symlink|link|replace|touch|system|popen|exec|spawn|kill")})`,
    String.raw`\b(?:path|Path(?:\([^()]*\))?)\s*\.\s*(?:rename|touch|chmod|symlink_to)|\.(?:${either("delete")})\s*\(\s*\)|\.(?:renameTo|createNewFile)\s*\(|\bremove\(\w+\.c_str\(\)\)|(?<![\w$>:])(?:rename|copy|touch|chmod|symlink)\s*\(\s*\$`,
    String.raw`\bf?open\s*\([^()]*,\s*["'][rwaxb+]*[wax+][rwaxb+]*["']`,
    // Databases.
    String.raw`\b(?:INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|(?:CREATE|DROP|ALTER|TRUNCATE)\s+TABLE)\b`,
    String.raw`\b(?:db|database|conn|connection|cur|cursor|session|tx|trx|pool|client|pdo|mysqli|stmt|statement|knex)\s*(?:\.|->)\s*(?:${either("exec|execute|query|run|commit|add|insert|update|delete|merge|flush|save")})\w*\s*\(`,
    String.raw`\.(?:save|destroy|commit|(?:insert|update|delete)(?:One|Many)|find(?:One|ById)And\w+|bulkWrite|bulk_(?:create|update)|(?:get|update)_or_create|executemany|executescript|executeUpdate|ExecuteNonQuery|SaveChanges\w*|saveAll)\s*\(|\.(?:save|create|update|destroy)!|\.(?:delete|update|destroy)_all\b`,
    // Programs and other computers.
    String.raw`\bchild_process\b|(?<![.\w])(?:exec|execSync|execFile|execFileSync|spawn|spawnSync|fork|system|popen|shell_exec|passthru|proc_open)\s*\((?![^()]*\)[^;{}]*\{)|(?<![.\w"'])system\s+["']|\bsubprocess\b|\.(?:spawn|spawnSync|execSync|execFile|execFileSync)\s*\(|\bexeca\w*\s*\(|\bshell\.open(?:External|Path)\b|\bwebbrowser\.open|\bos\.startfile\b|ProcessBuilder|getRuntime\(\)\.exec|\bProcess\.(?:${either("start|run")})|\bexec\.Command|\bCommand::new`,
    String.raw`(?<![.\w])fetch\s*\(\s*[^)\s]|\baxios\b|XMLHttpRequest|WebSocket|\bhttps?\.(?:${either("get|request|post|put|createServer|listenAndServe")})|\brequests\.(?:get|post|put|patch|delete|head|request|Session)\b|\burllib|\bhttpx\b|\baiohttp\b|HttpClient|HttpURLConnection|\bsocket\.|\bnet\.(?:Dial|Listen|connect|createConnection|createServer)|\breqwest\b|\bcurl_|Net::HTTP|\.listen\s*\(|\bsmtplib\b|\b(?:sendMail|send_mail)\b`,
  ].join("|"),
);

/**
 * The declarations of a package's functions, kept in `briefs/`. `run`: the original may be called, which shows what a
 * parameter without a type takes. After the time `until` the rest is left for the next command that needs it.
 */
export async function declarations(pair: AdapterPair, r: Rewrite, p: PlannedPackage, run: boolean, until = Infinity): Promise<Declared[]> {
  const path = join(r.dir, "briefs", `${p.id}.json`);
  const kept = new Map((existsSync(path) ? readJson<Declared[]>(path) : []).filter((d) => !run || d.undeclared === undefined).map((d) => [`${d.unit.file}#${d.unit.symbol}`, d]));
  const units = p.units ?? [];
  // Only of these: a function that a person took out is still in the file.
  if (units.every((u) => kept.has(`${u.file}#${u.symbol}`))) return units.map((u) => kept.get(`${u.file}#${u.symbol}`)!);
  const source = inModules(pair.source(), r.plan, p.language);
  let near: Source[] | undefined;
  const others = (): Source[] => (near ??= around(r, p));
  let rows: Declared[];
  try {
    const read = await inParallel(units, async (u) => kept.get(`${u.file}#${u.symbol}`) ?? (Date.now() > until ? undefined : declared(pair, source, r, u, others, run)));
    rows = written(pair, read.filter((d) => d !== undefined));
  } finally {
    source.dispose?.();
  }
  const failing = rows.filter((d) => d.error?.endsWith(FAILED) || / stopped after \d+ seconds of trying/.test(d.error ?? ""));
  const why = failing.length === 0 ? undefined : await lacks(r, [p]);
  if (why !== undefined) {
    // Nothing is kept: once they are installed, the next command reads all of it again.
    for (const d of failing) d.error = why;
    return rows;
  }
  mkdirSync(join(r.dir, "briefs"), { recursive: true });
  writeJson(path, rows);
  return rows;
}

/** Whether the brief of this package has to call the original, or to load it, before it can say everything. */
export function asksToRun(r: Rewrite, p: PlannedPackage): boolean {
  if (p.part === "outline") return r.plan.packages.some((q) => q.uses.includes(p.id) && asksToRun(r, q));
  const path = join(r.dir, "briefs", `${p.id}.json`);
  const kept = existsSync(path) ? readJson<Declared[]>(path) : [];
  return kept.some((d) => d.undeclared !== undefined) || ((p.units === undefined || p.units.length > kept.length) && RUNS.has(p.language));
}

/** A declaration that is still to be written: what the function takes and gives, and whether it throws. */
interface Read extends Declared {
  read?: { sig: UnitSignature; throws: boolean };
}

/** Writes the declarations. The methods of a class come one after the other: the first one also shows how the object is made and what it lets others read. */
function written(pair: AdapterPair, rows: readonly Read[]): Declared[] {
  const classes = new Map<string, ReturnType<NonNullable<AdapterPair["style"]>["signatures"]>>();
  return rows.map(({ read, ...row }) => {
    if (read === undefined || pair.style === undefined) return row;
    const { sig, throws } = read;
    const owner = `${row.unit.file}#${row.unit.symbol.split(".")[0]}`;
    const declare = (sig.calls === undefined ? undefined : classes.get(owner)) ?? pair.style.signatures();
    if (sig.calls !== undefined) classes.set(owner, declare);
    const port = declare({ ...sig, unit: { file: row.unit.file, symbol: row.name } }, throws, row.makingThrows).replace(/\(null \| boolean \| bigint \| number \| string\)|null \| boolean \| bigint \| number \| string/g, "unknown");
    // A module of the original that is one function stays one.
    const whole = pair.targetLang === "typescript" && (row.unit.symbol === "default" || sig.access === "default" || sig.access === "module");
    return { ...row, port: whole ? port.replace(/^export function/m, "export default function") : port };
  });
}

async function declared(pair: AdapterPair, source: SourceAdapter, r: Rewrite, u: PlannedUnit, others: () => Source[], run: boolean): Promise<Read> {
  const method = isMethod(pair.sourceLang, u);
  const row: Declared = { unit: { file: u.file, symbol: u.symbol }, name: u.name ?? (method ? u.symbol : lastName(u.symbol)) };
  const own = sourceAt(join(r.root, u.file));
  const cls = method ? classIn(own, u.symbol.split(".")[0]!) : undefined;
  const text = cls === undefined ? reached(own, [bodyIn(own, lastName(u.symbol)) ?? own.text], [lastName(u.symbol)], others) : reached(own, members(cls, lastName(u.symbol)), [], others);
  try {
    // First of all: to find out what a parameter takes, REWA calls the function too.
    if (cls === undefined ? ACTS.test(text) : ACTS.test(reached(own, [cls.text], [], others))) throw new Error(cls === undefined ? "it changes files or a database, starts programs or uses the network, and REWA calls no such function" : "an object of its class changes files or a database, starts programs or uses the network, and REWA calls no such method");
    const sig = await source.readSignature(r.root, row.unit, undefined, run);
    const undeclared = sig.params.filter((x) => isOpen(x.type) || (!run && sig.inferred?.includes(x.name))).map((x) => x.name);
    // What JavaScript returns is only known when it has run: the code before that says `null` where a text comes later.
    if (isOpen(sig.returns) || (!run && pair.sourceLang === "javascript")) undeclared.push("its result");
    if (undeclared.length > 0) return { ...row, undeclared };
    const never = (sig.omitted ?? []).filter((o) => !o.includes("."));
    if (sig.params.length === 0 && never.length > 0) throw new Error(`${never.join(", ")} ${never.length === 1 ? "has" : "have"} no declared type`);
    if (sig.params.length === 0 && /^(?:null|undefined|null,bool,int,float,str)$/.test(sig.returns.t === "union" ? sig.returns.of.map((m) => m.t).join() : sig.returns.t)) throw new Error("it takes nothing and returns nothing that REWA could compare");
    return { ...row, read: { sig, throws: THROWS.test(text) }, ...(never.length === 0 ? {} : { never }), ...(sig.inferred === undefined ? {} : { found: sig.inferred }), ...(cls !== undefined && MAKES.some((m) => THROWS.test(reached(own, members(cls, m), [], others))) ? { makingThrows: true as const } : {}) };
  } catch (error) {
    // A compiler that is missing or fails today says nothing about the function.
    if (error instanceof KitBuildError || error instanceof PythonToolError) throw error;
    const message = (error as Error).message.replace(`${u.file}#${u.symbol}`, "");
    const unknown = run ? undefined : /nothing in the code or its tests shows what (\S+) is/.exec(message)?.[1];
    return unknown === undefined ? { ...row, error: plainReason(message) } : { ...row, undeclared: [unknown] };
  }
}

const THROWS = /\b(?:throw|raise)\b/;
/** What runs when an object is made. */
const MAKES = ["constructor", "__init__", "__post_init__"];

const FAILED = " with every value REWA tried";
/** What the gate says when the original did not answer a single call. */
export const NO_ANSWER = /no recordable cases$/;

/** Why a function cannot be called, in the words of its writer. */
export function plainReason(message: string): string {
  if (NO_ANSWER.test(message)) return "the original gives no answer to any call";
  const text = message.replace(/^[\s:]+/, "").replace(/^return\b/, "its result").replace(/^parameter /, "");
  const [, what, type = "", why = ""] = /^([^:]+): type (.+?) (says nothing about its values|is a function|cannot be compared|has no value form|is an unconstrained type parameter|has too many parts|has private members|nests too deeply)/s.exec(text) ?? [];
  if (what === undefined) return text.replace(/^nothing declares what (.*?),? and \S+ failed with everything REWA passed.*$/s, (_, names: string) => (/^\s*are$/.test(names) ? "it failed" : `nothing declares what ${names}, and it failed`) + FAILED);
  if (why === "is a function") return `${what} is a function`;
  if (/^(?:any|unknown)$/.test(type)) return `${what} has no declared type`;
  return `${what} has the type ${type.length > 60 ? `${type.slice(0, 57)}...` : type}, which ${/^cannot|^has no value/.test(why) ? "REWA cannot compare" : why}`;
}

// ---------------------------------------------------------------------------
// What a function runs

interface Source {
  text: string;
  /** Names that a line of it may define, with the numbers of these lines. */
  names: ReadonlyMap<string, readonly number[]>;
  bodies: Map<string, string | undefined>;
}
const NEAR_FILES = 100;
const MOST_BODIES = 200;
/** A name that more files define than this, such as `get`, says nothing about who calls it. */
const MOST_PLACES = 4;
/** A call, and a function that is handed on by its name. */
const USED = /([A-Za-z_$][\w$]*)\s*\(|(?<=[(,]\s*)([A-Za-z_$][\w$]*)(?=\s*[,)])/g;
const sources = new Map<string, Source>();

function sourceAt(path: string): Source {
  const known = sources.get(path);
  if (known !== undefined) return known;
  const text = readFileSync(path, "utf8");
  const source: Source = { text, names: codeFile(text).names, bodies: new Map() };
  sources.set(path, source);
  return source;
}

/** The files of a package and of what it uses, the nearest first. */
function around(r: Rewrite, p: PlannedPackage): Source[] {
  const byId = new Map(r.plan.packages.map((x) => [x.id, x]));
  const queue = [p];
  const files = new Set<string>();
  for (let at = 0; at < queue.length && files.size < NEAR_FILES; at++) {
    for (const f of queue[at]!.files) files.add(f.path);
    for (const id of queue[at]!.uses) if (!queue.includes(byId.get(id)!)) queue.push(byId.get(id)!);
  }
  return [...files].slice(0, NEAR_FILES).map((f) => sourceAt(join(r.root, f)));
}

function bodyIn(source: Source, name: string): string | undefined {
  if (!source.names.has(name)) return undefined;
  if (!source.bodies.has(name)) source.bodies.set(name, bodyOf(source.text, name));
  return source.bodies.get(name);
}

/** The line `at` of a text and what is indented deeper: a class, or a member of one. */
export function blockAt(text: string, at: number): string {
  const lines = text.split(/\r?\n/);
  const deep = (l: string): number => l.length - l.trimStart().length;
  const end = lines.findIndex((l, i) => i > at && l.trim() !== "" && deep(l) <= deep(lines[at]!) && !/^\s*[)\]}]/.test(l));
  return lines.slice(at, end < 0 ? undefined : end).join("\n");
}

/** A class of this file as a source of its own, in which every name is a member. */
function classIn({ text, names }: Source, name: string): Source | undefined {
  const at = names.get(name)?.find((i) => /\bclass\b/.test(text.split(/\r?\n/)[i]!));
  if (at === undefined) return undefined;
  const own = blockAt(text, at);
  return { text: own, names: codeFile(own).names, bodies: new Map() };
}

/** A member of a class and the ones it calls on the same object. */
function members(cls: Source, name: string, seen = new Set<string>()): string[] {
  if (seen.has(name)) return [];
  seen.add(name);
  const own = (cls.names.get(name) ?? []).filter((at) => at > 0).map((at) => blockAt(cls.text, at));
  return [...own, ...own.flatMap((text) => [...text.matchAll(/\b(?:this|self)\.#?(\w+)/g)]).flatMap((m) => members(cls, m[1]!, seen))];
}

/**
 * The code that a call can reach: what it begins with, and the functions that this calls or hands on, as far as these
 * files define them. A function without a name of its own begins with its file.
 */
function reached(own: Source, begins: readonly string[], names: readonly string[], others: () => readonly Source[]): string {
  const texts = [...begins];
  const seen = new Set(names);
  for (let at = 0; at < texts.length && texts.length < MOST_BODIES; at++) {
    for (const [, called, given] of texts[at]!.matchAll(USED)) {
      const next = called ?? given!;
      if (seen.has(next)) continue;
      seen.add(next);
      const here = bodyIn(own, next);
      const found = here === undefined ? others().flatMap((f) => bodyIn(f, next) ?? []) : [here];
      if (found.length <= MOST_PLACES) texts.push(...found);
    }
  }
  return texts.join("\n");
}
