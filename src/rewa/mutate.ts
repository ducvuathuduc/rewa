// `rewa mutate`: how strong is the recording? Copy a candidate that passes the
// gate, plant one small change at a time (a flipped comparison, + for -, an
// integer one higher, true for false, && for ||) and run the same gate on each
// mutant. A mutant the gate still passes "survived": the recorded cases cannot
// tell it from the candidate. The user's files are never changed.
//
// Design after Go Anything internal/mutate (single-site mutants of a copy,
// seeded selection, killed / survived / invalid / inconclusive, a replay limit
// of a multiple of the unchanged run) and Rust Anything src/mutation.rs (MIT).
// The sites are found by a small lexer instead of a language AST, so one
// implementation covers the Go, Rust, Python and TypeScript candidates the
// gates accept. Only binary operators written with a space on both sides are
// changed, which leaves generics such as Vec<String> alone.

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const MUTATE_SCHEMA = "rewa.mutate/1";
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 64;
export const DEFAULT_SEED = 1;
export const DEFAULT_TIMEOUT_S = 900;
/** A mutant's gate run may take this many times the unchanged run, and at least MIN_TRIAL_MS. */
const TRIAL_TIMES = 5;
const MIN_TRIAL_MS = 30_000;

export type Lang = "go" | "rust" | "python" | "ts";
export type MutantStatus = "killed" | "survived" | "invalid" | "inconclusive";
export type MutationKind = "comparison" | "equality" | "arithmetic" | "logical" | "integer" | "boolean";

export interface Edit {
  file: string;
  line: number;
  column: number;
  offset: number;
  length: number;
  original: string;
  replacement: string;
  kind: MutationKind;
}

export interface Mutant extends Omit<Edit, "offset" | "length"> {
  description: string;
  status: MutantStatus;
  detail: string;
  ms: number;
}

export interface MutateReport {
  schema: typeof MUTATE_SCHEMA;
  decision: "passed" | "failed" | "incomplete";
  exitCode: 0 | 1 | 3;
  gate: "check" | "review";
  seed: number;
  limit: number;
  timeoutSeconds: number;
  /** Mutation sites found in the candidate. */
  sites: number;
  tested: number;
  killed: number;
  survived: number;
  invalid: number;
  inconclusive: number;
  timedOut: boolean;
  /** killed / (killed + survived); null when neither happened. */
  score: number | null;
  baselineMs: number;
  mutants: Mutant[];
}

/** The gate a mutant is checked with: the CLI arguments without --candidate, --runs-dir and --json. */
export type Gate =
  | { kind: "check"; contract: string }
  | { kind: "review"; suite: string; target?: string; member?: string; challenge?: string };

export class MutateRefusal extends Error {}

/** Build output and history: never copied with the candidate. */
const COPY_SKIP = new Set([".git", "target", ".rewa"]);
const SKIP_DIRS = new Set([".git", "node_modules", "target", "vendor", ".rewa", "__pycache__", "dist", "runs"]);

/** The language of a candidate source file, or undefined for files that are not mutated (tests, declarations). */
export function languageOf(file: string): Lang | undefined {
  const name = file.split(/[\\/]/).pop() ?? "";
  if (/(_test\.go|\.d\.ts|\.test\.[cm]?[jt]s|\.spec\.[cm]?[jt]s)$/.test(name) || /^test_.*\.py$|_test\.py$/.test(name)) return undefined;
  switch (extname(name)) {
    case ".go": return "go";
    case ".rs": return "rust";
    case ".py": return "python";
    case ".ts": case ".mts": case ".cts": case ".js": case ".mjs": case ".cjs": return "ts";
    default: return undefined;
  }
}

/** Source files of a candidate directory, relative with "/" separators, in a stable order. */
export function candidateFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (e.isSymbolicLink()) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(p);
      } else if (e.isFile() && languageOf(e.name) !== undefined) out.push(relative(dir, p).split(/[\\/]/).join("/"));
    }
  };
  walk(dir);
  return out;
}

const SWAPS: Record<string, { to: string; kind: MutationKind }> = {
  "<": { to: "<=", kind: "comparison" },
  "<=": { to: "<", kind: "comparison" },
  ">": { to: ">=", kind: "comparison" },
  ">=": { to: ">", kind: "comparison" },
  "==": { to: "!=", kind: "equality" },
  "!=": { to: "==", kind: "equality" },
  "===": { to: "!==", kind: "equality" },
  "!==": { to: "===", kind: "equality" },
  "+": { to: "-", kind: "arithmetic" },
  "-": { to: "+", kind: "arithmetic" },
  "*": { to: "/", kind: "arithmetic" },
  "&&": { to: "||", kind: "logical" },
  "||": { to: "&&", kind: "logical" },
};
const PY_WORDS: Record<string, { to: string; kind: MutationKind }> = {
  and: { to: "or", kind: "logical" },
  or: { to: "and", kind: "logical" },
  True: { to: "False", kind: "boolean" },
  False: { to: "True", kind: "boolean" },
};
const C_WORDS: Record<string, { to: string; kind: MutationKind }> = {
  true: { to: "false", kind: "boolean" },
  false: { to: "true", kind: "boolean" },
};
const OPERATORS = Object.keys(SWAPS).sort((a, b) => b.length - a.length);
const isWord = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_$]/.test(c);

/**
 * Mutation sites of one file. Strings, characters, template literals and
 * comments are skipped. An operator is changed only when it stands alone
 * between two spaces; an integer only when it is a whole decimal token.
 */
export function discoverEdits(file: string, text: string, lang: Lang): Edit[] {
  const edits: Edit[] = [];
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
  const position = (offset: number): { line: number; column: number } => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - lineStarts[lo] + 1 };
  };
  const add = (offset: number, original: string, replacement: string, kind: MutationKind): void => {
    edits.push({ file, ...position(offset), offset, length: original.length, original, replacement, kind });
  };
  const skipQuoted = (i: number, quote: string): number => {
    let j = i + quote.length;
    while (j < text.length) {
      if (text[j] === "\\" && quote !== "`" ) j += 2;
      else if (text.startsWith(quote, j)) return j + quote.length;
      else if (quote.length === 1 && quote !== "`" && text[j] === "\n") return j;
      else j++;
    }
    return j;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    // Comments.
    if (lang === "python" ? c === "#" : c === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (lang !== "python" && c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    // Strings and characters.
    if (lang === "python" && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const q = text.slice(i, i + 3);
      const end = text.indexOf(q, i + 3);
      i = end < 0 ? text.length : end + 3;
      continue;
    }
    if (c === '"') { i = skipQuoted(i, '"'); continue; }
    if (c === "`" && (lang === "go" || lang === "ts")) {
      // Go raw strings and TypeScript template literals; an interpolation is skipped with the literal.
      let j = i + 1;
      while (j < text.length && text[j] !== "`") j += text[j] === "\\" && lang === "ts" ? 2 : 1;
      i = j + 1;
      continue;
    }
    if (c === "'") {
      if (lang === "rust") {
        // A char literal ('a', '\n', '\u{1F600}'); otherwise a lifetime such as 'a.
        const m = /^'(?:\\u\{[0-9a-fA-F]+\}|\\.|[^\\'\n])'/u.exec(text.slice(i, i + 12));
        i = m ? i + m[0].length : i + 1;
      } else {
        i = skipQuoted(i, "'");
      }
      continue;
    }
    if (lang === "rust" && c === "r" && (next === '"' || next === "#") && !isWord(text[i - 1])) {
      const m = /^r(#*)"/.exec(text.slice(i, i + 10));
      if (m) {
        const close = '"' + m[1];
        const end = text.indexOf(close, i + m[0].length);
        i = end < 0 ? text.length : end + close.length;
        continue;
      }
    }
    // Words: booleans, Python and/or, integers.
    if (isWord(c) && !isWord(text[i - 1])) {
      let j = i;
      while (isWord(text[j])) j++;
      const word = text.slice(i, j);
      const table = lang === "python" ? PY_WORDS : C_WORDS;
      const swap = Object.hasOwn(table, word) ? table[word] : undefined;
      if (swap) add(i, word, swap.to, swap.kind);
      else if (/^[0-9]+$/.test(word) && text[j] !== "." && text[i - 1] !== "." && word.length <= 15) add(i, word, String(Number(word) + 1), "integer");
      i = j;
      continue;
    }
    // Binary operators between single spaces.
    if (c === " ") {
      const op = OPERATORS.find((o) => text.startsWith(o, i + 1) && text[i + 1 + o.length] === " ");
      if (op !== undefined && text[i - 1] !== " " && text[i - 1] !== "\n" && text[i - 1] !== "\t") {
        const swap = SWAPS[op];
        if (!(lang === "python" && (op === "&&" || op === "||" || op === "===" || op === "!=="))) add(i + 1, op, swap.to, swap.kind);
        i += 1 + op.length;
        continue;
      }
    }
    i++;
  }
  return edits;
}

/** mulberry32, the generator the review planner uses. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `limit` sites chosen by a seeded shuffle, returned in file and offset order. */
export function selectEdits(edits: readonly Edit[], limit: number, seed: number): Edit[] {
  const pool = [...edits];
  const rand = mulberry32(seed);
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, limit).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.offset - b.offset));
}

export const describeEdit = (e: Edit): string => `${e.original} -> ${e.replacement}`;

/** The CLI this module belongs to: dist/rewa-cli.js, or src/rewa-cli.ts under tsx. */
function cliArgv(): string[] {
  const self = fileURLToPath(import.meta.url);
  const cli = fileURLToPath(new URL(self.endsWith(".ts") ? "../rewa-cli.ts" : "../rewa-cli.js", import.meta.url));
  return [...process.execArgv, cli];
}

interface GateRun {
  code: number | null;
  buildFailed: boolean;
  timedOut: boolean;
  ms: number;
  note: string;
}

function runGate(gate: Gate, candidate: string, runsDir: string, cwd: string, timeoutMs: number): GateRun {
  const args = gate.kind === "check"
    ? ["check", "--contract", gate.contract, "--candidate", candidate, "--runs-dir", runsDir, "--json"]
    : ["review", "--suite", gate.suite, ...(gate.target ? ["--target", gate.target] : []), ...(gate.member ? ["--member", gate.member] : []),
      ...(gate.challenge ? ["--challenge", gate.challenge] : []), "--candidate", candidate, "--runs-dir", runsDir, "--shrink-runs", "0", "--json"];
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [...cliArgv(), ...args], { cwd, encoding: "utf8", timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const ms = Date.now() - t0;
  let buildFailed = false;
  let note = "";
  try {
    const body = JSON.parse(r.stdout) as { failure?: { kind?: string }; obligations?: { build?: string; reasons?: string[] }[]; status?: string; decision?: string };
    buildFailed = body.failure?.kind === "build-failure" || (body.obligations ?? []).some((o) => o.build === "failed");
    note = String(body.decision ?? body.status ?? "");
  } catch {
    note = (r.stdout + r.stderr).trim().split(/\r?\n/).slice(-1)[0]?.slice(0, 200) ?? "";
  }
  return { code: r.status, buildFailed, timedOut: r.error !== undefined && /ETIMEDOUT/.test(String(r.error)), ms, note };
}

export interface MutateOptions {
  gate: Gate;
  candidate: string;
  /** Working directory for the gate (paths in the contract resolve from it). */
  cwd: string;
  limit?: number;
  seed?: number;
  timeoutSeconds?: number;
  log?: (line: string) => void;
}

/** Runs the mutation trials on a temporary copy of the candidate. */
export function runMutate(o: MutateOptions): MutateReport {
  const limit = o.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new MutateRefusal(`--limit must be a whole number from 1 to ${MAX_LIMIT}`);
  const seed = o.seed ?? DEFAULT_SEED;
  const timeoutSeconds = o.timeoutSeconds ?? DEFAULT_TIMEOUT_S;
  const log = o.log ?? (() => undefined);
  if (!statSync(o.candidate).isDirectory()) throw new MutateRefusal(`candidate is not a directory: ${o.candidate}`);
  const work = mkdtempSync(join(tmpdir(), "rewa-mutate-"));
  try {
    const copy = join(work, "candidate");
    cpSync(o.candidate, copy, { recursive: true, filter: (src) => src === o.candidate || !COPY_SKIP.has(src.split(/[\\/]/).pop() ?? "") });
    const runs = join(work, "runs");
    const base = runGate(o.gate, copy, join(runs, "baseline"), o.cwd, timeoutSeconds * 1000);
    log(`unchanged candidate: exit ${base.code} in ${base.ms} ms`);
    if (base.code !== 0) throw new MutateRefusal(`the unchanged candidate does not pass the gate (exit ${base.code}${base.note ? `, ${base.note}` : ""}); fix it before mutation testing`);
    const all: Edit[] = [];
    for (const file of candidateFiles(copy)) all.push(...discoverEdits(file, readFileSync(join(copy, file), "utf8"), languageOf(file)!));
    if (all.length === 0) throw new MutateRefusal("no supported mutation sites in the candidate (comparisons, + - *, && ||, integers, true/false)");
    const selected = selectEdits(all, limit, seed);
    const deadline = Date.now() + timeoutSeconds * 1000;
    const trialLimit = Math.max(TRIAL_TIMES * base.ms, MIN_TRIAL_MS);
    const mutants: Mutant[] = [];
    let timedOut = false;
    for (const [n, e] of selected.entries()) {
      const left = deadline - Date.now();
      if (left <= 0) {
        timedOut = true;
        break;
      }
      const path = join(copy, e.file);
      const before = readFileSync(path, "utf8");
      writeFileSync(path, before.slice(0, e.offset) + e.replacement + before.slice(e.offset + e.length));
      let r: GateRun;
      try {
        r = runGate(o.gate, copy, join(runs, `m${n + 1}`), o.cwd, Math.min(trialLimit, left));
      } finally {
        writeFileSync(path, before);
      }
      const status: MutantStatus = r.buildFailed ? "invalid" : r.timedOut || (r.code !== 0 && r.code !== 1) ? "inconclusive" : r.code === 0 ? "survived" : "killed";
      if (r.timedOut && Date.now() >= deadline) {
        timedOut = true;
        break;
      }
      const detail = status === "invalid" ? "the changed candidate did not build"
        : status === "survived" ? "the gate still passed"
        : status === "killed" ? "the gate failed"
        : r.timedOut ? `stopped after ${Math.round(Math.min(trialLimit, left) / 1000)} s` : `gate exit ${r.code}${r.note ? ` (${r.note})` : ""}`;
      const { offset: _o, length: _l, ...where } = e;
      mutants.push({ ...where, description: describeEdit(e), status, detail, ms: r.ms });
      log(`${status}  ${e.file}:${e.line}:${e.column}  ${describeEdit(e)}`);
    }
    const count = (s: MutantStatus) => mutants.filter((m) => m.status === s).length;
    const killed = count("killed");
    const survived = count("survived");
    const inconclusive = count("inconclusive");
    const decision = survived > 0 ? "failed" : killed > 0 && inconclusive === 0 && !timedOut ? "passed" : "incomplete";
    return {
      schema: MUTATE_SCHEMA, decision, exitCode: decision === "passed" ? 0 : decision === "failed" ? 1 : 3,
      gate: o.gate.kind, seed, limit, timeoutSeconds, sites: all.length, tested: mutants.length,
      killed, survived, invalid: count("invalid"), inconclusive, timedOut,
      score: killed + survived === 0 ? null : Number((killed / (killed + survived)).toFixed(4)),
      baselineMs: base.ms, mutants,
    };
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
