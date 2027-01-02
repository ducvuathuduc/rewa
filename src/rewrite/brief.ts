// `rewrite brief`: gives a package to one writer and prints everything that
// writer needs, in the order it is needed. The writer may be an agent that
// knows nothing else about the project, and pays for every line.

import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { DefaultRegistry } from "../adapters/index.js";
import { KitBuildError } from "../adapters/lang/kit.js";
import { PythonToolError } from "../adapters/lang/python.js";
import { adviceFor, librariesFor } from "../catalog/advice.js";
import { trapsFor } from "../catalog/traps.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import { languageName } from "../toolkit-cli/languages.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { type Answer, checkCommand, command, count, few, here, paragraphs } from "./answer.js";
import { LACKS, howToInstall } from "./libraries.js";
import { linkLines, notYet } from "./links.js";
import { snapshotPart } from "./history.js";
import { planned, usable } from "./port.js";
import { standingOf, worked } from "./progress.js";
import { onlyInside } from "./reach.js";
import { HOME, type PackageState, type PlannedPackage, type Rewrite, type State, changeState, packageOf, readNotes } from "./state.js";
import { TARGETS } from "./targets.js";
import { type Declared, declarations, findLater, howMany, readable } from "./units.js";

/** A brief that is longer is not read to its end. Declarations give way first: all of them are in a file. */
const MOST_LINES = 150;
/** A file of this size is written in two steps: what it declares, then function by function. */
const LONG_FILE = 1500;

export interface BriefArgs {
  package?: string;
  /** Who takes it. */
  by?: string;
  /** Shows the brief of a package that is in work. */
  again?: boolean;
  approve?: boolean;
}

export async function brief(ctx: CommandContext, r: Rewrite, args: BriefArgs): Promise<Answer> {
  const p = packageOf(r, args.package ?? "");
  const state = await take(ctx, r, p, args);
  const registry = ctx.registry();
  const why = await findLater(registry, r, p, args.approve === true);
  const found = await declared(registry, r, p, args.approve === true);
  return written(ctx, r, p, state, { declared: found.rows, ...(found.problem ?? why) === undefined ? {} : { problem: found.problem ?? why } });
}

/** Marks the package as taken, unless somebody works on it, it is done, or what it uses is not there yet. */
function take(ctx: CommandContext, r: Rewrite, p: PlannedPackage, args: BriefArgs): Promise<State> {
  return changeState(r, (state) => {
    const row = standingOf(r, state, p, usable(r, state));
    const s = row.s;
    const other = `Take another one: ${command(ctx, r.root, "next")}`;
    const mine = args.again === true || (args.by !== undefined && args.by === s.by);
    const keep = (): State => {
      const now = state[p.id]!;
      const by = args.by ?? now.by;
      snapshotPart(r, p, { at: new Date().toISOString(), ...(by === undefined ? {} : { by }), state: JSON.parse(JSON.stringify(now)) as PackageState });
      return state;
    };
    if (row.standing === "done" || row.standing === "changed") return keep();
    if (row.standing === "working") {
      if (!mine) throw new CliStop(3, `somebody works on ${worked(row)}. ${other}. When it is yours, or its writer is gone, read its brief with --again.`);
      // Whoever takes it over has failed no check yet.
      if (args.again === true && (args.by === undefined || args.by !== s.by)) s.tries = 0;
      if (args.by !== undefined) s.by = args.by;
      return keep();
    }
    if (row.waits.length > 0) throw new CliStop(3, `${p.id} uses ${few(row.waits)}, which ${row.waits.length === 1 ? "has" : "have"} no version that compiles yet. ${other}`);
    const now = new Date().toISOString();
    const { by: _by, reason: _reason, found: _found, ...rest } = s;
    state[p.id] = { ...rest, status: "taken", tries: 0, differs: [], at: now, since: now, ...(args.by === undefined ? {} : { by: args.by }) };
    return keep();
  });
}

interface Functions {
  declared: Declared[];
  /** Why the functions, or their declarations, are not known. */
  problem?: string;
}

/** What REWA calls in this package. An outline declares the functions of the packages that fill it. */
async function declared(registry: DefaultRegistry, r: Rewrite, p: PlannedPackage, run: boolean): Promise<{ rows: Declared[]; problem?: string }> {
  const rows: Declared[] = [];
  for (const q of p.part === "outline" ? r.plan.packages.filter((x) => x.uses.includes(p.id)) : [p]) {
    if (q.units === undefined || q.units.length === 0) continue;
    try {
      rows.push(...(await declarations(registry.get(`${q.language}->${r.plan.to}`), r, q, run)));
    } catch (error) {
      // The compiler of the original is gone, or fails today: the names are known nevertheless.
      if (!(error instanceof KitBuildError || error instanceof PythonToolError)) throw error;
      return { rows: q.units.map((u) => ({ unit: u, name: u.name ?? u.symbol })), problem: error.message.split("\n")[0]! };
    }
  }
  return { rows };
}

function written(ctx: CommandContext, r: Rewrite, p: PlannedPackage, state: State, f: Functions): Answer {
  const { plan } = r;
  const target = TARGETS[plan.to]!;
  const s = state[p.id]!;
  const [from, to] = [languageName(p.language), languageName(plan.to)];
  const byId = new Map(plan.packages.map((x) => [x.id, x]));
  const outline = p.uses.map((u) => byId.get(u)!).find((u) => u.part === "outline");
  const call = f.declared.filter((d) => d.error === undefined && d.undeclared === undefined);
  const check = checkCommand(ctx, r, p);
  const code = p.files.map((x) => readFileSync(join(r.root, x.path), "utf8")).join("\n");
  const names = (text: string): string => text.replaceAll("NAME", plan.name).replaceAll("CRATE", plan.name.replaceAll("-", "_"));
  const pair = ctx.registry().has(`${p.language}->${plan.to}`) ? ctx.registry().get(`${p.language}->${plan.to}`) : undefined;
  const rules = [
    ...target.rules.map(names),
    ...(pair?.style?.rules ?? []).filter((x) => !/^(?:Put go\.mod|Write each module at the same|Write a Cargo library)/.test(x)),
    ...(p.part === "outline" ? [] : ['Write all of it. A check fails on TODO, FIXME, "stub" and "not implemented", also in a comment.']),
    "Write only the files above. When you need another file, begin its name with the name of one of yours. Leave the files of others and the original as they are.",
  ];
  const traps = trapsFor(p.language, plan.to, code);
  const advice = adviceFor(p.language, plan.to, code);
  const libraries = librariesFor(p.language, plan.to, p.packages);
  const notes = readNotes(r);
  const long = p.part === "code" && p.files.some((x) => x.lines > LONG_FILE);

  const above = [
    [
      `${p.id}: package ${p.order} of ${plan.packages.length}, wave ${p.wave}. ${from} to ${to}, ${count(p.files.length, "file")}, ${count(p.lines, "line")}.`,
      ...(p.part === "outline" ? [`This is an outline: these files all use each other. Write every type, constant and signature in them and no logic: the body of each function is \`${target.empty}\`. ${few(p.usedBy, 6)} fill the bodies in afterwards, at the same time.`] : []),
      ...(outline === undefined ? [] : [`All declarations of these files are there, with bodies that fail. Write the bodies and keep the declarations: other packages use them and are written at the same time.`]),
      ...(long ? [`A file of this size is written in two steps. First all its types and signatures, each body \`${target.empty}\`. Then the bodies, function by function: the check says which ones match, and counts no failed try while some are missing.`] : []),
      ...(s.status === "passed" || s.status === "built" ? ["It is done. Check it again when you change a file of it."] : []),
    ],
    ["Read and write:", ...pairs(p).map(([paths, path]) => `  ${paths} -> ${here(ctx, r, path)}${existsSync(join(r.root, path)) && outline === undefined ? " (there already: read it first)" : ""}`), ...(p.starts ?? []).map((s) => `  the command ${s.name} -> ${here(ctx, r, s.to)}: it only calls ${s.calls} of ${s.from}`)],
    [
      ...(p.uses.length === 0 ? (p.outside === undefined ? ["It uses no other package."] : []) : ["It uses these packages. Read what they declare and call it, never write it again:", ...p.uses.slice(0, 15).flatMap((u) => [`  ${u}${stands(state[u]!)}: ${few(planned(r, byId.get(u)!).map((x) => here(ctx, r, posix.join(plan.out, x))), 6)}`, ...(state[u]!.told ?? []).slice(-3).map((t) => `    Its writer says: ${t}`)]), ...(p.uses.length > 15 ? [`  and ${few(p.uses.slice(15), 20)}`] : [])]),
      ...notYet(ctx, r, [p]),
      ...linkLines(r, p),
      ...(p.usedBy.length === 0 ? [] : [`These use it: ${few(p.usedBy, 8)}`]),
    ],
  ];
  const own = f.declared.filter((d) => onlyInside(r)(d.unit)).map((d) => d.name);
  const below = [
    unread(ctx, r, p, f, call.length),
    own.length === 0 ? [] : [`Only the original itself calls ${few(own, 12)}. Leave ${own.length === 1 ? "it" : "them"} out when the port does not need ${own.length === 1 ? "it" : "them"}.`],
    p.packages.length === 0 ? [] : [`Outside libraries of the original: ${few(p.packages.map((n) => (p.optional?.includes(n) ? `${n} (optional: the original behaves differently without it)` : n)), 20)}. When you choose one for ${to}, tell the others: ${command(ctx, r.root, 'note "<what for what>"')}`, ...libraries.map((l) => `  - ${l}`)],
    notes.length === 0 ? [] : ["Decisions that hold for every package:", ...notes.slice(-40).map((n) => `  - ${n}`), ...(notes.length > 40 ? [`  and ${count(notes.length - 40, "older one")} in ${HOME}/notes.md`] : [])],
    ["Rules:", ...rules.map((x) => `  - ${x}`)],
    traps.length === 0 ? [] : [`Calls in this code that behave differently in ${to}:`, ...traps.slice(0, 15).map((t) => `  - ${t}`)],
    advice.length === 0 ? [] : [`What this code needs in ${to} to be exact and fast:`, ...advice.map((t) => `  - ${t}`)],
    p.tests.length === 0 ? [] : [`Tests of the original that show how it is used: ${few(p.tests, 5)}`],
    [
      "When the files are written:",
      `  1. ${check}`,
      "  2. Repair what it shows and check again. When two repairs did not help, write the function anew from the original.",
      `  3. When six checks failed: ${command(ctx, r.root, `block ${p.id} --why "<what is in the way>"`)}`,
      ...(p.usedBy.length === 0 ? [] : [`  4. When it has passed, tell the writers of ${few(p.usedBy, 3)} what your declarations do not show, such as a changed name or type: ${command(ctx, r.root, `note --for ${p.id} "<one sentence>"`)}`]),
      "  Stop when the check has passed or the package is blocked.",
    ],
  ];
  const room = MOST_LINES - paragraphs(...above, ...below).split("\n").length;
  const kept = `${HOME}/briefs/${p.part === "outline" ? "<package>" : p.id}.json`;
  return {
    exitCode: 0,
    text: paragraphs(...above, wanted(ctx, r, p, call, Math.max(room, 30), kept), ...below),
    json: {
      schema: "rewa.rewrite-brief/1", package: p.id, order: p.order, total: plan.packages.length, wave: p.wave, part: p.part, from: p.language, to: plan.to, status: s.status, files: p.files,
      uses: p.uses.map((u) => ({ package: u, status: state[u]!.status, files: byId.get(u)!.files.map((x) => x.to), ...(state[u]!.told === undefined ? {} : { told: state[u]!.told }) })), usedBy: p.usedBy,
      functions: call.map(({ unit, name, port, never, found }) => ({ ...unit, name, port, never, found })), notCalled: [...(p.uncalled ?? []), ...f.declared.filter((d) => d.error !== undefined).map((d) => ({ name: d.name, reason: d.error }))], ...(f.problem === undefined ? {} : { problem: f.problem }),
      libraries: p.packages, replacements: libraries, notes, rules, traps, advice, tests: p.tests, check,
    },
  };
}

/** Each file to write with the ones it comes from: a header and its code become one file in most languages. */
function pairs(p: PlannedPackage): [string, string][] {
  const out = new Map<string, string[]>();
  for (const f of p.files) out.set(f.to, [...(out.get(f.to) ?? []), `${f.path} (${count(f.lines, "line")})`]);
  return [...out].map(([to, from]) => [from.join(" and "), to]);
}

/** What somebody has to know about a used package that is not simply done. */
const stands = (s: PackageState): string => (s.status === "passed" || s.status === "built" ? "" : s.status === "blocked" ? ` (blocked: ${s.reason ?? "unknown reason"}. Its last version compiles)` : " (in work. Its last version compiles)");

/** A method in the declaration of its class: `impl Cart { pub fn new() -> Cart; pub fn add(&mut self, x: f64) }`. */
const IN_CLASS = /^(\w+ \w+) \{ (pub fn .*) \}$/;

/** What stands together in a brief: a function with its types, or a class with all of its methods. */
function pieces(call: readonly Declared[]): { of: Declared[]; lines: string[] }[] {
  const out = new Map<string, { of: Declared[]; types: string[]; head?: string; members: string[] }>();
  for (const d of call) {
    const lines = (d.port ?? d.name).split("\n");
    const [, head, members] = IN_CLASS.exec(lines.at(-1)!) ?? [];
    const key = `${d.unit.file}#${head ?? d.unit.symbol}`;
    const piece = out.get(key) ?? { of: [], types: [], members: [], ...(head === undefined ? {} : { head }) };
    piece.of.push(d);
    piece.types.push(...(head === undefined ? lines : lines.slice(0, -1)));
    piece.members.push(...(members?.split("; ") ?? []).filter((m) => !piece.members.includes(m)));
    out.set(key, piece);
  }
  return [...out.values()].map(({ of, types, head, members }) => ({ of, lines: [...types, ...(head === undefined ? [] : [`${head} {`, ...members.map((m) => `  ${m}`), "}"])] }));
}

/** The functions REWA calls, by the file they belong in. */
function wanted(ctx: CommandContext, r: Rewrite, p: PlannedPackage, call: readonly Declared[], room: number, kept: string): string[] {
  if (call.length === 0) return [];
  const to = new Map(r.plan.packages.flatMap((q) => q.files.map((f) => [f.path, f.to] as const)));
  const groups = new Map<string, string[]>();
  let left = 0;
  let used = 3;
  const said = new Set<string>();
  for (const { of, lines } of pieces(call)) {
    const [d] = of as [Declared];
    const own = d.unit.symbol.replace(/\(.*$/, "").split(/[.:\\#]+/).at(-1)!;
    const never = [...new Set(of.flatMap((x) => x.never ?? []))];
    const about = [
      ...(own === d.name || d.unit.symbol === d.name ? [] : [`${own === "default" ? "the default export" : d.unit.symbol} of ${d.unit.file}`]),
      ...(never.length === 0 ? [] : [`no call gives ${never.join(", ")}`]),
      ...(d.makingThrows === true ? [`new ${d.name.split(".")[0]} throws for some values: return that error`] : []),
    ];
    // A type that two functions take is declared once.
    const known = (l: string): boolean => /^\s*(?:pub |public |export )?(?:struct|type|enum|interface|record|class|data class|typedef|@dataclass)\b/.test(l) && said.has(l);
    const text = [...lines.filter((l) => !known(l)), ...(about.length === 0 ? [] : [`  (${about.join("; ")})`])];
    if (used + text.length > room) {
      left += of.length;
      continue;
    }
    for (const l of lines) said.add(l);
    const file = here(ctx, r, to.get(d.unit.file) ?? d.unit.file);
    used += text.length + (groups.has(file) ? 0 : 1);
    groups.set(file, [...(groups.get(file) ?? []), ...text]);
  }
  const learned = call.filter((d) => d.found !== undefined);
  const called = howMany([{ language: p.language, units: call.map((d) => d.unit) }]);
  return [
    `REWA calls ${called}${p.part === "outline" ? " in these files" : ""} and compares ${call.length === 1 ? "it" : "each"} with the original. Keep the names, the order of the parameters and what the types hold; the names of types are free:`,
    ...(called.includes("method") ? ["For a method REWA makes an object, calls other methods first, and compares the answer and what the object shows after it."] : []),
    ...[...groups].flatMap(([file, lines]) => [`  ${file}`, ...lines.map((l) => `    ${l}`)]),
    ...(left === 0 ? [] : [`  and ${count(left, "more", "more")}: "port" in ${kept}`]),
    ...(learned.length === 0 ? [] : [`Nothing declares the types of ${few(learned.map((d) => `${d.found!.join(", ")} in ${d.name}`), 10)}. They are what calls of the original show; its code may allow more.`]),
  ];
}

/** What no check of this package compares, with the reason. */
function unread(ctx: CommandContext, r: Rewrite, p: PlannedPackage, f: Functions, called: number): string[] {
  const unknown = f.declared.filter((d) => d.undeclared !== undefined);
  const why = new Map<string, string[]>();
  for (const { name, reason } of [...(p.uncalled ?? []), ...f.declared.filter((d) => d.error !== undefined).map((d) => ({ name: d.name, reason: d.error! }))]) why.set(reason, [...(why.get(reason) ?? []), name]);
  const groups = [...why].sort((a, b) => b[1].length - a[1].length);
  const all = [
    ...(f.problem === undefined ? [] : [`REWA cannot read the ${languageName(p.language)} functions now: ${f.problem}. ${readable(p.language, f.problem, p.module)}Give every public function the name and the parameters it has in the original, so that REWA can compare it later.`]),
    ...(unknown.length === 0 ? [] : [`Nothing declares the types of these, and REWA finds them out by calling the original. Allow it, and this brief shows the declarations: ${command(ctx, r.root, `brief ${p.id} --again --approve`)}`, ...unknown.slice(0, 8).map((d) => `  ${d.name}: ${d.undeclared!.join(", ")}`), ...(unknown.length > 8 ? [`  and ${count(unknown.length - 8, "more", "more")}`] : [])]),
    ...(groups.length === 0 ? [] : [`REWA cannot call these, so nothing compares them before the finished program runs. Write them with special care:`, ...groups.slice(0, 8).map(([reason, names]) => `  ${few(names, 8)}: ${reason}`), ...(groups.length > 8 ? [`  and ${count(groups.slice(8).flatMap(([, n]) => n).length, "more", "more")} for other reasons`] : [])]),
    ...(groups.some(([reason]) => reason.startsWith(LACKS)) ? [`Install the libraries with ${howToInstall(r.root, r.plan.packages)}, and this brief shows what REWA compares: ${command(ctx, r.root, `brief ${p.id} --again --approve`)}`] : []),
  ];
  if (all.length > 0 || called > 0 || p.part === "outline") return all;
  return [`REWA calls no function in ${p.files.length === 1 ? "this file" : "these files"}: the check compiles ${p.files.length === 1 ? "it" : "them"}, and the check of the finished program has to show the rest.`];
}
