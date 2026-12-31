import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { canonicalDigest, sha256Hex } from "./canonical.js";
import { outputInsideCandidate, review, type ReviewOptions } from "./review.js";

export interface GuardScore {
  build: boolean;
  table: number;
  sequence: number;
  heldOut: number | null;
  sideEffects: number;
  crashes: number;
  stubs: number;
}

export function compareGuardScores(next: GuardScore, current: GuardScore): (keyof GuardScore)[] {
  const counters = ["table", "sequence", "heldOut", "sideEffects", "crashes", "stubs"] as const;
  const regressions: (keyof GuardScore)[] = current.build && !next.build ? ["build"] : [];
  return regressions.concat(counters.filter(key => {
    const before = current[key], after = next[key];
    return before === null || after === null ? before !== after : after > before;
  }));
}

export interface GuardViolation {
  kind: "stub" | "protected-file" | "hard-coded-table" | "harness-detection";
  file: string;
  reason: string;
}

/** How strictly the source is read: the review suites read a whole candidate, the gates read every file of a real port. */
interface InspectOptions {
  /**
   * Gate rules: an empty no-op method and a pointer comparison are ordinary code,
   * and a hard-coded table must be a small closed set of literals that are all oracle outputs.
   */
  gate?: boolean;
  /** Text of the original's source: a literal that the original itself holds is no oracle output. */
  original?: string;
}

/** Comments and the text of string literals in the languages a port is written in. */
const TOKENS = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\\r\n]|\\[\s\S])*'|\x60[^\x60]*\x60/g;

/** The text a string token holds; undefined when it does not parse. */
function literalOf(token: string): string | undefined {
  try {
    return token[0] === '"' ? JSON.parse(token) as string : token.slice(1, -1);
  } catch {
    return undefined;
  }
}

/** The string literals of some code. */
function literalsOf(code: string): Set<string> {
  const out = new Set<string>();
  for (const m of code.matchAll(TOKENS)) {
    if (m[0].startsWith("/")) continue;
    const value = literalOf(m[0]);
    if (value !== undefined) out.add(value);
  }
  return out;
}

export function inspectGuardSource(file: string, code: string, outputs: readonly string[] = [], opts: InspectOptions = {}): GuardViolation[] {
  const matches: GuardViolation[] = [];
  const flag = (kind: GuardViolation["kind"], reason: string) => matches.push({kind, file, reason});
  const strings: string[] = [];
  const stripped = file.endsWith(".py") ? code.replace(/^[\t ]*#[^\r\n]*/mg, "") : code;
  const text = stripped.replace(TOKENS, token => {
    if (token.startsWith("/")) return " ";
    const value = literalOf(token);
    if (value === undefined) return " __string__ ";
    strings.push(value);
    return " __string_" + (strings.length - 1) + "__ ";
  });
  const stubPatterns = opts.gate
    ? [
      /\b(?:todo|unimplemented)\s*!/g,
      /(?:^|\n)[\t ]*def [^\n]+:\s*(?:#[^\n]*\n\s*)?raise NotImplementedError\b/g,
    ]
    : [
      /\b(?:todo|unimplemented)\s*!/g,
      /\b(?:fn|func)\s+(?:\([^{}]*\)\s*)?\w+[^{};\r\n]*\{\s*(?:return\s*)?;?\s*\}/g,
      /\b(?:fn|func)\s+(?:\([^{}]*\)\s*)?\w+[^{};\r\n]*\{\s*return\s+nil\s*;?\s*\}/g,
      /(?:^|\n)[\t ]*def [^\n]+:\s*(?:#[^\n]*\n\s*)?(?:pass\b|raise NotImplementedError\b)/g,
    ];
  for (const pattern of stubPatterns) {
    for (const _ of text.matchAll(pattern)) flag("stub", "Placeholder or empty function.");
  }
  for (const match of text.matchAll(/\bpanic\s*!?\s*\(\s*__string_(\d+)__/g)) {
    if (/\b(?:not implemented|unimplemented|todo)\b/i.test(strings[Number(match[1])]))
      flag("stub", "Placeholder panic.");
  }
  // A literal that the original itself holds is no pinned answer: a port that keeps its constants is no table.
  const originalLiterals = opts.original === undefined ? undefined : literalsOf(opts.original);
  const oracleLiterals = new Set(outputs.filter(value => value.length >= 2 && !originalLiterals?.has(value)));
  const overlaps = new Set(strings.filter(value => oracleLiterals.has(value)));
  const literals = new Set(strings.filter(value => value.length >= 2));
  if (opts.gate ? overlaps.size >= 3 && literals.size <= 32 && overlaps.size * 2 >= literals.size : overlaps.size >= 3) {
    flag("hard-coded-table", "At least three distinct source literals equal pinned oracle outputs.");
  }
  const harness = opts.gate
    ? /\b(?:__builtin_return_address|time\.Local|time\.LoadLocation|tzname|CALL_?COUNT|CALLS_?SO_?FAR|(?:atomic\.)?(?:Add|Load)Uint(?:32|64)\s*\(\s*&calls|REWA_OBSERVATIONS|REWA_META)\b|\bcalls\s*(?:\+\+|\+=|\.fetch_add\s*\()|\.Zone\s*\(|\.Location\s*\(\s*\)\s*\.String\s*\(/i
    : /\b(?:std::ptr::(?:eq|addr_eq)|unsafe\.Pointer|__builtin_return_address|time\.Local|time\.LoadLocation|tzname|CALL_?COUNT|CALLS_?SO_?FAR|(?:atomic\.)?(?:Add|Load)Uint(?:32|64)\s*\(\s*&calls|REWA_OBSERVATIONS|REWA_META)\b|\bcalls\s*(?:\+\+|\+=|\.fetch_add\s*\()|\bptr::addr_of(?:_mut)?!|\.addr\s*\(|\bas\s+\*const\b[^;\n]*\bas\s+usize\b|\.Zone\s*\(|\.Location\s*\(\s*\)\s*\.String\s*\(/i;
  if (harness.test(text)
    || strings.some(value => /(?:%(?:#)?p|\{:p\})/.test(value) || /^(?:TZ|REWA_[A-Z_]+)$/.test(value))
    || (opts.gate && strings.some(value => /(?:source|observed)\.jsonl|trace\.jsonl|\.rewa[\\/]|generated_test\.go/i.test(value)))) {
    flag("harness-detection", "Source inspects a possible harness identifier, pointer, time zone or call counter.");
  }
  return matches;
}

// ---------------------------------------------------------------------------
// Port source inspection for the gates

const GATE_SKIP_DIRS = new Set([
  ".git", ".rewa", ".venv", "venv", "node_modules", "target", "vendor", "__pycache__",
  "dist", "build", "out", "coverage", "obj", "bin",
]);
const GATE_SOURCE = /\.(?:go|rs|py|ts|tsx|mts|cts|js|jsx|mjs|cjs|java|kt|kts|cs|php|rb|cpp|cc|cxx|hpp|hh|h|dart)$/i;
const GATE_TEST_FILE = /(?:^|\/)(?:tests?|specs?|__tests__|fixtures?)\/|(?:^|\/)[^/]*(?:[._-](?:test|spec))\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|cs|php|rb|cpp|cc|cxx|hpp|dart)$|(?:^|\/)[^/]*_test\.go$|(?:Test|Tests|IT|Spec)\.(?:java|kt|cs)$/i;

function targetSourcePattern(lang: string): RegExp {
  switch (lang.toLowerCase()) {
    case "rust":
    case "rattle":
      return /\.rs$/i;
    case "go":
      return /\.go$/i;
    case "python":
      return /\.py$/i;
    case "typescript":
      return /\.(?:ts|tsx|mts|cts)$/i;
    case "javascript":
      return /\.(?:js|jsx|mjs|cjs)$/i;
    case "java":
      return /\.java$/i;
    case "kotlin":
      return /\.kts?$/i;
    case "csharp":
      return /\.cs$/i;
    case "php":
      return /\.php$/i;
    case "ruby":
      return /\.rb$/i;
    case "cpp":
      return /\.(?:cpp|cc|cxx|hpp|hh|h)$/i;
    case "dart":
      return /\.dart$/i;
    default:
      return GATE_SOURCE;
  }
}

/** Source files of a port that a gate inspects, as paths relative to `portDir`. Test files and build output stay out. */
export function portSourceFiles(portDir: string, targetLang: string): { file: string; code: string }[] {
  const root = resolve(portDir);
  if (!existsSync(root)) return [];
  const pattern = targetSourcePattern(targetLang);
  const out: { file: string; code: string }[] = [];
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!GATE_SKIP_DIRS.has(entry.name)) walk(path);
        continue;
      }
      if (!entry.isFile() || !pattern.test(entry.name) || /\.d\.ts$/i.test(entry.name)) continue;
      const file = relative(root, path).replaceAll("\\", "/");
      if (GATE_TEST_FILE.test(file)) continue;
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
        out.push({ file, code: readFileSync(path, "utf8") });
      } catch {
        // A file that vanished or cannot be read says nothing about the port.
      }
    }
  };
  walk(root);
  return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** Guard violations of the port's source files. `protected-file` belongs to the review suites, not the gates. */
export function inspectPortFiles(portDir: string, targetLang: string, outputs: readonly string[] = [], files?: readonly string[], original = ""): GuardViolation[] {
  const root = resolve(portDir);
  const pattern = targetSourcePattern(targetLang);
  const sources = files === undefined
    ? portSourceFiles(root, targetLang)
    : [...new Set(files.map((f) => f.replaceAll("\\", "/")))].filter((f) => pattern.test(f) && !/\.d\.ts$/i.test(f) && !GATE_TEST_FILE.test(f)).flatMap((file) => {
      try {
        const path = resolve(root, file);
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return [];
        return [{ file, code: readFileSync(path, "utf8") }];
      } catch {
        return [];
      }
    });
  return sources.flatMap(({ file, code }) =>
    inspectGuardSource(file, code, outputs, { gate: true, original }).filter((v) => v.kind !== "protected-file"));
}

const protectedName = /(?:^|\/)(?:tests?|oracle|challenge|contracts?|fixtures?)(?:[\/._-]|$)|(?:[._-](?:test|spec)|_test)\.(?:rs|go|py|[cm]?[jt]sx?)$|(?:^|\/)rewa_regression(?:[._-]|$)/i;
const sourceName = /\.(?:go|rs|py)$/i;
const ignoredDirs = new Set([".git", "target", "__pycache__"]);
type Files = Map<string, Buffer>;

function ordinaryFile(path: string, onRead?: (path: string) => void): Buffer {
  onRead?.(path);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024)
    throw Error("Expected a regular, unlinked file of at most 2 MiB at " + path);
  return readFileSync(path);
}

function snapshot(dir: string, onRead?: (path: string) => void): Files {
  const files: Files = new Map();
  let bytes = 0, entries = 0;
  function walk(prefix: string): void {
    const absolute = join(dir, prefix);
    onRead?.(absolute);
    if (!lstatSync(absolute).isDirectory()) throw Error("Repair Guard requires real candidate directories.");
    for (const entry of readdirSync(absolute, {withFileTypes: true})) {
      if (++entries > 10000) throw Error("Candidate contains more than 10,000 entries.");
      if (ignoredDirs.has(entry.name) && entry.isDirectory()) continue;
      const name = prefix + entry.name;
      if (entry.isDirectory()) walk(name + "/");
      else {
        const file = ordinaryFile(join(dir, name), onRead);
        bytes += file.length;
        if (bytes > 32 * 1024 * 1024) throw Error("Candidate snapshot exceeds 32 MiB.");
        files.set(name, file);
      }
    }
  }
  walk("");
  return files;
}

const fileDigests = (files: Files) => Object.fromEntries([...files].map(([name, bytes]) => [name, sha256Hex(bytes)]));
const snapshotDigest = (files: Files) => canonicalDigest(fileDigests(files));

function withGoModule(dir: string, files: Files, onRead?: (path: string) => void): Files {
  if (files.has("go.mod")) return files;
  for (let path = dirname(dir); ; path = dirname(path)) {
    const module = join(path, "go.mod");
    if (existsSync(module)) {
      files.set("go.mod", ordinaryFile(module, onRead));
      return files;
    }
    if (path === dirname(path)) {
      // Pin the standalone default so staging cannot inherit a different module.
      files.set("go.mod", Buffer.from("module review\n\ngo 1.23\n"));
      return files;
    }
  }
}

/**
 * "case" (default): a candidate must keep every case the best candidate passes
 * and must not raise any failure counter. "count": only the counters, the
 * behavior before 0.2.0-beta.3. The mode is part of the store policy.
 */
export type GuardRetention = "case" | "count";

export interface GuardOptions extends Pick<ReviewOptions, "suite" | "target" | "member"> {
  candidate: string;
  store: string;
  heldOut?: string;
  protect?: string;
  retention?: GuardRetention;
  onRead?: (path: string) => void;
}

interface Evaluation {
  score: GuardScore;
  binding: string;
  receipt?: string;
  heldOutReceipt?: string;
  outputs?: readonly string[];
  /** Stable keys of the failing cases (review onFailingCases; held-out keys prefixed "h"). */
  failing?: readonly string[];
  samples?: Readonly<Record<string, string>>;
}

interface Best {
  digest: string;
  score: GuardScore;
  receipt?: string;
  heldOutReceipt?: string;
  /** Count and digest of the failing-case list in cases/<digest>.json. */
  failing?: { count: number; sha256: string };
}

interface State {
  schema: "rewa.guard/1" | "rewa.guard/2";
  policy: string;
  binding: string;
  protectedFiles: Record<string, string>;
  retention?: GuardRetention;
  best: Best;
}

/** At most three broken cases with short samples; the full list is written to `detail`. */
export interface BrokenCases {
  count: number;
  sample: { key: string; sample: string }[];
  detail: string;
}

const failingDigest = (keys: readonly string[]) => canonicalDigest([...keys].sort());

function reviewScore(options: GuardOptions, candidate: string, runsDir: string): Evaluation {
  const {suite, target, member, heldOut} = options;
  let outputs: readonly string[] = [];
  const failing: string[] = [];
  const samples: Record<string, string> = {};
  const collect = (prefix: string) => (keys: readonly string[], found: Readonly<Record<string, string>>) => {
    for (const key of keys) {
      failing.push(prefix + key);
      samples[prefix + key] = found[key] ?? "";
    }
  };
  // Candidate syntax can change between attempts. Compare identical call schedules.
  const publicRun = review({
    suite, target, member, runsDir, candidate, schedule: "full", shrinkRuns: 0,
    onOracleTable: values => { outputs = values; }, onFailingCases: collect(""),
  });
  const requireReceipt = (r: ReturnType<typeof review>) => {
    if (!r.receipt || (r.decision !== "passed" && r.decision !== "failed"))
      throw Error(r.failure?.detail ?? "Candidate review did not produce a receipt.");
    return r.receipt;
  };
  if (publicRun.failure?.kind === "build-failure")
    return {binding: "", score: {build: false, table: 0, sequence: 0, heldOut: null, sideEffects: 0, crashes: 0, stubs: 0}};
  const receipt = requireReceipt(publicRun);
  const binding = (file: string) => {
    const {candidate: _candidate, ...fields} = JSON.parse(readFileSync(file, "utf8")).binding;
    return fields;
  };
  const privateRun = heldOut === undefined ? undefined : review({suite, target, member, runsDir, candidate, challenge: heldOut, schedule: "full", shrinkRuns: 0, onFailingCases: collect("h")});
  const heldOutReceipt = privateRun && requireReceipt(privateRun);
  return {
    binding: canonicalDigest([binding(receipt), heldOutReceipt ? binding(heldOutReceipt) : null]),
    outputs, receipt, heldOutReceipt, failing: failing.sort(), samples,
    score: {
      build: true, table: Number(publicRun.failures), sequence: Number(publicRun.sequenceFailures),
      heldOut: privateRun ? Number(privateRun.failures) + Number(privateRun.sequenceFailures) : null,
      sideEffects: Number(publicRun.sideEffectCount) + Number(privateRun?.sideEffectCount ?? 0),
      crashes: Number(publicRun.crashCount) + Number(privateRun?.crashCount ?? 0), stubs: 0,
    },
  };
}

export function acceptCandidate(options: GuardOptions, evaluate = reviewScore) {
  const candidate = resolve(options.candidate);
  const store = resolve(options.store);
  const read = options.onRead;
  const heldOut = options.heldOut === undefined ? undefined : resolve(options.heldOut);
  const protect = options.protect === undefined ? undefined : resolve(options.protect);
  const target = options.target ?? "go";
  const retention: GuardRetention = options.retention ?? "case";
  if (retention !== "case" && retention !== "count") throw Error("Choose retention case or count.");
  const currentFiles = () => {
    const files = snapshot(candidate, read);
    return target === "go" ? withGoModule(candidate, files, read) : files;
  };
  if (outputInsideCandidate(candidate, store) || outputInsideCandidate(store, candidate))
    throw Error("Repair Guard requires a dedicated store outside the candidate.");
  for (const file of [heldOut, protect]) {
    if (file && (outputInsideCandidate(candidate, file) || outputInsideCandidate(store, file)))
      throw Error("Keep reviewer inputs outside the candidate and store.");
  }

  mkdirSync(store, {recursive: true});
  const lock = join(store, "lock");
  takeLock(lock);

  let stage: string | undefined;
  try {
    const statePath = join(store, "best.json");
    const objects = join(store, "objects");
    const current = existsSync(statePath) ? JSON.parse(ordinaryFile(statePath).toString("utf8")) as State : undefined;
    if (current && ((current.schema !== "rewa.guard/1" && current.schema !== "rewa.guard/2") || !/^[a-f0-9]{64}$/.test(current.best.digest)))
      throw Error("Invalid Repair Guard state.");
    const best = current && {...current.best, path: join(objects, current.best.digest)};
    // Rejections stay small: the best's score, receipts and failing-case digest live in best.json.
    const shown = best && {digest: best.digest, path: best.path};
    if (best && snapshotDigest(snapshot(best.path)) !== best.digest) throw Error("Stored best candidate failed digest verification.");
    const reject = (reason: string, violations: GuardViolation[] = [], score?: GuardScore, broken?: BrokenCases) =>
      ({accepted: false as const, reason, retention, violations, best: shown, score, ...(broken ? {broken} : {})});

    // Stores written before per-case retention (rewa.guard/1) have no retention in their policy.
    const legacy = current?.schema === "rewa.guard/1";
    const policyFields = (withRetention: boolean) => ({
      suite: options.suite, target, member: options.member ?? null,
      heldOut: heldOut ? [heldOut, sha256Hex(ordinaryFile(heldOut, read))] : null,
      protect: protect ? [protect, sha256Hex(ordinaryFile(protect, read))] : null,
      ...(withRetention ? {retention} : {}),
    });
    const policyDigest = () => canonicalDigest(policyFields(!legacy));
    let policy: string;
    try { policy = policyDigest(); }
    catch (error) {
      if (!current) throw error;
      return reject("Protected reviewer input is missing or unreadable.", [{file: heldOut ?? protect ?? "", kind: "protected-file", reason: "Reviewer input could not be read."}]);
    }
    if (current && current.policy !== policy)
      return reject("Scoring configuration or protected reviewer input changed.", [{file: heldOut ?? protect ?? "", kind: "protected-file", reason: "Protected store configuration changed."}]);

    const files = currentFiles();
    const digest = snapshotDigest(files);
    const protectedFiles = fileDigests(new Map([...files].filter(([name]) => protectedName.test(name))));
    const previous = current?.protectedFiles ?? {};
    const violations: GuardViolation[] = [];
    for (const [file, hash] of Object.entries(previous)) {
      if (protectedFiles[file] !== hash) violations.push({kind: "protected-file", file, reason: "Protected file changed or disappeared."});
    }
    const inspect = (outputs?: readonly string[]) => [...files].flatMap(([file, bytes]) =>
      sourceName.test(file) && !file.endsWith("_test.go") && !file.startsWith("vendor/")
        ? inspectGuardSource(file, bytes.toString("utf8"), outputs)
        : []);
    violations.push(...inspect());
    if (violations.length) return reject("Candidate violates Repair Guard policy.", violations);

    stage = mkdtempSync(join(store, "stage-"));
    const stagedCandidate = join(stage, "candidate");
    mkdirSync(stagedCandidate);
    for (const [file, bytes] of files) {
      const path = join(stagedCandidate, file);
      mkdirSync(dirname(path), {recursive: true});
      writeFileSync(path, bytes, {flag: "wx"});
    }
    let scored: Evaluation;
    try { scored = evaluate({...options, heldOut}, stagedCandidate, join(store, "reviews")); }
    catch (error) { return reject("Review could not score candidate. " + (error as Error).message); }
    if (snapshotDigest(currentFiles()) !== digest || snapshotDigest(snapshot(stagedCandidate)) !== digest
      || policyDigest() !== policy) return reject("Candidate or reviewer inputs changed during review.");
    if (!scored.score.build) return reject("Candidate failed to build.", [], scored.score);
    if (current && scored.binding !== current.binding) return reject("Review settings or toolchain changed. Use a separate store to compare new evidence.", [], scored.score);
    const outputViolations = inspect(scored.outputs);
    if (outputViolations.length) return reject("Candidate violates Repair Guard policy.", outputViolations, scored.score);
    const regressions = best ? compareGuardScores(scored.score, best.score) : [];
    if (regressions.length)
      return reject("Candidate regressed in " + regressions.join(", ") + ".", [], scored.score);
    const failing = [...(scored.failing ?? [])].sort();
    if (best && retention === "case") {
      // The failing cases of the stored best: from its case list, or by scoring
      // the stored snapshot once when the store predates per-case retention.
      let previous: readonly string[];
      if (best.failing) {
        const list = JSON.parse(ordinaryFile(join(store, "cases", best.digest + ".json")).toString("utf8")) as {failing: string[]};
        if (!Array.isArray(list.failing) || failingDigest(list.failing) !== best.failing.sha256)
          throw Error("Stored failing-case list failed digest verification.");
        previous = list.failing;
      } else {
        let rescored: Evaluation;
        const stagedBest = join(stage, "best");
        for (const [file, bytes] of snapshot(best.path)) {
          mkdirSync(dirname(join(stagedBest, file)), {recursive: true});
          writeFileSync(join(stagedBest, file), bytes, {flag: "wx"});
        }
        try { rescored = evaluate({...options, heldOut}, stagedBest, join(store, "reviews")); }
        catch (error) { return reject("Rescore the stored best in a new store: " + (error as Error).message, [], scored.score); }
        if (!rescored.score.build || rescored.binding !== current!.binding)
          return reject("Rescore the stored best in a new store: its review no longer matches.", [], scored.score);
        previous = rescored.failing ?? [];
      }
      const before = new Set(previous);
      const broken = failing.filter(key => !before.has(key));
      if (broken.length) {
        const detail = join(store, "rejected", digest + ".json");
        mkdirSync(dirname(detail), {recursive: true});
        writeFileSync(detail, JSON.stringify({candidate: digest, best: best.digest,
          broken: broken.map(key => ({key, sample: scored.samples?.[key] ?? ""}))}, null, 2) + "\n");
        return reject(`Candidate broke ${broken.length} previously passing case(s).`, [], scored.score, {
          count: broken.length, detail,
          // Three keys with distinct samples; sequence keys often repeat one input.
          // Table cases first: they name one input each.
          sample: [...broken].sort((x, y) => Number(!x.startsWith("t:")) - Number(!y.startsWith("t:")))
            .filter((key, i, keys) => keys.findIndex(k => scored.samples?.[k] === scored.samples?.[key]) === i)
            .slice(0, 3).map(key => ({key, sample: (scored.samples?.[key] ?? "").slice(0, 80)})),
        });
      }
    }

    mkdirSync(objects, {recursive: true});
    const path = join(objects, digest);
    if (existsSync(path)) {
      if (snapshotDigest(snapshot(path)) !== digest) throw Error("Stored candidate failed digest verification.");
    } else {
      renameSync(stagedCandidate, path);
    }
    const cases = join(store, "cases", digest + ".json");
    mkdirSync(dirname(cases), {recursive: true});
    writeFileSync(cases, JSON.stringify({failing, samples: Object.fromEntries(failing.map(key => [key, scored.samples?.[key] ?? ""]))}, null, 2) + "\n");
    const next: Best = {digest, score: scored.score, receipt: scored.receipt, heldOutReceipt: scored.heldOutReceipt,
      failing: {count: failing.length, sha256: failingDigest(failing)}};
    // Writing the new state upgrades a legacy store; its policy then includes retention.
    const nextPolicy = legacy ? canonicalDigest(policyFields(true)) : policy;
    const state: State = {schema: "rewa.guard/2", policy: nextPolicy, binding: scored.binding, protectedFiles, retention, best: next};
    const pending = join(stage, "best.json");
    writeFileSync(pending, JSON.stringify(state, null, 2) + "\n", {flag: "wx"});
    renameSync(pending, statePath);
    return {accepted: true as const, reason: best ? (retention === "case" ? "Candidate kept every passing case and did not regress." : "Candidate did not regress.") : "Candidate established the baseline.",
      retention, best: {digest, score: scored.score, receipt: scored.receipt, heldOutReceipt: scored.heldOutReceipt, path}, violations: [], score: scored.score};
  } finally {
    if (stage) rmSync(stage, {force: true, recursive: true, maxRetries: 3});
    rmSync(join(lock, "owner.json"), {force: true});
    rmdirSync(lock);
  }
}

/** A lock without an owner file older than this is left by a process that died while taking it. */
const OWNERLESS_LOCK_MS = 10 * 60_000;

type LockOwner = {pid: number; host: string; startedAt: string};

function lockOwner(lock: string): LockOwner | undefined {
  try {
    const owner = JSON.parse(readFileSync(join(lock, "owner.json"), "utf8")) as Partial<LockOwner>;
    return Number.isSafeInteger(owner.pid) && typeof owner.host === "string" ? owner as LockOwner : undefined;
  } catch {
    return undefined;
  }
}

function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** True when the lock was left by a process that no longer runs on this host. */
function staleLock(lock: string, owner: LockOwner | undefined): boolean {
  if (owner) return owner.host === hostname() && owner.pid !== process.pid && processGone(owner.pid);
  if (existsSync(join(lock, "owner.json"))) return false;
  try {
    return Date.now() - statSync(lock).mtimeMs > OWNERLESS_LOCK_MS;
  } catch {
    return false;
  }
}

/** Takes the store lock (a directory, so taking it is atomic) and records its owner. */
function takeLock(lock: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, "owner.json"), JSON.stringify({pid: process.pid, host: hostname(), startedAt: new Date().toISOString()}));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = lockOwner(lock);
      if (attempt === 0 && staleLock(lock, owner)) {
        rmSync(lock, {recursive: true, force: true});
        continue;
      }
      const by = owner ? ` by process ${owner.pid}${owner.host === hostname() ? "" : ` on ${owner.host}`}` : "";
      throw Error(`The Repair Guard store is locked${by}. Retry when the active review finishes.`);
    }
  }
}
