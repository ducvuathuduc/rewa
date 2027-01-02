// `rewrite check <package>`: builds one package of the port together with the
// finished versions of what it uses, compares its functions with the original
// and keeps the result. Nothing that another agent is just writing takes part,
// so its half-written files never fail this check.

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, posix } from "node:path";
import type { DefaultRegistry } from "../adapters/index.js";
import type { AdapterPair, BuildResult } from "../adapters/types.js";
import { currentKeyValues } from "../config.js";
import type { StubHit } from "../engine/types.js";
import type { GateRow, PackageGateResult } from "../port-project/package-gate.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import type { ProgressLine } from "../toolkit-cli/gate-progress.js";
import { type GateFacts, byReason, fromHere, gateJson, gateText, saveGateResult } from "../toolkit-cli/gate-summary.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { paint } from "../ui.js";
import { type Answer, briefCommand, checkCommand, command, count, few, here, paragraphs } from "./answer.js";
import { buildPort, compareFunctions, unwritten } from "./compare.js";
import { howToInstall, lacks } from "./libraries.js";
import { kindsOf, repeated } from "./patterns.js";
import { type Stage, type Staged, fillStage, keepGood, leaveStage, linked, ownership, planned, stageFiles, takeStage, usable, writeModuleLists } from "./port.js";
import { sameMistakes, standings } from "./progress.js";
import { INTERNAL, onlyInside } from "./reach.js";
import { declareAll } from "./start.js";
import { MAX_ORIGINAL_FILES, type OriginalDiff, type PackageState, type PlannedPackage, type Rewrite, type State, type Uncalled, changeState, compareOriginal, packageOf, readState, replaceFile } from "./state.js";
import { chooseToolchain } from "./targets.js";
import { withUsed } from "./unchanged.js";
import { type Declared, declarations, findLater, lackingLine, plainReason, whatTheyAre } from "./units.js";

/** From this failed check in a row on, repairing one thing after the other leads nowhere. */
const WRITE_ANEW = 3;
const GIVE_UP = 6;
/** Differing calls per function in the JSON; the report has all of them. */
const JSON_CALLS = 3;
/** Loading a file of these languages runs what stands in it. */
export const LOADING_RUNS = /^(?:python|php|ruby)$/;

/** What a check found, before anything is stored or printed. */
export interface Found {
  status: "passed" | "built" | "differs";
  gate: PackageGateResult;
  unchecked: Uncalled[];
  /** Places that nobody has finished. While there are some, a failed check is no failed try. */
  unwritten: StubHit[];
  compiles: boolean;
}

/** What the check says when the original differs from the digest that `start` recorded. */
export function originalChanged(ctx: CommandContext, r: Pick<Rewrite, "root" | "plan">, diff: OriginalDiff): string {
  const parts = [
    ...(diff.changed.length === 0 ? [] : [`changed: ${few(diff.changed, 20)}`]),
    ...(diff.added.length === 0 ? [] : [`new: ${few(diff.added, 20)}`]),
    ...(diff.missing.length === 0 ? [] : [`missing: ${few(diff.missing, 20)}`]),
  ];
  return `the original changed since the rewrite began (${parts.join("; ")}). Put the original back, or start the rewrite again if the change is on purpose: ${command(ctx, r.root, `start --to ${r.plan.to} --again`)}`;
}

/** What a check says about the digest of the original: missing for an older rewrite, or capped for a large one. */
export function originalNotice(diff: OriginalDiff): string | undefined {
  if (!diff.recorded) return "The original was not compared: this rewrite has no digest of it, because an older version of REWA opened it.";
  if (diff.capped) return `The original was compared only up to ${(diff.maxFiles || MAX_ORIGINAL_FILES).toLocaleString("en-US")} files; the digest is capped there.`;
  return undefined;
}

export async function check(ctx: CommandContext, r: Rewrite, args: { package?: string; approve?: boolean }, line: ProgressLine): Promise<Answer> {
  if (args.package === undefined) throw new CliStop(2, `name a package, for example ${checkCommand(ctx, r, r.plan.packages[0]!)}, or check the whole port: ${command(ctx, r.root, "check --all --approve")}`);
  const p = packageOf(r, args.package);
  const original = compareOriginal(r);
  if (original.recorded && original.changed.length + original.added.length + original.missing.length > 0) throw new CliStop(3, originalChanged(ctx, r, original));
  const note = originalNotice(original);
  const stop = (message: string): CliStop => new CliStop(3, note === undefined ? message : `${message} ${note}`);
  const began = new Date().toISOString();
  const missing = planned(r, p).filter((f) => !existsSync(join(r.port, f)));
  if (missing.length > 0) throw stop(`${p.id} is not written yet: ${few(missing.map((f) => here(ctx, r, posix.join(r.plan.out, f))))} ${missing.length === 1 ? "is" : "are"} missing. What to write: ${briefCommand(ctx, r, p)}`);
  const ready = usable(r, readState(r));
  const waits = p.uses.filter((u) => !ready.has(u));
  if (waits.length > 0) throw stop(`${p.id} uses ${few(waits)}, which ${waits.length === 1 ? "has" : "have"} no version that compiles yet. Check that first: ${checkCommand(ctx, r, { id: waits[0]! })}`);

  const registry = ctx.registry();
  const pair = pairOf(registry, p.language, r.plan.to);
  // Listing the functions of some languages loads their files.
  const unknown = await findLater(registry, r, p, args.approve === true);
  const declared = p.units === undefined || p.units.length === 0 || p.part === "outline" ? [] : await declarations(pair, r, p, args.approve === true);
  const call = declared.filter((d) => d.error === undefined);
  if (args.approve !== true && (call.length > 0 || LOADING_RUNS.test(r.plan.to))) throw stop(`this check runs ${call.length > 0 ? `${count(call.length, "function")} of the original and of the port` : "code of the port"} on this computer. Allow it: ${checkCommand(ctx, r, p)}`);
  await chooseToolchain(pair, checkCommand(ctx, r, p));

  await changeState(r, (state) => {
    const s = state[p.id]!;
    if (s.status === "open") s.status = "taken";
    // Whoever checks it works on it, and nobody gets it while its check runs.
    s.since ??= began;
    s.at = began;
    const others = r.plan.packages.filter((q) => q !== p && (state[q.id]!.status === "taken" || state[q.id]!.status === "differs"));
    writeModuleLists(r, new Set(others.flatMap((q) => planned(r, q))));
  });

  const stage = takeStage(r);
  try {
    line.say(`Building ${p.id} ...`);
    const uses = linked(r, p.id, "uses");
    const built = await buildStage(r, stage, (left) => stageFiles(r, p, left), (own) => buildPort(pair, stage.port, own, call.length > 0), (f, own) => own.includes(f), uses);
    if (built.result.exitCode === 127 || built.result.exitCode === 124) throw stop(built.result.output);
    if (built.broken.length > 0) throw stop(`${few(built.broken)}, which ${p.id} uses, ${built.broken.length === 1 ? "does" : "do"} not compile any more:\n${readableOutput(ctx, r, stage, built.result.output).split("\n").slice(0, 12).map((l) => `    ${l}`).join("\n")}\nCheck that first: ${checkCommand(ctx, r, { id: built.broken[0]! })}`);
    const holes = unwritten(r, p, stage.port, built.own);
    const gate = built.result.exitCode !== 0 ? failedBuild(readableOutput(ctx, r, stage, built.result.output)) : call.length > 0 ? await compareFunctions(ctx, r, pair, stage.port, built.own, call, line) : NOTHING;
    const why = gate.build === undefined && call.length > 0 && gate.units.length === 0 ? await lacks(r, [p]) : undefined;
    if (why !== undefined) throw stop(`nothing of ${p.id} was compared: ${why}. Install its libraries with ${howToInstall(r.root, [p])}, then run ${checkCommand(ctx, r, p)} again`);
    const found = judge(r, p, readState(r), gate, declared, holes, unknown, built.result.exitCode === 0);
    const lacking = await lackingLine(ctx, r, [p], args.approve === true);
    line.end();
    return await store(ctx, r, p, { stage, own: built.own, left: built.left, began, found, call, line, pair, lacking, ...(note === undefined ? {} : { originalNote: note }) });
  } finally {
    leaveStage(stage);
  }
}

const NOTHING: PackageGateResult = { decision: "passed", exitCode: 0, units: [], notChecked: [] };
export const failedBuild = (output: string): PackageGateResult => ({ decision: "failed", exitCode: 1, units: [], notChecked: [], build: output });

/** The pair that compares these languages, or, when the original can only be read, any one that builds the port. */
export function pairOf(registry: DefaultRegistry, from: string, to: string): AdapterPair {
  const own = `${from}->${to}`;
  return registry.get(registry.has(own) ? own : registry.names().find((n) => n.endsWith(`->${to}`))!);
}

export interface Built {
  result: BuildResult;
  /** The files that this check is about. */
  own: string[];
  /** What was left out because it does not compile and nothing here uses it: packages and files, each with the first error in it. */
  left: Map<string, string>;
  /** Packages in use whose finished version does not compile any more. */
  broken: string[];
}

/**
 * Fills the copy and builds it. Errors that are only in files which this check is not about say nothing: then what
 * they belong to stays out, unless it is used.
 */
export async function buildStage(r: Rewrite, stage: Stage, files: (without: ReadonlySet<string>) => Staged, build: (own: readonly string[]) => Promise<BuildResult>, mine: (file: string, own: readonly string[]) => boolean, uses: ReadonlySet<string>): Promise<Built> {
  const left = new Map<string, string>();
  const without = new Set<string>();
  const owner = ownership(r);
  for (;;) {
    let staged = files(without);
    while (!fillStage(r, stage, staged.files)) staged = files(without);
    const result = await build(staged.own);
    const done: Built = { result, own: staged.own, left, broken: [] };
    if (result.exitCode === 0) return done;
    const output = plainPaths(result.output, stage.port, "");
    const named = filesNamed(r, output, staged.files);
    if (named.length === 0 || named.some((f) => mine(f, staged.own))) return done;
    const bad = new Map(named.map((f) => [owner(f)?.id ?? f, f]));
    const broken = [...bad.keys()].filter((b) => uses.has(b));
    if (broken.length > 0 || [...bad.keys()].every((b) => without.has(b))) return { ...done, broken };
    // Without a file that they use, the files of this check only have errors that come from this.
    const used = await withUsed(r, stage, staged.own.filter((f) => mine(f, staged.own)));
    if (named.some((f) => owner(f) === undefined && used.has(f))) return done;
    for (const [b, file] of bad) {
      without.add(b);
      left.set(b, firstError(output, file));
    }
  }
}

/** What a compiler says first about a file: the line that names it, with the message where that has a line of its own above. */
function firstError(output: string, file: string): string {
  const lines = output.split(/\r?\n/).map((l) => l.trim());
  const at = lines.findIndex((l) => l.replaceAll("\\", "/").includes(file));
  const [, place] = /^-+>\s*(.*)$/.exec(lines[at]!) ?? [];
  return place === undefined ? lines[at]! : `${place}: ${lines.slice(0, at).reverse().find((l) => /^error/.test(l)) ?? "it does not compile"}`;
}

/** The source files of the copy that the output of a compiler names. */
export function filesNamed(r: Rewrite, output: string, files: ReadonlyMap<string, string>): string[] {
  const code = new Set(r.plan.packages.flatMap((q) => q.files.map((f) => posix.extname(f.to))));
  const said = output.replaceAll("\\", "/").match(/[^\s:"'`()[\]<>,;=]+\.\w+/g) ?? [];
  return [...new Set(said.map((w) => w.replace(/^[./]+/, "")))].filter((f) => code.has(posix.extname(f)) && files.has(f));
}

/**
 * Output in which the paths of the copy are those of the port, as `place` calls it: nobody should repair the copy.
 * A compiler may name a file from the folder it runs in, or a folder above by its short Windows name.
 */
export function plainPaths(output: string, copy: string, place: string): string {
  const parts = copy.split(/[\\/]+/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // The whole path, or its end: `.rewa/rewrite/stage/1/port` at least.
  const ends = parts.slice(0, -4).map((_, i) => parts.slice(i).join(String.raw`[\\/]+`)).join("|");
  const before = String.raw`(?:file:/+|[\\/]{2}\?[\\/])?(?:[A-Za-z]:)?(?:[^\s:"'()<>|?*,;=[\]]{0,300}[\\/])?`;
  return output.replace(new RegExp(String.raw`${before}(?:${ends})(?:[\\/]+([^\s:"'()]*)|(?![\w-]))`, process.platform === "win32" ? "gi" : "g"), (_, rest?: string) => (rest === undefined ? place || "." : posix.join(place, rest.replaceAll("\\", "/"))));
}
export function readableOutput(ctx: CommandContext, r: Rewrite, stage: Stage, output: string): string {
  const out = here(ctx, r, r.plan.out);
  // Most compilers name a file from the folder they run in.
  return plainPaths(output, stage.port, out).replace(/(?<![\w./\\:@-])[\w.-]+(?:[\\/]+[\w.-]+)*\.\w+(?=[:(\s]|$)/gm, (file) => (existsSync(join(stage.port, file)) ? posix.join(out, file.replaceAll("\\", "/")) : file));
}

/** Whether a function failed only because it, or one that it calls, has no body yet. */
const answersNothing = (u: GateRow): boolean => u.examples !== undefined && u.examples.length > 0 && u.examples.every((e) => /not ?(?:yet )?implemented|unimplemented/i.test(e.port));

/** How a language says that the port does not have a function, and that several could be meant. */
const NOT_THERE = / port has (?:no public function|\d+ functions) for | does not export \S+ as the /;
const absence = (u: GateRow): string | undefined => [u.reason, u.build, ...(u.examples ?? []).map((e) => e.port)].find((t) => t !== undefined && NOT_THERE.test(t));
/** Whether no call reached a function, because the port does not have it or has several that could be meant. */
export const isAbsent = (u: GateRow): boolean => absence(u) !== undefined;
const isTwice = (u: GateRow): boolean => / port has \d+ functions for /.test(absence(u) ?? "");

/** What a call gives in the port when its values have no place in the parameters there: nothing of the port ran. */
const NOT_TAKEN = /^gives no result: input cannot be built/;
const isRefused = (u: GateRow): boolean => u.examples !== undefined && u.examples.length > 0 && u.examples.every((e) => NOT_TAKEN.test(e.port));
/** The calls of a function that reached the port. The others compared nothing. */
export const callsReached = (u: GateRow): number => (isAbsent(u) ? 0 : Math.max(0, u.cases - (isRefused(u) ? Math.max(u.differences ?? 0, u.examples!.length) : (u.examples ?? []).filter((e) => NOT_TAKEN.test(e.port)).length)));

/** What the results say about the package. */
export function judge(r: Rewrite, p: PlannedPackage, state: State, gate: PackageGateResult, declared: readonly Declared[], holes: StubHit[], unknown: string | undefined, compiles: boolean): Found {
  const names = new Map(declared.flatMap((d) => [[`${d.unit.file}#${d.name}`, d], [d.name, d]] as const));
  // A port may do the work of such a function in another way. The ones that users call reach it.
  const needless = new Set(gate.units.filter((u) => u.verdict !== "parity" && (isAbsent(u) || isRefused(u)) && names.has(u.api) && onlyInside(r)(names.get(u.api)!.unit)));
  const unchecked: Uncalled[] = [
    ...(unknown === undefined ? [] : [{ name: `the functions of ${p.id}`, reason: `REWA cannot read them now: ${unknown}` }]),
    ...(p.uncalled ?? []),
    ...declared.filter((d) => d.error !== undefined).map((d) => ({ name: d.name, reason: d.error! })),
    ...gate.notChecked.map((n) => ({ name: names.get(n.api)?.name ?? n.api, reason: plainReason(n.reason) })),
    ...[...needless].map((u) => ({ name: u.api, reason: `${INTERNAL}only the original itself calls this code, and the port ${isTwice(u) ? "has several functions with this name. Keep one of them public to compare it" : isAbsent(u) ? "has no such function" : "takes other values there"}` })),
  ];
  // The bodies of a circle are written side by side: one that calls an empty body of another can only wait for it.
  const others = r.plan.packages.filter((q) => q !== p && q.part === "code" && !/^(?:passed|built)$/.test(state[q.id]!.status) && q.uses.some((u) => p.uses.includes(u) && r.plan.packages.some((o) => o.id === u && o.part === "outline")));
  // A place of its own that has no body is named by its line, so nothing more is said about the functions that need it.
  const called = gate.units.filter((u) => !needless.has(u));
  const rows = called.filter((u) => u.verdict === "parity" || !(holes.length > 0 || others.length > 0) || !answersNothing(u));
  if (holes.length === 0) for (const u of called) if (!rows.includes(u)) unchecked.push({ name: u.api, reason: `it calls a function that has no body yet. Check ${p.id} again when ${few(others.map((q) => q.id))} ${others.length === 1 ? "is" : "are"} done` });
  const failed = rows.some((u) => u.verdict !== "parity") || !compiles || gate.reason !== undefined || holes.length > 0;
  return { status: failed ? "differs" : rows.length > 0 ? "passed" : "built", gate: { ...gate, units: rows, notChecked: [] }, unchecked, unwritten: holes, compiles };
}

interface Checked {
  stage: Stage;
  own: string[];
  left: Built["left"];
  began: string;
  found: Found;
  call: readonly Declared[];
  line: ProgressLine;
  pair: AdapterPair;
  /** Functions that this version of REWA finds in the package and the plan of an older one lacks. */
  lacking: { names: string[]; line: string[] };
  /** Said when the original has no digest or its digest is capped. */
  originalNote?: string;
}

async function store(ctx: CommandContext, r: Rewrite, p: PlannedPackage, c: Checked): Promise<Answer> {
  const { found } = c;
  const failing = found.gate.units.filter((u) => u.verdict !== "parity");
  const good = found.status !== "differs";
  const old = readState(r)[p.id]!;
  const state = await changeState(r, (state) => {
    settle(r, p, state, c);
    return state;
  });
  const facts: GateFacts = { pair: `${p.language}->${r.plan.to}`, ms: Date.now() - Date.parse(c.began), cwd: ctx.cwd, portDir: r.port, again: `run ${checkCommand(ctx, r, p)} again` };
  const report = saveReport(ctx, r, p, c.stage, found.gate, facts);
  const now = standings(r, state);
  const free = now.filter((x) => x.standing === "free");
  const opened = free.filter((x) => x.p.uses.includes(p.id)).map((x) => x.p);
  if (good && opened.length > 0) await declareAll(ctx.registry(), r, c.line, true, opened);
  c.line.end();
  const done = now.filter((x) => x.standing === "done").length;
  // Whoever used an earlier version of this package was compared with that one.
  const older = good && old.hash !== undefined && old.hash !== state[p.id]!.hash ? now.filter((x) => x.standing === "done" && x.p.uses.includes(p.id)).map((x) => x.p.id) : [];
  const next = good ? `${p.id} is done, so its writer stops here. Whoever leads the rewrite goes on with ${command(ctx, r.root, done === now.length ? "check --all --approve" : "next")}` : nextRepair(ctx, r, p, found, failing, state[p.id]!, facts);
  const text = good
    ? paragraphs(
        [...passed(p, found, facts), ...c.lacking.line, ...without(ctx, r, c.left, p)],
        [`${done} of ${count(now.length, "package")} done.${opened.length === 0 ? "" : ` ${opened.length === 1 ? "1 package can start" : `${opened.length} packages can start`} now: ${few(opened.map((x) => x.id), 8)}`}`, ...(older.length === 0 ? [] : [`${few(older)} ${older.length === 1 ? "was" : "were"} checked with an earlier version of ${p.id}. Check again: ${checkCommand(ctx, r, { id: older[0]! })}`]), ...(p.usedBy.length === 0 || p.part === "outline" || state[p.id]!.told !== undefined ? [] : [`What the writers of ${few(p.usedBy, 3)} cannot see in its declarations: ${command(ctx, r.root, `note --for ${p.id} "<one sentence>"`)}`])],
        [...(c.originalNote === undefined ? [] : [c.originalNote]), `Next: ${next}`],
      )
    : failure(found, facts, report, next, [...c.lacking.line, ...without(ctx, r, c.left, p), ...sameMistakes(ctx, r, repeated(r, state).filter((m) => m.packages.includes(p.id))), ...(c.originalNote === undefined ? [] : [c.originalNote])]);
  return {
    exitCode: good ? 0 : 1,
    text,
    json: {
      ...gateJson(found.gate, facts, JSON_CALLS), schema: "rewa.rewrite-check/1", package: p.id, status: found.status, decision: good ? "passed" : "failed", tries: state[p.id]!.tries, notChecked: found.unchecked, unwritten: found.unwritten,
      done, total: now.length, free: free.map((x) => x.p.id), ...(older.length === 0 ? {} : { older }), ...(c.lacking.names.length === 0 ? {} : { lacking: c.lacking.names }), next, ...(report === undefined ? {} : { report }),
    },
  };
}

/** Stores what a check found. The result of a check that began later is the newer one and stays. */
export function settle(r: Rewrite, p: PlannedPackage, state: State, c: Pick<Checked, "stage" | "own" | "began" | "found">): void {
  const { found } = c;
  const s = state[p.id]!;
  if (s.checked !== undefined && s.checked > c.began) return;
  const good = found.status !== "differs";
  const failing = found.gate.units.filter((u) => u.verdict !== "parity");
  const kept = good || (found.compiles && s.hash === undefined) ? keepGood(r, p, c.stage.port, c.own) : undefined;
  const mark: Pick<PackageState, "good"> = kept === undefined ? {} : { good: { hash: kept.hash, status: found.status } };
  const { reason, by, since, found: _, ...rest } = s;
  const kinds = [...new Set([...(s.kinds ?? []), ...kindsOf(failing.flatMap((u) => u.examples ?? []))])];
  const now: PackageState = { ...rest, ...(kinds.length === 0 ? {} : { kinds }), at: new Date().toISOString(), checked: c.began, functions: found.gate.units.length, cases: found.gate.units.reduce((n, u) => n + u.cases, 0), differs: failing.map((u) => u.api), unchecked: found.unchecked };
  if (good) state[p.id] = { ...now, status: found.status, tries: 0, ...kept, ...mark };
  else {
    const status = s.status === "blocked" ? "blocked" : "differs";
    state[p.id] = { ...now, status, tries: s.tries + (found.unwritten.length > 0 ? 0 : 1), ...mark, ...(by === undefined ? {} : { by }), ...(since === undefined ? {} : { since }), ...(status === "blocked" ? { reason, found: shortly(found, failing) } : { reason: shortly(found, failing) }) };
  }
}

function without(ctx: CommandContext, r: Rewrite, left: Built["left"], p: PlannedPackage): string[] {
  if (left.size === 0) return [];
  const one = left.size === 1;
  const said = [...left.values()].slice(0, 5).map((l) => `  ${l.replace(/^[^\s:(]+/, (file) => here(ctx, r, posix.join(r.plan.out, file.replaceAll("\\", "/"))))}`.slice(0, 300));
  return [`Built without ${few([...left.keys()])}: ${one ? "it does" : "they do"} not compile now, and ${p.id} does not use ${one ? "it" : "them"}.`, ...said];
}

/** What the last check found, in a few words. */
function shortly(f: Found, failing: readonly GateRow[]): string {
  if (!f.compiles) return "does not build";
  if (f.unwritten.length > 0) return count(f.unwritten.length, "unfinished place");
  return failing.length > 0 ? `${failing.length} of ${count(f.gate.units.length, "function")} ${failing.length === 1 ? "differs" : "differ"}` : (f.gate.reason ?? "cannot be checked").split("\n")[0]!;
}

/** One line per reason for what no call compared; with `most` as Infinity every name is written out. */
export function notCompared(unchecked: readonly Uncalled[], most = 6): string[] {
  return byReason(unchecked).map(([reason, of]) => `${paint("warn", "!")} not compared: ${few(of.map((u) => u.name), most === Infinity ? Infinity : 8)}: ${reason}`);
}

function passed(p: PlannedPackage, f: Found, facts: GateFacts): string[] {
  const { units, notes = [] } = f.gate;
  const took = `${(facts.ms / 1000).toFixed(1)} s`;
  const compiled = p.part === "outline" ? "The packages that write its bodies can start." : f.unchecked.length > 0 ? "Nothing of it was compared:" : "It has no function that REWA calls, so nothing was compared.";
  return [
    units.length > 0
      ? `${paint("good", `✓ ${p.id} passed`)}: ${units.length === 1 ? `${units[0]!.api} matches` : `${units.length} of ${units.length} ${whatTheyAre([p])[1]} match`} the original in ${count(units.reduce((n, u) => n + u.cases, 0), "call")}, ${took}.`
      : `${paint("good", `✓ ${p.id} compiles`)}, ${took}. ${compiled}`,
    ...notCompared(f.unchecked),
    ...notes.slice(0, 5).map((note) => `${paint("warn", "!")} ${note}`),
  ];
}

function failure(f: Found, facts: GateFacts, report: string | undefined, next: string, more: readonly string[]): string {
  const { units } = f.gate;
  const holes = f.unwritten.map((h) => `${fromHere(facts.cwd, join(facts.portDir, h.file))}:${h.line} (${h.marker})`);
  const match = f.compiles && f.gate.reason === undefined && units.every((u) => u.verdict === "parity");
  // The gate has a next step of its own, which does not know how many checks failed before.
  const said = match ? (units.length === 0 ? "" : `${paint("good", "✓")} ${count(units.length, "function matches", "functions match")} already: ${few(units.map((u) => u.api), 12)}`) : gateText(f.gate, facts, paint).split("\nNext: ")[0]!.trimEnd();
  return paragraphs(
    holes.length === 0 ? [] : [`${paint("bad", "✗")} ${count(holes.length, "place is", "places are")} not finished: ${few(holes, 12)}`],
    said === "" ? [] : [said],
    f.compiles ? notCompared(f.unchecked) : [],
    more,
    [`Next: ${next}`, ...(report === undefined || match ? [] : [paint("dim", f.compiles ? `Every differing call: ${report}/report.md` : `All of the output: ${report}/build.txt`)])],
  );
}

/** What the writer does after a failed check. The more of them there were, the bigger the step. */
function nextRepair(ctx: CommandContext, r: Rewrite, p: PlannedPackage, f: Found, failing: readonly GateRow[], s: PackageState, facts: GateFacts): string {
  const where = failing.length > 0 ? few(failing.map((u) => u.api), 4) : "the part with these errors";
  if (f.unwritten.length > 0) return `finish ${f.unwritten.length === 1 ? "it" : "them"}${failing.length > 0 ? `, repair ${where}` : ""}, then ${facts.again}`;
  if (s.tries >= GIVE_UP) return `${count(s.tries, "check")} failed. Block the package and stop, so that others go on: ${command(ctx, r.root, `block ${p.id} --why "<what is in the way>"`)}`;
  if (s.tries >= WRITE_ANEW) return `write ${where} again from the original instead of repairing ${failing.length > 1 ? "them" : "it"}, then ${facts.again}`;
  const install = !f.compiles && r.plan.to === "typescript" && !existsSync(join(r.port, "node_modules")) && existsSync(join(r.port, "package.json")) ? `run \`npm install\` in ${here(ctx, r, r.plan.out)} if it was not run yet, ` : "";
  const absent = failing.find((u) => isAbsent(u) && !isTwice(u));
  const needless = absent === undefined ? "" : `\n  When the new program does not need ${absent.api}: ${command(ctx, r.root, `note --skip ${JSON.stringify(absent.api)} --why "<what does its work>"`)}`;
  return !f.compiles ? `${install}fix these errors in ${here(ctx, r, r.plan.out)}, then ${facts.again}` : `fix ${where}${failing.length > 1 ? " (several may share one cause)" : ""}, then ${facts.again}${needless}`;
}

/** Writes the full result into `checks/<package>/` and gives its path as seen from the current folder. */
function saveReport(ctx: CommandContext, r: Rewrite, p: PlannedPackage, stage: Stage, gate: PackageGateResult, facts: GateFacts): string | undefined {
  // The copy is only ours, so two checks of one package do not write into the same files.
  if (!saveGateResult(gate, { ...facts, cwd: stage.dir }, currentKeyValues())) return undefined;
  const to = join(r.dir, "checks", p.id);
  mkdirSync(to, { recursive: true });
  for (const f of ["report.md", "report.json", "build.txt"]) {
    const from = join(stage.dir, ".rewa", "last", f);
    if (existsSync(from)) replaceFile(join(to, f), readFileSync(from));
    else rmSync(join(to, f), { force: true });
  }
  return fromHere(ctx.cwd, to);
}
