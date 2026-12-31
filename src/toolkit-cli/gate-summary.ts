// The answer of a gate run: one text for the terminal, pipes and agents, and
// the full result as files under `.rewa/last/` of the current directory.
//
// The text says first what decides the next step: the verdict, one example call
// per failing function, what was not checked, and what to do now. It stays
// short however many functions fail; `.rewa/last/report.md` has every call.

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import { type GateExample, type GateRow, type NotChecked, type PackageGateResult, cut, nearDifference } from "../port-project/package-gate.js";
import { redact } from "../redact.js";
import type { Style } from "../ui.js";

/** Failing functions shown with an example call; the others are named. */
const SHOWN = 5;
/** Passing functions are named up to this many, else counted. */
const NAMED = 12;
/** Longest argument list and outcome shown. */
const VALUE_MAX = 160;
const WIDTH = 100;
const COMPILER_LINES = 30;

export interface GateFacts {
  /** Language_Pair name. */
  pair: string;
  ms: number;
  cwd: string;
  /** Absolute path of the port. */
  portDir: string;
  /** What to do after a repair, for example "run the same command again". */
  again: string;
}

type Paint = (style: Style, text: string) => string;
type Line = [Style, string];

const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const names = (rows: readonly { api: string }[]): string => rows.map((r) => r.api).join(", ");
const sentence = (s: string): string => `${s[0].toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? "" : "."}`;
const indent = (lines: readonly string[]): string[] => lines.map((l) => (l === "" ? "" : `    ${l}`));

/** `path` as seen from the current directory, with forward slashes. */
export function fromHere(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  if (rel === "") return ".";
  return rel.startsWith("..") || isAbsolute(rel) ? path : rel.replaceAll("\\", "/");
}

const failing = (r: PackageGateResult): GateRow[] => r.units.filter((u) => u.verdict !== "parity");
const passing = (r: PackageGateResult): GateRow[] => r.units.filter((u) => u.verdict === "parity");
const casesOf = (r: PackageGateResult): number => [...r.units, ...r.notChecked].reduce((n, u) => n + (u.cases ?? 0), 0);

function headline(r: PackageGateResult): Line {
  const bad = failing(r);
  const good = passing(r);
  const unread = r.notChecked.length;
  if (r.decision === "passed") return ["good", good.length === 1 ? `✓ PASSED   ${good[0].api} matches` : `✓ PASSED   ${good.length} of ${good.length} functions match`];
  if (r.decision === "incomplete") {
    if (good.length === 0 && unread === 1) return ["warn", `! INCOMPLETE   ${r.notChecked[0].api} was not checked`];
    if (good.length === 0) return ["warn", "! INCOMPLETE   nothing was compared"];
    return ["warn", `! INCOMPLETE   ${good.length === 1 ? `${good[0].api} matches` : `${good.length} functions match`}, ${unread} not checked`];
  }
  if (r.build !== undefined) return ["bad", "✗ The port does not build, so nothing was compared"];
  if (bad.length === 0) return ["bad", "✗ The port cannot be checked, so nothing was compared"];
  const [one, many] = bad.every((u) => u.differences !== undefined) ? ["differs", "differ"] : bad.every((u) => u.failingCheck === "build") ? ["does not build", "do not build"] : ["fails", "fail"];
  const who = r.units.length === 1 ? bad[0].api : `${bad.length} of ${r.units.length} functions`;
  return ["bad", `✗ ${who} ${bad.length === 1 ? one : many}${unread === 0 ? "" : `, ${unread} not checked`}`];
}

/** The part of a compiler's output that names the problem: from its first error on. */
export function compilerLines(output: string, max = COMPILER_LINES): string[] {
  const lines = output.trimEnd().split(/\r?\n/);
  const rest = lines.slice(Math.max(0, lines.findIndex((l) => /\berror\b|:\d+:\d+: /i.test(l))));
  return [...rest.slice(0, max).map((l) => cut(l, 200)), ...(rest.length > max ? [`... ${rest.length - max} more lines`] : [])];
}

/** One differing call as printed lines: one line when short, else the call above its two outcomes. */
export function exampleLines(e: GateExample): string[] {
  const [original, port] = nearDifference(e.original, e.port, VALUE_MAX);
  const call = cut(e.call, VALUE_MAX);
  if (call.length + original.length + port.length > WIDTH + 20) return [`    ${call}`, `      original ${original}`, `      port ${port}`];
  return [`    ${call}   original ${original}, port ${port}`];
}

function failure(u: GateRow, paint: Paint): string[] {
  const said = u.differences !== undefined ? `${u.differences.toLocaleString("en-US")} of ${count(u.cases, "case differs", "cases differ")}` : u.build !== undefined ? "does not build" : (u.reason ?? "fails");
  const out = [`${paint("bad", "✗")} ${paint("bold", u.api)}   ${said}`];
  if (u.build !== undefined) out.push(...indent(compilerLines(u.build, 6)));
  const e = u.examples?.[0];
  return e === undefined ? out : [...out, ...exampleLines(e)];
}

/** Each reason once, with everything it holds for: every method of a class that cannot be made has the same one. */
export function byReason<T extends { reason: string }>(rows: readonly T[]): [reason: string, of: T[]][] {
  const all = new Map<string, T[]>();
  for (const n of rows) all.set(n.reason, [...(all.get(n.reason) ?? []), n]);
  return [...all];
}

/** Names with their reason, one line per reason. */
function unchecked(rows: readonly NotChecked[], paint: Paint): string[] {
  const all = byReason(rows);
  const groups = all.map(([reason, of]) => `${paint("warn", "!")} not checked: ${cut(names(of), 1_000)}   ${cut(reason.split(/\r?\n/)[0], 240)}`);
  return groups.length <= SHOWN ? groups : [...groups.slice(0, SHOWN), `  and ${count(all.slice(SHOWN).flatMap(([, of]) => of).length, "more name")} for other reasons`];
}

/** What is said when the original has no function that REWA can call. */
export function nothingToCall(rows: readonly NotChecked[]): string {
  if (rows.length === 0) return "the original has no public function, so there is nothing to compare. To compare two programs: rewa app replay --help";
  return ["REWA can call no public function of the original, so nothing was compared:", ...indent(byReason(rows).map(([reason, of]) => `${names(of)}: ${reason}`)), "To compare what they do, write a small program that uses them, once in each language: rewa app replay --help"].join("\n");
}

/** Text broken at commas, `WIDTH` columns wide. */
function wrap(text: string): string[] {
  const lines = [""];
  for (const word of text.split(" ")) {
    if (lines[lines.length - 1].length + word.length > WIDTH) lines.push("");
    lines[lines.length - 1] += `${lines[lines.length - 1] === "" ? "" : " "}${word}`;
  }
  return lines;
}

const SKIP = new Set(["node_modules", "target", "vendor", "bin", "obj"]);

/** The one file of the port that names a function; undefined when several do, or none. */
function fileOf(portDir: string, name: string): string | undefined {
  const snake = name.replace(/([a-z\d])([A-Z])/g, "$1_$2").toLowerCase();
  const word = new RegExp(`\\b(?:${[name, snake, name[0].toUpperCase() + name.slice(1)].map((n) => n.replace(/\W/g, "\\$&")).join("|")})\\b`);
  const found: string[] = [];
  let left = 400;
  const visit = (dir: string): void => {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (f.name.startsWith(".") || SKIP.has(f.name) || left-- <= 0) continue;
      const path = join(dir, f.name);
      if (f.isDirectory()) visit(path);
      else if (f.isFile() && lstatSync(path).size < 512 * 1024 && word.test(readFileSync(path, "utf8"))) found.push(path);
    }
  };
  try {
    visit(portDir);
  } catch {
    return undefined;
  }
  return left > 0 && found.length === 1 ? found[0] : undefined;
}

function nextStep(r: PackageGateResult, f: GateFacts): string | undefined {
  const port = fromHere(f.cwd, f.portDir);
  const bad = failing(r);
  if (r.decision === "passed") return undefined;
  if (r.build !== undefined) return `fix these errors in ${port}, then ${f.again}.`;
  if (r.decision === "failed") {
    if (bad.length === 0) return `fix this in ${port}, then ${f.again}.`;
    if (bad.length > 1) return `fix every function listed here (several may share one cause), then ${f.again}.`;
    const file = fileOf(f.portDir, bad[0].api.replace(/^.*[#.]/, ""));
    return `fix ${bad[0].api} in ${file === undefined ? port : fromHere(f.cwd, file)}, then ${f.again}.`;
  }
  const threw = r.notChecked.filter((n) => n.allFailed);
  if (threw.length > 0) return `add one test to the original that calls ${cut(names(threw), 300)} with a valid value written as a literal, then ${f.again}.`;
  const same = r.notChecked.filter((n) => n.oneAnswer);
  if (same.length > 0) return `add one test to the original that calls ${cut(names(same), 300)} with a value that gives another answer, then ${f.again}.`;
  if (r.notChecked.length === 0) return `make the original run here, then ${f.again}.`;
  return "nothing to fix from this result. Report the names above as unchecked, or cover them with tests in the port.";
}

/** The result as text. `saved`: the files of `saveGateResult` exist. */
export function gateText(r: PackageGateResult, f: GateFacts, paint: Paint, saved = false): string {
  const [style, said] = headline(r);
  const cases = casesOf(r);
  const bad = failing(r);
  const good = passing(r);
  const out = [[paint(style, said), f.pair.replace("->", " -> "), ...(cases === 0 ? [] : [count(cases, "case")]), `${(f.ms / 1000).toFixed(1)} s`].join("   ")];
  if (r.reason !== undefined) out.push("", ...indent(compilerLines(r.reason)));
  if (r.build !== undefined) out.push("", ...indent(compilerLines(r.build)));
  else if (bad.length > 0) out.push("", ...bad.slice(0, SHOWN).flatMap((u) => failure(u, paint)));
  if (r.build === undefined && bad.length > SHOWN) out.push("", `  and ${bad.length - SHOWN} more, not shown:`, ...indent(wrap(names(bad.slice(SHOWN)))));
  if (r.notChecked.length === 1 && r.notChecked[0].allFailed && r.units.length === 0) {
    out.push("", sentence(r.notChecked[0].reason), "A right port and a wrong port look the same, so this says nothing about your port.");
  } else if (r.notChecked.length > 0) out.push("", ...unchecked(r.notChecked, paint));
  if (r.ranWith !== undefined) out.push("", `The original ran with ${r.ranWith}.`);
  const notes = r.notes ?? [];
  if (notes.length > 0) out.push("", ...notes.slice(0, SHOWN).map((n) => `${paint("warn", "!")} ${cut(n, 300)}`));
  if (r.decision === "passed") {
    out.push("", `${notes.length > 0 ? "Test these places yourself or report them as unchecked." : "Nothing was left unchecked."} Generated and test inputs only: this is strong evidence, not a proof.`);
  }
  if (r.decision !== "passed" && good.length > 0) out.push("", `${paint("good", "✓")} ${good.length} match${good.length === 1 ? "es" : ""}${good.length <= NAMED ? `: ${names(good)}` : ""}`);
  const after = gateAfter(r, f, paint, saved);
  if (after.length > 0) out.push(...(after[0].startsWith("Next: ") ? [""] : []), ...after);
  return `${out.join("\n")}\n`;
}

/** What to do now, and where the full result is: the lines below the result. */
export function gateAfter(r: PackageGateResult, f: GateFacts, paint: Paint, saved = false): string[] {
  const next = nextStep(r, f);
  return [...(next === undefined ? [] : [`Next: ${next}`]), ...(saved && r.decision !== "passed" ? [paint("dim", savedLine(r, failing(r)))] : [])];
}

function savedLine(r: PackageGateResult, bad: readonly GateRow[]): string {
  if (r.build !== undefined) return `Full compiler output: ${LAST}/build.txt`;
  if (bad.length > 0) return `Every differing call: ${LAST}/report.md   Data: ${LAST}/report.json`;
  return `Full result: ${LAST}/report.md`;
}

const LAST = ".rewa/last";
/** Where a check in this folder keeps the inputs that a port failed. */
export const FAILED_BEFORE = ".rewa/failed";
export const GATE_SCHEMA = "rewa.gate/1";

/** The full result as one JSON value. `calls` limits the differing calls per function. */
export function gateJson(r: PackageGateResult, f: Pick<GateFacts, "pair" | "ms">, calls?: number): object {
  return { schema: GATE_SCHEMA, pair: f.pair, ms: f.ms, ...r, units: r.units.map((u) => (u.examples === undefined ? u : { ...u, examples: u.examples.slice(0, calls) })) };
}

function markdown(r: PackageGateResult, f: GateFacts): string {
  // Longer borders keep a backtick inside, so that every call can be copied as it ran.
  const code = (s: string): string => {
    const border = "`".repeat(Math.max(0, ...[...s.matchAll(/`+/g)].map(([run]) => run.length)) + 1);
    return border === "`" ? `\`${s}\`` : `${border} ${s} ${border}`;
  };
  const out = [`# ${headline(r)[1].replace(/^\S+ /, "")}`, "", `${f.pair}, ${count(casesOf(r), "case")}, ${(f.ms / 1000).toFixed(1)} s, port ${f.portDir}${r.ranWith === undefined ? "" : `, the original ran with ${r.ranWith}`}`];
  if (r.reason !== undefined) out.push("", "```text", r.reason, "```");
  if (r.build !== undefined) out.push("", "Compiler output: build.txt");
  for (const u of failing(r)) {
    if (r.build !== undefined) break;
    out.push("", `## ${u.api}: ${u.differences === undefined ? (u.reason ?? "fails") : `${u.differences} of ${count(u.cases, "case differs", "cases differ")}`}`, "");
    if (u.build !== undefined) out.push("```text", u.build.trimEnd(), "```");
    for (const e of u.examples ?? []) out.push(`- ${code(e.call)}: original ${code(e.original)}, port ${code(e.port)}`);
    if (u.report !== undefined) out.push("", `Every recorded value: ${u.report}`);
  }
  if (r.notChecked.length > 0) out.push("", "## Not checked", "", ...byReason(r.notChecked).map(([reason, of]) => `- ${names(of)}: ${reason}${((files) => (files.length === 0 ? "" : ` (${files.join(", ")})`))(of.flatMap((n) => n.report ?? []))}`));
  if (r.notes !== undefined) out.push("", "## Not reached", "", ...r.notes.map((n) => `- ${n}`));
  if (passing(r).length > 0) out.push("", "## Matches", "", ...passing(r).map((u) => `- ${u.api}, ${count(u.cases, "case")}`));
  if (r.evidence !== undefined) out.push("", `Recorded calls and logs: ${r.evidence}`);
  return `${out.join("\n")}\n`;
}

/**
 * Writes the full result under `.rewa/last/` of the current directory and tells
 * whether that worked: a read-only folder must never change what the gate says.
 */
export function saveGateResult(r: PackageGateResult, f: GateFacts, keyValues: readonly string[]): boolean {
  const root = join(f.cwd, ".rewa");
  const dir = join(root, basename(LAST));
  // Replaces the file itself, so a link in a checkout cannot send the write elsewhere.
  const write = (path: string, text: string): void => {
    rmSync(path, { force: true });
    writeFileSync(path, redact(text, [...keyValues]), { flag: "wx" });
  };
  try {
    mkdirSync(dir, { recursive: true });
    if (lstatSync(root).isSymbolicLink() || lstatSync(dir).isSymbolicLink()) return false;
    if (!existsSync(join(root, ".gitignore"))) write(join(root, ".gitignore"), "*\n");
    write(join(dir, "report.json"), `${JSON.stringify(gateJson(r, f), null, 1)}\n`);
    write(join(dir, "report.md"), markdown(r, f));
    if (r.build === undefined) rmSync(join(dir, "build.txt"), { force: true });
    else write(join(dir, "build.txt"), `${r.build.trimEnd()}\n`);
    return true;
  } catch {
    return false;
  }
}
