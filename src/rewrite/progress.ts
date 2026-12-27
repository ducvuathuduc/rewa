// How far a rewrite is: what is done, who works on what since when, and what can
// start now. `next` and `status` read it, `note` and `block` add to it. All of
// it is on disk, so a new session of an agent goes on where the last one ended.

import { statSync } from "node:fs";
import { join } from "node:path";
import type { CommandContext } from "../toolkit-cli/command.js";
import { languageName } from "../toolkit-cli/languages.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { type Answer, briefCommand, checkCommand, command, count, few, here, paragraphs } from "./answer.js";
import { type Offer, isOpen, offersOf, share, skipOffer } from "./offers.js";
import { partChecks } from "./parts.js";
import { type Repeated, repeated, saysKind } from "./patterns.js";
import { changed, usable } from "./port.js";
import { HOME, KNOWN, type PackageState, type PlannedPackage, type Rewrite, type State, addNote, changeState, locked, packageOf, readJson, readKnown, readNotes, readState, writeJson } from "./state.js";
import { howMany, whatTheyAre } from "./units.js";

/** `status` answers at once: in a larger project only the check of the whole port reads what the original offers. */
const MOST_FILES = 3_000;
/** Whoever took a package and did nothing with it for this long is gone. */
const GONE_MS = 2 * 60 * 60_000;

/** "changed": done, but its files are other ones now. "waiting": a package it uses has no version to build with. */
export type Standing = "done" | "changed" | "working" | "free" | "waiting" | "blocked";

export interface Row {
  p: PlannedPackage;
  s: PackageState;
  standing: Standing;
  /** Packages it uses that have no version yet. */
  waits: string[];
}

export function standingOf(r: Rewrite, state: State, p: PlannedPackage, ready: ReadonlySet<string>): Row {
  const s = state[p.id]!;
  const waits = p.uses.filter((u) => !ready.has(u));
  const row = (standing: Standing): Row => ({ p, s, standing, waits });
  if (s.status === "passed" || s.status === "built") return row(changed(r, p, s) ? "changed" : "done");
  if (s.status === "blocked") return row("blocked");
  // A package that the check of the whole port found wrong is in nobody's hands.
  if (s.status !== "open" && s.since !== undefined && Date.now() - Date.parse(s.at) < GONE_MS) return row("working");
  return row(waits.length > 0 ? "waiting" : "free");
}

export function standings(r: Rewrite, state: State): Row[] {
  const ready = usable(r, state);
  return r.plan.packages.map((p) => standingOf(r, state, p, ready));
}

/** "12 minutes", "3 hours", "2 days". */
export function since(iso: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 120) return count(minutes, "minute");
  return minutes < 48 * 60 ? count(Math.floor(minutes / 60), "hour") : count(Math.floor(minutes / 1440), "day");
}

/** What is said about a package that somebody works on: `cart: taken 12 minutes ago by agent-3, 2 failed checks (total), last one 3 minutes ago`. */
export function worked({ p, s }: Pick<Row, "p" | "s">): string {
  const found = s.differs.length > 0 ? few(s.differs, 4) : s.reason;
  return `${p.id}: taken ${since(s.since ?? s.at)} ago${s.by === undefined ? "" : ` by ${s.by}`}${s.tries === 0 ? "" : `, ${count(s.tries, "failed check")}${found === undefined ? "" : ` (${found})`}, last one ${since(s.at)} ago`}`;
}

const of = (rows: readonly Row[], ...standing: Standing[]): Row[] => rows.filter((r) => standing.includes(r.standing));
const ids = (rows: readonly Row[], most = 8): string => few(rows.map((r) => r.p.id), most);
const functions = (p: PlannedPackage): string => (p.part === "outline" ? "only declarations" : p.units === undefined ? "functions not known yet" : p.units.length === 0 ? "no function to call" : howMany([p]));

/** Text in columns, two spaces apart. */
export function columns(rows: readonly (readonly string[])[]): string[] {
  const wide = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  return rows.map((r) => `  ${r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(wide[i]!))).join("  ")}`);
}

/** The routes, commands and options of a program that somebody recorded, and the first ones that nobody did. */
function recorded(offers: readonly Offer[]): string[] {
  const [open, out] = [offers.filter(isOpen), offers.filter((o) => o.skipped !== undefined).length];
  return [`  ${share(offers, (o) => o.reached).join(", ")} recorded${out === 0 ? "" : `, ${out} taken out`}`, ...(open.length === 0 ? [] : [`  Not recorded: ${few(open.map((o) => (o.kind === "route" ? o.name : o.name.split(", ")[0]!)), 12)}`])];
}

/** What the last check of the whole port found, as long as nothing has changed since. */
function lastReport(r: Rewrite, rows: readonly Row[]): { decision: string; next: string; at: string } | undefined {
  const [report, state] = ["report.json", "state.json"].map((f) => statSync(join(r.dir, f), { throwIfNoEntry: false })?.mtime);
  if (report === undefined || report < state! || of(rows, "changed").length > 0) return undefined;
  return { ...readJson<{ decision: string; next: string }>(join(r.dir, "report.json")), at: report.toISOString() };
}

/** What comes next when no package can be started. */
function afterwards(ctx: CommandContext, r: Rewrite, rows: readonly Row[]): string {
  const [first] = of(rows, "changed");
  const [given] = of(rows, "blocked");
  if (first !== undefined) return checkCommand(ctx, r, first.p);
  if (of(rows, "working").length > 0) return `wait until one of them is done, then ${command(ctx, r.root, "next")}. When nobody works on one any more, take it over: ${command(ctx, r.root, "brief <package> --again")}`;
  const last = lastReport(r, rows);
  if (last !== undefined) return last.next;
  const whole = command(ctx, r.root, "check --all --approve");
  return given === undefined ? whole : `take a blocked package up again with ${briefCommand(ctx, r, given.p)}, or see where the whole port stands with ${whole}`;
}

const standsNow = (rows: readonly Row[]): string => `${of(rows, "done").length} of ${count(rows.length, "package")} done`;

/** The lines about everything that is neither done nor free. */
function others(ctx: CommandContext, r: Rewrite, rows: readonly Row[], most: number): string[] {
  const list = (standing: Standing, name: string, text: (row: Row) => string): string[] => {
    const all = of(rows, standing);
    return [...all.slice(0, most).map((x) => `${name}: ${text(x)}`), ...(all.length > most ? [`${name}: ${count(all.length - most, "more", "more")}`] : [])];
  };
  return [
    ...list("working", "In work", worked),
    ...list("changed", "Changed since its check", ({ p }) => `${p.id}. Check it again: ${checkCommand(ctx, r, p)}`),
    ...list("blocked", "Blocked", ({ p, s }) => `${p.id}: ${s.reason ?? "no reason given"}${s.found === undefined ? "" : `. Its last check: ${s.found}`}`),
  ];
}

/** What several packages got wrong in the same way, with the rule that spares the next ones. */
export function sameMistakes(ctx: CommandContext, r: Rewrite, found: readonly Repeated[]): string[] {
  return found.flatMap((m) => [
    `The same mistake in ${m.packages.length} packages (${few(m.packages, 6)}): ${saysKind(m.kind)}.`,
    ...(m.trap === undefined ? [] : [`  ${m.trap}`]),
    `  Write one rule, and every brief shows it: ${command(ctx, r.root, `note "${m.rule}"`)}`,
    ...(m.finished.length === 0 ? [] : [`  ${few(m.finished, 8)} ${m.finished.length === 1 ? "is done and has the same call. Look at it" : "are done and have the same call. Look at them"} again.${m.cut === true ? " There may be more." : ""}`]),
  ]);
}

export function next(ctx: CommandContext, r: Rewrite, args: { count?: number }): Answer {
  const state = readState(r);
  const rows = standings(r, state);
  const mistakes = repeated(r, state);
  const free = of(rows, "free");
  const most = args.count ?? 5;
  if (most < 1) throw new CliStop(2, "--count has to be 1 or more");
  const shown = free.slice(0, most);
  const waiting = of(rows, "waiting");
  const then = shown.length > 0 ? `give each line to one sub-agent, or do the first one yourself. When one of them is done: ${command(ctx, r.root, "next")}` : afterwards(ctx, r, rows);
  const can = shown.length === 0 ? (of(rows, "done").length === rows.length ? "" : " None can be started now.") : ` ${free.length} can be written now${free.length > shown.length ? `, ${shown.length === 1 ? "this is the first" : `these are the first ${shown.length}`}` : ""}:`;
  const text = paragraphs(
    sameMistakes(ctx, r, mistakes),
    [`${standsNow(rows)}.${can}`, ...columns(shown.map(({ p, s }) => [briefCommand(ctx, r, p), `# ${count(p.files.length, "file")}, ${count(p.lines, "line")}, ${functions(p)}${s.status === "open" ? "" : s.since === undefined ? `, to repair: ${s.reason ?? "unknown reason"}` : `, begun ${since(s.since)} ago and left`}`]))],
    shown.length === 0 ? [] : ["A sub-agent gets its line and nothing else: it runs the command, does what it prints and stops when its check passes. Never give a line to two of them."],
    [...others(ctx, r, rows, 10), ...(waiting.length === 0 ? [] : [`Waiting for others: ${ids(waiting)}`])],
    [`Next: ${then}`],
  );
  return {
    exitCode: 0,
    text,
    json: {
      schema: "rewa.rewrite-next/1", done: of(rows, "done").length, total: rows.length,
      packages: shown.map(({ p }) => ({ package: p.id, files: p.files.map((f) => f.path), lines: p.lines, functions: p.units?.length ?? null, command: briefCommand(ctx, r, p) })),
      free: free.length, working: of(rows, "working").map(row), changed: of(rows, "changed").map((x) => x.p.id), blocked: of(rows, "blocked").map((x) => ({ package: x.p.id, why: x.s.reason })), waiting: waiting.map((x) => x.p.id), sameMistakes: mistakes, next: then,
    },
  };
}

/** One package as data. */
const row = ({ p, s, standing, waits }: Row): object => ({
  package: p.id, standing, status: s.status, wave: p.wave, lines: p.lines, files: p.files.map((f) => f.to), functions: p.units?.length ?? null, compared: s.functions, calls: s.cases, differs: s.differs, unchecked: s.unchecked, tries: s.tries, at: s.at,
  ...(s.by === undefined ? {} : { by: s.by }), ...(s.since === undefined ? {} : { since: s.since }), ...(s.reason === undefined ? {} : { reason: s.reason }), ...(waits.length === 0 ? {} : { waits }),
});

export function status(ctx: CommandContext, r: Rewrite): Answer {
  const rows = standings(r, readState(r));
  const lines = (list: readonly Row[]): number => list.reduce((n, { p }) => n + (p.part === "outline" ? 0 : p.lines), 0);
  const done = of(rows, "done");
  const [working, free, waiting, blocked] = [of(rows, "working"), of(rows, "free"), of(rows, "waiting"), of(rows, "blocked")];
  const compared = done.reduce((n, { s }) => n + s.functions, 0);
  const compiled = done.filter(({ s }) => s.status === "built");
  const unchecked = done.flatMap(({ s }) => s.unchecked);
  const parts = partChecks(r);
  const offered = r.plan.packages.reduce((n, p) => n + p.files.length, 0) > MOST_FILES ? [] : offersOf(r);
  const checks = parts.flatMap(({ part, kind, file, exists }) => {
    const name = `${part.name} (${part.kind})`;
    return [`${name}: ${kind === undefined ? "REWA has no check for it" : exists ? `${file}, compared by ${command(ctx, r.root, "check --all --approve")}` : `not checked yet: ${file} is missing`}`, ...offered.filter((o) => o.parts[0] === name && o.offers.length > 0).flatMap((o) => recorded(o.offers))];
  });
  const then = free.length > 0 ? command(ctx, r.root, "next") : afterwards(ctx, r, rows);
  const last = lastReport(r, rows);
  const text = paragraphs(
    [
      `${r.plan.name} in ${languageName(r.plan.to)}, folder ${here(ctx, r, r.plan.out)}: ${standsNow(rows)}, ${lines(done).toLocaleString("en-US")} of ${count(lines(rows), "line")}.`,
      ...columns([
        ["done", String(done.length), `${count(compared, ...whatTheyAre(done.map((x) => x.p)))} compared${compiled.length === 0 ? "" : `, ${count(compiled.length, "package")} only compiled`}`],
        ["in work", String(working.length), ""],
        ["can start", String(free.length), ids(free)],
        ["waiting", String(waiting.length), ids(waiting)],
        ["blocked", String(blocked.length), ""],
      ].filter(([, n]) => n !== "0") as string[][]).map((l) => l.trimEnd()),
    ],
    others(ctx, r, rows, 20),
    done.length === 0 || compared > 0 || last?.decision === "passed" ? [] : [`Nothing was compared yet: REWA only compiled ${done.length === 1 ? "this package, so nobody knows whether it answers" : `these ${done.length} packages, so nobody knows whether they answer`} like the original.`],
    unchecked.length === 0 ? [] : [`Not compared: ${few(unchecked.map((u) => u.name), 8)}. The check of the finished program has to cover them.`],
    checks.length === 0 ? [] : ["The finished program:", ...checks.map((c) => `  ${c}`)],
    last === undefined ? [] : [`The whole port was checked ${since(last.at)} ago: ${last.decision}. Report: ${here(ctx, r, `${HOME}/report.md`)}`],
    ((notes) => (notes.length === 0 ? [] : [`${count(notes.length, "decision")} for every writer: ${HOME}/notes.md`]))(readNotes(r)),
    [`Next: ${then}`],
  );
  return { exitCode: 0, text, json: { schema: "rewa.rewrite-status/1", name: r.plan.name, to: r.plan.to, out: r.plan.out, done: done.length, total: rows.length, packages: rows.map(row), parts: parts.map(({ part, kind, file, exists }) => ({ name: part.name, kind: part.kind, check: kind ?? null, file: file ?? null, exists })), notRecorded: offered.flatMap((o) => o.offers.filter(isOpen).map((x) => x.name)), notes: readNotes(r), next: then } };
}

export async function note(ctx: CommandContext, r: Rewrite, args: { text?: string; for?: string; skip?: string; known?: string; why?: string }): Promise<Answer> {
  if (args.for !== undefined) return handOver(ctx, r, args.for, (args.text ?? "").trim().replace(/\s+/g, " "));
  if (args.skip !== undefined) return takeOut(ctx, r, args.skip.trim(), (args.why ?? args.text ?? "").trim().replace(/\s+/g, " "));
  if (args.known !== undefined) return keepDifference(ctx, r, oneLine(args.known), oneLine(args.why ?? args.text ?? ""));
  const text = (args.text ?? "").trim();
  if (text === "") throw new CliStop(2, `there is no text to note. Write the decision in one sentence: ${command(ctx, r.root, 'note "<text>"')}`);
  await locked(r.dir, () => addNote(r, text));
  const rows = standings(r, readState(r));
  const [working, done] = [of(rows, "working"), of(rows, "done")];
  return {
    exitCode: 0,
    text: paragraphs([
      "Noted: every brief shows it from now on.",
      ...(working.length === 0 ? [] : [`${ids(working)} ${working.length === 1 ? "is" : "are"} in work and ${working.length === 1 ? "has" : "have"} not seen it. Tell their writers.`]),
      ...(done.length === 0 ? [] : [`${count(done.length, "package is", "packages are")} done already. Change the ones that do it another way, then check them again.`]),
    ]),
    json: { schema: "rewa.rewrite-note/1", notes: readNotes(r), working: working.map((w) => w.p.id), done: done.length },
  };
}

/** A hand-over is read before every file of the next writer, so it stays short. */
const MOST_TOLD = 300;

/** Keeps what the writer of a package tells the writers of the packages that use it. */
async function handOver(ctx: CommandContext, r: Rewrite, id: string, text: string): Promise<Answer> {
  const p = packageOf(r, id);
  const again = command(ctx, r.root, `note --for ${p.id} "<one sentence>"`);
  if (text === "") throw new CliStop(2, `say what the writers of the packages that use ${p.id} have to know: ${again}`);
  if (text.length > MOST_TOLD) throw new CliStop(2, `this text has ${text.length} characters. There is room for ${MOST_TOLD}: say only what the declarations of ${p.id} do not show`);
  const state = await changeState(r, (state) => {
    state[p.id]!.told = [...(state[p.id]!.told ?? []), text];
    return state;
  });
  const users = standings(r, state).filter((x) => x.p.uses.includes(p.id));
  const [working, done] = [of(users, "working"), of(users, "done")];
  return {
    exitCode: 0,
    text: paragraphs([
      users.length === 0 ? `Noted. No package uses ${p.id}, so no brief shows it. For a decision that all writers follow, leave out --for.` : `Noted for the writers of ${ids(users)}: their briefs show it from now on.`,
      ...(working.length === 0 ? [] : [`${ids(working)} ${working.length === 1 ? "is in work and has not seen it. Tell its writer." : "are in work and have not seen it. Tell their writers."}`]),
      ...(done.length === 0 ? [] : [`${ids(done)} ${done.length === 1 ? "is" : "are"} done already. Look whether it changes something there.`]),
    ]),
    json: { schema: "rewa.rewrite-note/1", package: p.id, told: state[p.id]!.told, for: users.map((x) => x.p.id), working: working.map((x) => x.p.id), done: done.map((x) => x.p.id) },
  };
}

/** Takes a route, a command or an option out of the final check. */
async function takeOut(ctx: CommandContext, r: Rewrite, name: string, why: string): Promise<Answer> {
  if (why === "") throw new CliStop(2, `say why nobody compares it, because the report keeps the reason: ${command(ctx, r.root, `note --skip ${JSON.stringify(name)} --why "<reason>"`)}`);
  const taken = await skipOffer(r, name, why);
  const next = command(ctx, r.root, "check --all --approve");
  return {
    exitCode: 0,
    text: paragraphs([`Taken out of the final check: ${few(taken.map((o) => o.name), 12)}. The report says so with your reason: ${why}`], [`Next: ${next}`]),
    json: { schema: "rewa.rewrite-note/1", skipped: taken.map((o) => ({ name: o.name, kind: o.kind, at: o.at })), why, next },
  };
}

const oneLine = (text: string): string => text.trim().replace(/\s+/g, " ");

/** Keeps a difference that no case shows, so that the final check names it. */
async function keepDifference(ctx: CommandContext, r: Rewrite, what: string, why: string): Promise<Answer> {
  if (what === "") throw new CliStop(2, `say what differs and why it stays: ${command(ctx, r.root, 'note --known "<what differs>" --why "<reason>"')}`);
  if (why === "") throw new CliStop(2, `say why this difference stays, because the report keeps the reason: ${command(ctx, r.root, `note --known ${JSON.stringify(what)} --why "<reason>"`)}`);
  const known = await locked(r.dir, () => {
    const all = [...readKnown(r).filter((k) => k.what !== what), { what, why }];
    writeJson(join(r.dir, KNOWN), all);
    return all;
  });
  const next = command(ctx, r.root, "check --all --approve");
  return {
    exitCode: 0,
    text: paragraphs([`Noted as a known difference: ${what}. The final check names it with your reason: ${why}`, "It changes no result: a difference that a check finds still fails.", `When the port no longer has it, delete it from ${here(ctx, r, `${HOME}/${KNOWN}`)}.`], [`Next: ${next}`]),
    json: { schema: "rewa.rewrite-note/1", knownDifferences: known, next },
  };
}

export async function block(ctx: CommandContext, r: Rewrite, args: { package?: string; why?: string }): Promise<Answer> {
  const p = packageOf(r, args.package ?? "");
  const why = (args.why ?? "").trim().replace(/\s+/g, " ");
  if (why === "") throw new CliStop(2, `say what is in the way, so that somebody can solve it later: ${command(ctx, r.root, `block ${p.id} --why "<text>"`)}`);
  const state = await changeState(r, (state) => {
    const s = state[p.id]!;
    state[p.id] = { ...s, status: "blocked", reason: why, at: new Date().toISOString(), ...(s.status === "differs" && s.reason !== undefined ? { found: s.reason } : {}) };
    return state;
  });
  const rows = standings(r, state);
  const stuck = rows.filter((x) => x.standing === "waiting" && x.waits.includes(p.id));
  const free = of(rows, "free");
  return {
    exitCode: 0,
    text: paragraphs(
      [`${p.id} is blocked and stays open in the final report. To take it up again: ${briefCommand(ctx, r, p)}`],
      stuck.length === 0 ? [] : [`${ids(stuck)} ${stuck.length === 1 ? "needs" : "need"} it and cannot start without a version that compiles. To let ${stuck.length === 1 ? "it" : "them"} go on, write every declaration of ${p.id} with a body that fails, run ${checkCommand(ctx, r, p)}, then block it again.`],
      [`Next: ${free.length > 0 ? command(ctx, r.root, "next") : afterwards(ctx, r, rows)}`],
    ),
    json: { schema: "rewa.rewrite-block/1", package: p.id, why, waiting: stuck.map((x) => x.p.id), free: free.map((x) => x.p.id) },
  };
}
