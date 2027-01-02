// `rewrite check --all`: the whole port at once, as it is in its folder now.
// Every function of every package is compared again, then the finished program
// with the checks of `rewa app`, `rewa http` and `rewa web`. The result is
// "passed" only when nothing is left open, and names what nothing compared.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { currentKeyValues } from "../config.js";
import type { GateRow, PackageGateResult } from "../port-project/package-gate.js";
import { redact, redactValue } from "../redact.js";
import { replayApp, withExtraCases } from "../rewa/app/replay.js";
import { checkWeb } from "../rewa/web/check.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import type { ProgressLine } from "../toolkit-cli/gate-progress.js";
import { compilerLines, fromHere } from "../toolkit-cli/gate-summary.js";
import { languageName } from "../toolkit-cli/languages.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { paint } from "../ui.js";
import { type Answer, briefCommand, checkCommand, command, count, few, here, paragraphs } from "./answer.js";
import { type Found, buildStage, callsReached, failedBuild, filesNamed, judge, notCompared, originalChanged, originalNotice, pairOf, readableOutput, settle } from "./check.js";
import { apiNames, compareFunctions, unwritten } from "./compare.js";
import { LIBRARY, type Offer, type Offered, isOpen, libraryOf, offersOf, openShare, share } from "./offers.js";
import { type CheckKind, checkFiles, howToWrite, partChecks } from "./parts.js";
import { type Stage, type Staged, dropEmptyLists, goodFiles, leaveStage, linked, ownership, planned, portFiles, settings, takeStage, writeModuleLists } from "./port.js";
import { type ProgramNotes, aboutApp, aboutHttp } from "./program-notes.js";
import { standings } from "./progress.js";
import { INTERNAL } from "./reach.js";
import { type PlannedPackage, type Rewrite, type State, type Uncalled, changeState, compareOriginal, readKnown, readState, replaceFile, writeJson } from "./state.js";
import { chooseToolchain, plainBuild } from "./targets.js";
import { type Result, readResults, resultKeys, writeResults } from "./unchanged.js";
import { type Declared, declarations, findLater, lackingLine, whatTheyAre } from "./units.js";
import { unusedInPort } from "./unused.js";

/** What every check of a finished program gives back. */
interface ProgramResult {
  decision: "passed" | "failed" | "incomplete";
  reason?: string;
  reportFile?: string;
}
interface Compared {
  name: string;
  status: string;
  differences: readonly { witness: string }[];
}
/** What some of them say about a difference: `app` in its cases, `web` in its flows, `http` once for each cause. */
interface ProgramReport extends ProgramResult {
  build?: { ok: boolean; output: string };
  cases?: readonly Compared[];
  flows?: readonly Compared[];
  differences?: readonly { requests: readonly string[]; part: string; place: string; original: string; port: string }[];
}
type ProgramCheck = (configPath: string, o: { runsDir: string; runId: string; log: (line: string) => void }) => Promise<ProgramReport>;

/** `rewa http check`, connected by the command line. */
export const HTTP_SERVICE = "checkHttp";

/** What only some of the checks can tell besides their result. */
const ABOUT: Readonly<Partial<Record<CheckKind, (result: object) => ProgramNotes>>> = { app: aboutApp, http: aboutHttp };

interface PartResult extends ProgramResult, Partial<ProgramNotes> {
  /** The part of the project, or the file when it belongs to none. */
  name: string;
  kind?: CheckKind;
  file?: string;
  /** Nobody has written the file yet. */
  missing?: true;
  /** One line for each place that differs. */
  differs?: string[];
  /** Its port did not build, so no recorded case or request ran. */
  notBuilt?: true;
}
/** Whether recorded cases or requests ran in both programs. */
const ran = (x: PartResult): boolean => x.decision !== "incomplete" && x.notBuilt !== true;

/** One line for each place where a finished program differs, or what its compiler says. */
function differing(x: ProgramReport): string[] {
  if (x.build?.ok === false) return compilerLines(x.build.output).filter((l) => l !== "").slice(0, 8);
  const first = (c: Compared): string => (c.differences[0]?.witness ?? "differs").replaceAll("(source)", "(original)").replaceAll("(candidate)", "(port)");
  return [
    ...(x.cases ?? []).filter((c) => c.status === "failed").map((c) => `${c.name}: ${first(c)}`),
    ...(x.flows ?? []).filter((c) => c.status === "failed").map(first),
    ...(x.differences ?? []).map((d) => `${d.requests[0] ?? "a request"}: ${[d.part, d.place].filter((w) => w !== "").join(" ")}: original ${d.original}, port ${d.port}`),
  ];
}

export async function checkAll(ctx: CommandContext, r: Rewrite, args: { approve?: boolean; fresh?: boolean }, line: ProgressLine): Promise<Answer> {
  const original = compareOriginal(r);
  if (original.recorded && original.changed.length + original.added.length + original.missing.length > 0) throw new CliStop(3, originalChanged(ctx, r, original));
  const originalNote = originalNotice(original);
  if (args.approve !== true) throw new CliStop(3, `this check runs the original and the port on this computer. Allow it: ${command(ctx, r.root, "check --all --approve")}`);
  const started = Date.now();
  const began = new Date(started).toISOString();
  const registry = ctx.registry();
  const pair = pairOf(registry, r.plan.languages[0]!.id, r.plan.to);
  await chooseToolchain(pair, command(ctx, r.root, "check --all --approve"));
  await changeState(r, () => writeModuleLists(r, new Set()));

  const stage = takeStage(r);
  let state = readState(r);
  let build: string | undefined;
  const unread = new Map<string, string>();
  try {
    line.say("Building the whole port ...");
    const before = state;
    const owner = ownership(r);
    // Only what somebody is writing right now, or gave up, may be broken: it stays out, and is not done.
    const busy = new Set(standings(r, before).filter((x) => x.standing === "working" || x.standing === "blocked").map((x) => x.p));
    const built = await buildStage(r, stage, (left) => wholePort(r, left), (own) => plainBuild(pair, stage.port, own), (f) => ((p) => (p === undefined ? busy.size === 0 : !busy.has(p)))(owner(f)), new Set());
    if (built.result.exitCode === 127 || built.result.exitCode === 124) throw new CliStop(3, built.result.output);
    const inside = [...taken(r, new Set(built.left.keys()))];
    const ownFiles = (p: PlannedPackage): string[] => built.own.filter((f) => owner(f) === p);
    const results = new Map<PlannedPackage, Found>();
    const earlier = readResults(r);
    const kept = new Map<PlannedPackage, Result>();
    // Without a build nothing is compared, and what is known of the unchanged packages still holds.
    let now = earlier;
    if (built.result.exitCode !== 0) {
      build = readableOutput(ctx, r, stage, built.result.output);
      const bad = new Set(filesNamed(r, readableOutput({ ...ctx, cwd: r.port }, r, stage, built.result.output), new Map(built.own.map((f) => [f, f]))).map((f) => owner(f)));
      for (const p of inside) if (bad.has(p)) results.set(p, { status: "differs", gate: failedBuild(build), unchecked: [], unwritten: [], compiles: false });
    } else {
      const keys = await resultKeys(registry, r, stage, inside);
      if (args.fresh !== true) for (const [p, key] of keys) if (earlier[p.id]?.key === key) kept.set(p, earlier[p.id]!);
      const partly = new Set<PlannedPackage>();
      for (const [p, found] of await compareAll(ctx, r, before, stage, inside, ownFiles, unread, line, kept, partly)) results.set(p, found);
      const whole = [...results].filter(([p, found]) => found.status === "passed" && !partly.has(p) && keys.has(p));
      const compared = new Set([...results.keys()].map((p) => p.id));
      now = { ...Object.fromEntries(Object.entries(earlier).filter(([id]) => !compared.has(id))), ...Object.fromEntries(whole.map(([p, found]): [string, Result] => [p.id, kept.get(p) ?? { key: keys.get(p)!, at: began, units: found.gate.units.map(({ api, cases }) => ({ api, cases })), unchecked: found.unchecked }])) };
    }
    state = await changeState(r, (state) => {
      writeResults(r, now);
      for (const [p, found] of results) {
        const { status, reason } = state[p.id]!;
        settle(r, p, state, { stage, own: ownFiles(p), began, found });
        // Whoever blocked it saw something that no comparison shows.
        if (status === "blocked") Object.assign(state[p.id]!, { status, reason });
      }
      // A package that does not compile was not checked on its own: it still is what it was before.
      for (const id of built.left.keys()) if (state[id] !== undefined && state[id]!.status !== "blocked") state[id]!.reason = "does not build";
      return state;
    });
    const left = r.plan.packages.filter((p) => p.part === "code" && !inside.includes(p) && state[p.id]!.status !== "blocked").map((p) => p.id);
    const why = build !== undefined ? "the port does not build" : left.length > 0 ? `${few(left)} ${left.length === 1 ? "is" : "are"} not finished` : undefined;
    const lacking = await lackingLine(ctx, r, r.plan.packages, true);
    const parts = why === undefined ? await checkParts(ctx, r, line) : partChecks(r).map(({ part }): PartResult => ({ name: `${part.name} (${part.kind})`, decision: "incomplete", reason: `not checked, because ${why}` }));
    line.end();
    const unused = build === undefined ? notUsed(r, [...results.values()]) : [];
    return report(ctx, r, { state, results, build, unread, unused, lacking, parts, offered: why === undefined ? offersOf(r) : [], unchanged: [...kept.keys()].map((p) => p.id), ...(originalNote === undefined ? {} : { originalNote }), ms: Date.now() - started });
  } finally {
    leaveStage(stage);
  }
}

/** Functions that match the original and that nothing in the port uses. */
function notUsed(r: Rewrite, results: readonly Found[]): string[] {
  const ends = new Set(r.plan.packages.flatMap((p) => p.files.map((f) => posix.extname(f.to))));
  const texts = (root: string, files: readonly string[]): Map<string, string> => new Map(files.filter((f) => existsSync(join(root, f))).map((f) => [f, readFileSync(join(root, f), "utf8")]));
  // A method is used over its object, and its name says little about that.
  const names = results.flatMap((f) => f.gate.units).filter((u) => u.verdict === "parity").map((u) => u.api.replace(/^.*#/, "")).filter((n) => !n.includes("."));
  return unusedInPort([...new Set(names)], texts(r.port, portFiles(r).filter((f) => ends.has(posix.extname(f)))), texts(r.root, r.plan.packages.flatMap((p) => p.files.map((f) => f.path))));
}

/** The packages that take part with their files in the port: all are there, and what it uses takes part or has an older version. */
function taken(r: Rewrite, without: ReadonlySet<string>): Set<PlannedPackage> {
  const [out, there] = [new Set<PlannedPackage>(), new Set<string>()];
  // The plan has them in the order of work, so what a package uses comes before it.
  for (const p of r.plan.packages) {
    const own = !without.has(p.id) && p.uses.every((u) => there.has(u)) && planned(r, p).every((f) => existsSync(join(r.port, f)));
    if (own || goodFiles(r, p.id).length > 0) there.add(p.id);
    if (own && p.part === "code") out.add(p);
  }
  return out;
}

/** The port as it is, except packages that are not written or do not compile: their last version that compiled takes part. */
function wholePort(r: Rewrite, without: ReadonlySet<string>): Staged {
  const owner = ownership(r);
  const inside = taken(r, without);
  const files = new Map<string, string>();
  const own: string[] = [];
  for (const p of r.plan.packages) if (!inside.has(p)) for (const [f, path] of goodFiles(r, p.id)) files.set(f, path);
  for (const f of portFiles(r)) {
    const of = owner(f);
    if (of === undefined ? without.has(f) : !inside.has(of)) continue;
    files.set(f, join(r.port, f));
    if (of !== undefined) own.push(f);
  }
  for (const f of settings(r)) files.set(f, join(r.port, f));
  dropEmptyLists(files, owner);
  return { files, own };
}

/**
 * Compares the functions of these packages, one run for each language of the original. `kept`: the ones whose earlier
 * result still holds. `partly` gets those with a function that could not be compared this time.
 */
async function compareAll(ctx: CommandContext, r: Rewrite, state: State, stage: Stage, packages: readonly PlannedPackage[], ownFiles: (p: PlannedPackage) => string[], unread: Map<string, string>, line: ProgressLine, kept: ReadonlyMap<PlannedPackage, Result>, partly: Set<PlannedPackage>): Promise<Map<PlannedPackage, Found>> {
  const registry = ctx.registry();
  const out = new Map<PlannedPackage, Found>();
  const left = packages.filter((p) => !kept.has(p));
  for (const [p, { units, unchecked }] of kept) out.set(p, { status: "passed", gate: { decision: "passed", exitCode: 0, units: units.map((u) => ({ ...u, verdict: "parity" })), notChecked: [] }, unchecked, unwritten: [], compiles: true });
  if (left.length > 0) line.say(`Reading the declarations of ${count(left.length, "package")} ...`);
  for (const language of new Set(left.map((p) => p.language))) {
    const of = left.filter((p) => p.language === language);
    const pair = pairOf(registry, language, r.plan.to);
    const declared = new Map<PlannedPackage, Declared[]>();
    for (const p of of) {
      if (!unread.has(language)) {
        const why = await findLater(registry, r, p, true);
        if (why !== undefined) unread.set(language, why);
      }
      declared.set(p, p.units === undefined || p.units.length === 0 ? [] : await declarations(pair, r, p, true));
    }
    const call = [...declared.values()].flat().filter((d) => d.error === undefined);
    const own = of.flatMap(ownFiles);
    const gate: PackageGateResult = call.length === 0 ? { decision: "passed", exitCode: 0, units: [], notChecked: [] } : await compareFunctions(ctx, r, pair, stage.port, own, call, line);
    const names = apiNames(call);
    for (const p of of) {
      const mine = new Set(declared.get(p)!.filter((d) => d.error === undefined).map((d) => names.get(d)!));
      const part: PackageGateResult = { ...gate, units: gate.units.filter((u) => mine.has(u.api)), notChecked: gate.notChecked.filter((n) => mine.has(n.api)), ...(gate.build === undefined ? {} : { build: gate.build }) };
      out.set(p, judge(r, p, state, part, declared.get(p)!, unwritten(r, p, stage.port, ownFiles(p)), p.units === undefined ? unread.get(language) : undefined, gate.build === undefined || mine.size === 0));
      // A function that gave no answer this time may give one the next time.
      if (out.get(p)!.unchecked.filter(isGap).length > (p.uncalled?.length ?? 0) + declared.get(p)!.filter((d) => d.error !== undefined).length) partly.add(p);
    }
  }
  return out;
}

/** Runs every check of the finished program that has a file, and names the parts that have none. */
async function checkParts(ctx: CommandContext, r: Rewrite, line: ProgressLine): Promise<PartResult[]> {
  const parts = partChecks(r);
  const files = checkFiles(r);
  const runsDir = join(r.dir, "runs");
  mkdirSync(runsDir, { recursive: true });
  const checks: Record<CheckKind, ProgramCheck | undefined> = {
    app: async (configPath, o) => withExtraCases(await replayApp({ configPath, ...o })),
    web: (configPath, o) => checkWeb({ configPath, ...o }),
    http: ctx.services[HTTP_SERVICE] as ProgramCheck | undefined,
  };
  const out: PartResult[] = parts.filter((c) => !c.exists).map(({ part, kind, file }) =>
    kind === undefined ? { name: `${part.name} (${part.kind})`, decision: "incomplete", reason: "REWA has no check for it, so try it by hand" } : { name: `${part.name} (${part.kind})`, kind, file: file!, missing: true, decision: "incomplete", reason: `not checked yet: ${file} is missing` },
  );
  for (const { kind, file } of files) {
    const part = parts.find((c) => c.file === file && c.exists)?.part;
    const base = { name: part === undefined ? file : `${part.name} (${part.kind})`, kind, file };
    line.say(`Comparing the finished program: ${file} ...`);
    const run = checks[kind];
    if (run === undefined) {
      out.push({ ...base, decision: "incomplete", reason: `not checked: run "${ctx.product.cliName} ${kind} check --config ${file}"` });
      continue;
    }
    try {
      const said: string[] = [];
      const result = await run(join(r.root, file), { runsDir, runId: ctx.newRunId().replace(/^cli-/, `${kind}-`), log: (l) => { if (/recording what is new|unstable|refused|changed/i.test(l)) said.push(l); } });
      const { decision, reason, reportFile } = result;
      const differs = differing(result);
      const { extra, notes = [] } = ABOUT[kind]?.(result) ?? {};
      const allNotes = [...new Set([...notes, ...said])];
      out.push({ ...base, decision, ...(reason === undefined ? {} : { reason }), ...(reportFile === undefined ? {} : { reportFile }), ...(differs.length === 0 ? {} : { differs }), ...(result.build?.ok === false ? { notBuilt: true as const } : {}), ...(extra === undefined ? {} : { extra }), ...(allNotes.length === 0 ? {} : { notes: allNotes }) });
    } catch (error) {
      // A wrong file, or a program that does not start: the functions are compared nevertheless.
      out.push({ ...base, decision: "incomplete", reason: (error as Error).message.split("\n")[0]! });
    }
  }
  return out;
}

interface Whole {
  state: State;
  results: ReadonlyMap<PlannedPackage, Found>;
  build: string | undefined;
  unread: ReadonlyMap<string, string>;
  /** Compared functions that nothing in the port uses, although other code of the original calls them. */
  unused: readonly string[];
  /** Functions that this version of REWA finds and the plan of an older one lacks. */
  lacking: { names: readonly string[]; line: readonly string[] };
  parts: readonly PartResult[];
  /** What the original offers from outside, with what the recorded requests and cases reach. */
  offered: readonly Offered[];
  /** Packages whose result comes from an earlier check. */
  unchanged: readonly string[];
  /** Said when the original has no digest or its digest is capped. */
  originalNote?: string;
  ms: number;
}

/** Everything a check of the whole port found, in groups. */
interface Sum {
  decision: "passed" | "failed" | "incomplete";
  packages: number;
  done: PlannedPackage[];
  differ: PlannedPackage[];
  blocked: PlannedPackage[];
  open: PlannedPackage[];
  onlyBuilt: PlannedPackage[];
  /** Packages without a compared function whose routes, commands or options the finished program used. */
  byProgram: PlannedPackage[];
  functions: GateRow[];
  calls: number;
  unchecked: Uncalled[];
  /** Routes, commands and options that nothing recorded reaches. */
  missing: Offer[];
  /** Why the original is also a library, when none of its functions was compared and nobody took it out. */
  library?: string;
}

/** A program that somebody wrote for the comparison calls the library: its configuration belongs to no part of the project. */
const triedBy = (w: Whole): boolean => w.parts.some((x) => x.kind === "app" && x.name === x.file && x.decision === "passed");

function sumUp(r: Rewrite, w: Whole): Sum {
  const code = r.plan.packages.filter((p) => p.part === "code");
  const status = (p: PlannedPackage): string => w.state[p.id]!.status;
  const blocked = code.filter((p) => status(p) === "blocked");
  const differ = code.filter((p) => w.results.get(p)?.status === "differs" && !blocked.includes(p));
  const rest = code.filter((p) => !differ.includes(p) && !blocked.includes(p));
  const done = rest.filter((p) => /^(?:passed|built)$/.test(status(p)));
  const open = rest.filter((p) => !done.includes(p));
  const found = [...w.results.values()];
  const functions = found.flatMap((f) => f.gate.units).filter((u) => callsReached(u) > 0);
  const unchecked = found.flatMap((f) => f.unchecked);
  const failed = w.build !== undefined || differ.length > 0 || blocked.some((p) => w.state[p.id]!.differs.length > 0) || w.parts.some((x) => x.decision === "failed");
  // The port builds, but not together with the calls that compare its functions: nothing was compared, so it is not a failure.
  const uncallable = w.build === undefined && functions.length === 0 && differ.length > 0 && differ.every((p) => !w.results.get(p)!.compiles) && !w.parts.some((x) => x.decision === "failed");
  const missing = w.offered.flatMap((o) => o.offers).filter(isOpen);
  const own = libraryOf(r);
  const library = own === undefined || own.skipped !== undefined || functions.length > 0 || w.parts.length === 0 || triedBy(w) ? undefined : own.why;
  // Only a check of the finished program covers what no call compared, and only what somebody recorded for it.
  const covered = missing.length > 0 || library !== undefined ? false : w.parts.length > 0 ? w.parts.every((x) => x.decision === "passed") : functions.length > 0 && !unchecked.some(isGap) && w.unread.size === 0;
  const [run, built] = [usedByProgram(r, w), done.filter((p) => status(p) === "built")];
  return {
    decision: uncallable ? "incomplete" : failed ? "failed" : covered && blocked.length === 0 && open.length === 0 ? "passed" : "incomplete",
    packages: code.length, done, differ, blocked, open, onlyBuilt: built.filter((p) => !run(p)), byProgram: built.filter(run), functions, calls: functions.reduce((n, u) => n + callsReached(u), 0), unchecked, missing,
    ...(library === undefined ? {} : { library }),
  };
}

/** Tells the packages that a compared program used for sure: it begins in them, or a recorded request or case reaches what they offer. */
function usedByProgram(r: Rewrite, w: Whole): (p: PlannedPackage) => boolean {
  const compared = new Set(w.parts.filter(ran).map((x) => x.name));
  const parts = r.plan.parts.filter((p) => compared.has(`${p.name} (${p.kind})`));
  const reached = new Set(w.offered.filter((o) => o.parts.some((n) => compared.has(n))).flatMap((o) => o.offers.filter((x) => x.reached).map((x) => x.at.replace(/:\d+$/, ""))));
  const begins = (f: PlannedPackage["files"][number]): boolean => parts.some((p) => (p.file !== undefined ? p.file === f.path : r.plan.programs.includes(posix.relative(r.plan.out, f.to)) && (p.dir === "" || f.path.startsWith(`${p.dir}/`))));
  return (p) => p.files.some((f) => reached.has(f.path) || begins(f));
}

/** Whether a function that no call compared leaves something open. One that only the original itself calls does not. */
const isGap = (u: Uncalled): boolean => !u.reason.startsWith(INTERNAL);

const failing = (f: Found): GateRow[] => f.gate.units.filter((u) => u.verdict !== "parity");

/** What is wrong with a package, in a few words. */
function wrong(f: Found): string {
  if (!f.compiles) return "does not build";
  const bad = failing(f);
  const said = [...(bad.length === 0 ? [] : [`${few(bad.map((u) => u.api), 6)} ${bad.length === 1 ? "differs" : "differ"}`]), ...(f.unwritten.length === 0 ? [] : [count(f.unwritten.length, "unfinished place")])];
  return said.length > 0 ? said.join(", ") : (f.gate.reason ?? "cannot be checked").split("\n")[0]!;
}

/** One differing call for each of the first functions that differ. */
const examples = (f: Found): string[] =>
  failing(f).slice(0, 3).map((u) => {
    const [e] = u.examples ?? [];
    return e === undefined ? `    ${u.api}: ${(u.build ?? u.reason ?? "fails").split("\n")[0]}` : `    ${e.call}   original ${e.original}, port ${e.port}`;
  });

/** What is wrong with a package in detail. Packages that fail in one build have the same lines of the compiler: `shown` has the ones that are printed already. */
function details(f: Found, shown: Set<string>): string[] {
  const { build } = f.gate;
  if (f.compiles || build === undefined) return examples(f);
  if (shown.has(build)) return [];
  shown.add(build);
  return compilerLines(build).filter((l) => l.trim() !== "").slice(0, 8).map((l) => `    ${l}`);
}

/** A blocked package with what this check found in it, or else the last one of its own. */
function blockedLines(p: PlannedPackage, w: Whole): string[] {
  const { reason = "no reason given", found, functions } = w.state[p.id]!;
  const now = w.results.get(p);
  return [
    `Blocked: ${p.id}: ${reason}`,
    ...(found !== undefined ? [`  Its last check: ${found}`] : now !== undefined && functions > 0 ? [`  Its ${count(functions, "function matches", "functions match")} the original.`] : []),
    ...(now === undefined ? [] : examples(now)),
  ];
}

const TITLES = {
  passed: { style: "good", sign: "✓", text: (name: string, known: number) => `PASSED${known === 0 ? "" : `, ${count(known, "known difference")}`}   ${name} does what the original does in every compared case` },
  failed: { style: "bad", sign: "✗", text: (name: string) => `FAILED   ${name} does not do what the original does yet` },
  incomplete: { style: "warn", sign: "!", text: () => "INCOMPLETE   nothing differs, but not everything was compared" },
} as const;

/** The port compiles, and that is all: no function was called and no program was compared. */
const nothingCompared = (w: Whole, s: Sum): boolean => s.decision === "incomplete" && s.done.length === s.packages && s.functions.length === 0 && w.parts.every((x) => x.decision === "incomplete" && x.reportFile === undefined);
/** The port builds, but not together with the calls that REWA adds to compare its functions. */
const noneCallable = (w: Whole, s: Sum): boolean => w.build === undefined && s.functions.length === 0 && s.differ.length > 0 && s.differ.every((p) => !w.results.get(p)!.compiles) && !w.parts.some((x) => x.decision === "failed");
/** Every check passed, and only what nobody recorded keeps the port from being ready. */
const onlyUnrecorded = (w: Whole, s: Sum): boolean => s.decision === "incomplete" && s.missing.length > 0 && s.open.length + s.blocked.length === 0 && w.parts.every((x) => x.decision === "passed");

function whatNext(ctx: CommandContext, r: Rewrite, w: Whole, s: Sum): string {
  const again = `run ${command(ctx, r.root, "check --all --approve")} again`;
  const ids = (list: readonly PlannedPackage[]): string => few(list.map((p) => p.id));
  if (s.differ.length > 0) {
    // What a wrong package gives to the ones that use it is wrong there too.
    const lowest = s.differ.filter((p) => ![...linked(r, p.id, "uses")].some((u) => s.differ.some((q) => q.id === u)));
    const first = lowest.length > 0 ? lowest : s.differ;
    const above = s.differ.filter((p) => !first.includes(p));
    return `repair ${ids(first)}${above.length === 0 ? "" : ` (${ids(above)} ${above.length === 1 ? "uses it and may be right" : "use it and may be right"})`}, run ${checkCommand(ctx, r, first[0]!)}, then ${again}`;
  }
  if (w.build !== undefined) return `repair these errors, then ${again}`;
  if (s.open.length > 0) {
    const written = s.open.find((p) => planned(r, p).every((f) => existsSync(join(r.port, f))));
    return written === undefined ? `${command(ctx, r.root, "next")}. When all packages are done, ${again}` : `finish ${ids(s.open)}. ${checkCommand(ctx, r, written)} shows what is wrong. Then ${again}`;
  }
  if (s.blocked.length > 0) return `take the blocked ${s.blocked.length === 1 ? "package" : "packages"} up again: ${briefCommand(ctx, r, s.blocked[0]!)}. Then ${again}`;
  const failed = w.parts.find((x) => x.decision === "failed");
  if (failed !== undefined) return `repair what ${failed.name} shows${failed.reportFile === undefined ? "" : ` (${fromHere(ctx.cwd, failed.reportFile)})`}, then ${again}`;
  const missing = w.parts.find((x) => x.missing === true);
  if (missing !== undefined) return `write ${howToWrite(ctx, r, missing.kind!, missing.file!).join("\n  ")}\n  Then ${again}`;
  const open = w.parts.find((x) => x.decision === "incomplete" && x.kind !== undefined);
  if (open !== undefined) return `solve what ${open.name} says, then ${again}`;
  const gap = w.offered.find((o) => o.offers.some(isOpen));
  if (gap !== undefined) return `add ${gap.check === "http" ? "a request" : "a case"} for each to ${gap.inputs.length === 0 ? "the file with them" : few(gap.inputs)}, then ${again}\n  One that nobody needs: ${command(ctx, r.root, `note --skip ${JSON.stringify(gap.offers.find(isOpen)!.name)} --why "<reason>"`)}`;
  if (s.decision === "passed") return "the port is ready. Tell the user what was compared, and what was not";
  if (s.library !== undefined) return `write a small program that calls the library and prints what it gets, once in each language. Compare both with a file of its own, such as rewa.app.library.json, then ${again}\n  When no other program calls the library: ${command(ctx, r.root, `note --skip ${JSON.stringify(LIBRARY)} --why "<reason>"`)}`;
  if (w.unread.size > 0) return `solve why REWA cannot read the functions of the original, then ${again}`;
  // What REWA cannot call itself, a program can: its output is compared.
  if (w.parts.length === 0) return `write a small program that calls ${s.functions.length === 0 ? "the library" : "what REWA cannot call"} and prints what it gets, once in ${languageName(r.plan.languages[0]!.id)} and once in ${languageName(r.plan.to)}. REWA compares both programs.\n  Write ${howToWrite(ctx, r, "app", "rewa.app.json").join("\n  ")}\n  Then ${again}`;
  return "nothing is left to repair. Tell the user what was not compared, and try that by hand";
}

/** What the requests or cases of a part reach of everything the original has there. `compared`: they ran in this check. */
function reach(o: Offered, most: number, compared: boolean): string[] {
  const open = o.offers.filter(isOpen);
  const [by, never] = o.check === "http" ? ["requests", "asked"] : ["cases", "used"];
  const wide = Math.max(0, ...open.slice(0, most).map((x) => x.name.length));
  if (o.offers.length === 0) return o.check === "http" ? ["    REWA found no route in its source. Compare your requests with its documentation."] : [];
  return [
    ...(open.length === 0 ? [`    ${compared ? `Compared by the ${by}` : `Recorded in the ${by}, and not compared now`}: ${share(o.offers, (x) => x.reached).join(", ")}`] : [`    ${openShare(o.offers)} were never ${never}:`, ...open.slice(0, most).map((x) => `      ${x.name.padEnd(wide)}   ${x.at}`), ...(open.length > most ? [`      and ${count(open.length - most, "more", "more")}, all in the full report`] : [])]),
    ...o.offers.filter((x) => x.skipped !== undefined).map((x) => `    Taken out: ${x.name}: ${x.skipped}`),
  ];
}

/** The findings in paragraphs; `full` for the report, which has all of them. */
function findings(ctx: CommandContext, r: Rewrite, w: Whole, s: Sum, full: boolean): string[][] {
  const most = full ? Infinity : 8;
  const ids = (list: readonly PlannedPackage[]): string => few(list.map((p) => p.id), most);
  const shown = new Set<string>();
  const ranWith = [...new Set([...w.results.values()].map((f) => f.gate.ranWith).filter((x): x is string => x !== undefined))];
  return [
    [
      `${s.done.length} of ${count(s.packages, "package")} done, ${count(s.functions.length, ...whatTheyAre(r.plan.packages))} compared in ${count(s.calls, "call")}, ${(w.ms / 1000).toFixed(1)} s.`,
      ...(w.originalNote === undefined ? [] : [w.originalNote]),
      ...(w.unchanged.length === 0 ? [] : [`Taken over from an earlier check, because nothing they depend on has changed: ${few(w.unchanged, most)}. Compare them again: ${command(ctx, r.root, "check --all --fresh --approve")}`]),
      ...(s.byProgram.length === 0 ? [] : [`Compared as part of the finished program, not function by function: ${ids(s.byProgram)}`]),
      ...(s.onlyBuilt.length === 0 ? [] : [`Only compiled, nothing in them was called: ${ids(s.onlyBuilt)}`]),
      ...(w.unused.length === 0 ? [] : [`Compared, but nothing in the port uses ${w.unused.length === 1 ? "it" : "them"}: ${few(w.unused, most)}. When the program does this work in another place, no call compared that code.`]),
      ...w.lacking.line,
    ],
    ...(ranWith.length === 0 ? [] : [ranWith.map((x) => `The original ran with ${x}.`)]),
    w.build === undefined ? [] : compilerLines(w.build).map((l) => (l === "" ? "" : `    ${l}`)),
    s.differ.length === 0 ? [] : [
      "Differs:",
      ...s.differ.slice(0, most).flatMap((p) => [`  ${p.id}: ${wrong(w.results.get(p)!)}`, ...(w.build === undefined ? details(w.results.get(p)!, shown) : [])]),
      ...(s.differ.length > most ? [`  and ${count(s.differ.length - most, "more package")}`] : []),
    ],
    [
      ...s.blocked.slice(0, most).flatMap((p) => blockedLines(p, w)),
      ...(s.blocked.length > most ? [`Blocked: ${s.blocked.length - most} more`] : []),
      ...(s.open.length === 0 ? [] : [`Not done: ${ids(s.open)}`]),
    ],
    w.parts.length === 0 ? [] : ["The finished program:", ...w.parts.flatMap((x) => [
      `  ${x.name}: ${x.decision === "incomplete" ? x.reason : `${x.decision}${x.reason === undefined ? "" : `, ${x.reason}`}`}${x.reportFile === undefined ? "" : ` (${fromHere(ctx.cwd, x.reportFile)})`}`,
      ...[x.differs ?? [], x.notes ?? []].flatMap((all) => [...all.slice(0, most).map((l) => `    ${l}`), ...(all.length > most ? [`    and ${count(all.length - most, "more", "more")}`] : [])]),
      // Programs of one folder share what is read from its source.
      ...w.offered.filter((o) => o.parts[0] === x.name).flatMap((o) => reach(o, full ? Infinity : 12, ran(x))),
    ])],
    s.library === undefined ? [] : [`Other programs can call this project as a library (${s.library}), and none of its functions was compared.`],
    ((taken) => (taken === undefined || s.functions.length > 0 ? [] : [`Taken out: ${LIBRARY}: ${taken}`]))(libraryOf(r)?.skipped),
    ((known) => (known.length === 0 ? [] : ["Known differences, kept on purpose:", ...known.map((k) => `  ${k.what}: ${k.why}`)]))(readKnown(r)),
    [...[...w.unread].map(([language, why]) => `REWA cannot read the ${languageName(language)} functions: ${why}`), ...notCompared(s.unchecked, full ? Infinity : 6)],
  ];
}

function report(ctx: CommandContext, r: Rewrite, w: Whole): Answer {
  const { plan } = r;
  const s = sumUp(r, w);
  const next = whatNext(ctx, r, w, s);
  const said = TITLES[s.decision];
  const known = readKnown(r);
  const title = noneCallable(w, s) ? `INCOMPLETE   ${plan.name} in ${languageName(plan.to)} builds, but not together with the calls that compare its functions` : nothingCompared(w, s) ? `INCOMPLETE   ${plan.name} in ${languageName(plan.to)} compiles, but nothing of it was compared` : onlyUnrecorded(w, s) ? `INCOMPLETE   nothing differs, but ${openShare(w.offered.flatMap((o) => o.offers))} were never compared` : s.library !== undefined && s.decision === "incomplete" && s.open.length + s.blocked.length === 0 && w.parts.every((x) => x.decision === "passed") ? "INCOMPLETE   nothing differs, but no function of the library was compared" : w.build === undefined ? said.text(`${plan.name} in ${languageName(plan.to)}`, known.length) : "The whole port does not build, so nothing was compared";
  const keys = currentKeyValues();
  const json = {
    schema: "rewa.rewrite-report/1", name: plan.name, to: plan.to, decision: s.decision, ms: w.ms, functions: s.functions.length, calls: s.calls,
    packages: plan.packages.map((p) => {
      const { status, functions, cases, differs, unchecked, reason } = w.state[p.id]!;
      return { package: p.id, status, files: p.files.map((f) => f.to), functions, cases, differs, unchecked, ...(reason === undefined ? {} : { reason }) };
    }),
    blocked: s.blocked.map((p) => p.id), open: s.open.map((p) => p.id), onlyCompiled: s.onlyBuilt.map((p) => p.id), byProgram: s.byProgram.map((p) => p.id), unchanged: w.unchanged, unused: w.unused, ...(w.lacking.names.length === 0 ? {} : { lacking: w.lacking.names }), unread: [...w.unread].map(([language, why]) => ({ language, why })), parts: w.parts, offers: w.offered.flatMap((o) => o.offers.map((x) => ({ ...x, part: o.parts[0] }))), ...(s.library === undefined ? {} : { library: s.library }), ...(known.length === 0 ? {} : { knownDifferences: known }), next,
  };
  replaceFile(join(r.dir, "report.md"), redact(markdown(title, findings(ctx, r, w, s, true), s, w), keys));
  writeJson(join(r.dir, "report.json"), redactValue(json, keys));
  const text = paragraphs([paint(said.style, `${said.sign} ${title}`)], ...findings(ctx, r, w, s, false), [`Next: ${next}`, paint("dim", `Full report: ${here(ctx, r, ".rewa/rewrite/report.md")}   Data: ${here(ctx, r, ".rewa/rewrite/report.json")}`)]);
  return { exitCode: s.decision === "passed" ? 0 : s.decision === "failed" ? 1 : 3, text, json };
}

/** The report for people: the findings, then every function and every differing call. */
function markdown(title: string, all: readonly string[][], s: Sum, w: Whole): string {
  // Two spaces keep a line of its own in Markdown.
  const text = paragraphs(...all).replace(/\u001b\[[\d;]*m/g, "").replace(/([^\n])\n(?=[^\n])/g, "$1  \n");
  const functions = s.functions.map((u) => `- ${u.api}: ${u.verdict === "parity" ? "matches" : "differs"} in ${count(callsReached(u), "call")}`);
  const calls = s.differ.flatMap((p) => failing(w.results.get(p)!)).flatMap((u) => u.examples ?? []).map((e) => `- \`${e.call.replaceAll("`", "'")}\`: original ${e.original}, port ${e.port}`);
  const list = (name: string, rows: readonly string[]): string => (rows.length === 0 ? "" : `\n## ${name}\n\n${rows.join("\n")}\n`);
  return `# ${title.replace(/ {2,}/, ": ")}\n\n${text}${list("Functions", functions)}${list("Calls that differ", calls)}`;
}
