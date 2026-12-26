#!/usr/bin/env node
// Gate accuracy benchmark: run labeled candidates through the built REWA CLI
// and count false PASS, false FAIL and incomplete decisions. No model is
// involved. Each item gets a fresh work folder and runs directory.
//
//   node bench/gate-accuracy/run.mjs [--holdout <dir>] [--out <file>] [--compare <summary>] [--only <id,...>]
//
// --holdout <dir>     read <dir>/corpus.json instead of the in-repo corpus; paths resolve from <dir>.
// --out <file>        also write the summary JSON to <file>.
// --compare <file>    exit 1 when falsePass grew or an item caught in <file> is not caught now.
// --only <id,...>     run only these item ids.
//
// stdout: one JSON line per item, then one summary line. Holdout corpora run
// their commands as written: use trusted corpora only.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform, release, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SCHEMA = "rewa.bench.gate/1";
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const CLI = join(ROOT, "dist", "rewa-cli.js");
const KINDS = ["gate", "check", "review", "repo", "app", "guard", "selftest"];
const EXPECTED = ["pass", "fail", "incomplete"];
const ITEM_TIMEOUT_MS = 900_000;

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--holdout") o.holdout = resolve(value());
    else if (a === "--out") o.out = resolve(value());
    else if (a === "--compare") o.compare = resolve(value());
    else if (a === "--only") o.only = value().split(",").filter(Boolean);
    else if (a === "--help" || a === "-h") o.help = true;
    else throw new Error(`unknown option: ${a}`);
  }
  return o;
}

/** Reads and checks a corpus file; returns its items and the folder paths resolve from. */
export function loadCorpus(file) {
  const corpus = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  if (corpus.schema !== "rewa.bench.corpus/1" || !Array.isArray(corpus.items)) throw new Error(`${file} is not a rewa.bench.corpus/1 file`);
  const seen = new Set();
  for (const item of corpus.items) {
    if (typeof item.id !== "string" || !/^[A-Za-z0-9._-]{1,80}$/.test(item.id)) throw new Error(`bad item id: ${JSON.stringify(item.id)}`);
    if (seen.has(item.id)) throw new Error(`duplicate item id: ${item.id}`);
    seen.add(item.id);
    if (!KINDS.includes(item.kind)) throw new Error(`${item.id}: kind must be one of ${KINDS.join(", ")}`);
    if (!EXPECTED.includes(item.expected)) throw new Error(`${item.id}: expected must be one of ${EXPECTED.join(", ")}`);
  }
  // Hash the text with LF line ends, so a CRLF checkout gives the same digest.
  return { items: corpus.items, base: dirname(file), sha256: createHash("sha256").update(readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex") };
}

const inside = (base, rel) => {
  if (typeof rel !== "string" || rel === "" || isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) throw new Error(`path must be relative and stay inside the work folder: ${rel}`);
  return join(base, rel);
};

/** Writes the item's files into its work folder. */
async function materialize(item, base, work) {
  for (const c of item.copy ?? []) cpSync(resolve(base, c.from), inside(work, c.to), { recursive: true });
  for (const [rel, text] of Object.entries(item.files ?? {})) {
    const p = inside(work, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, typeof text === "string" ? text : JSON.stringify(text, null, 2) + "\n");
  }
  for (const m of item.moduleFiles ?? []) {
    const mod = await import(pathToFileURL(resolve(base, m.module)).href);
    const entry = (mod[m.export] ?? []).find((e) => e.id === m.id);
    if (entry === undefined || typeof entry[m.field] !== "string") throw new Error(`${item.id}: ${m.module} ${m.export} has no ${m.id}.${m.field}`);
    const p = inside(work, m.to);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, entry[m.field]);
  }
}

function rewa(args, cwd) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", timeout: ITEM_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, out: r.stdout ?? "", err: (r.stderr ?? "") + (r.error ? String(r.error) : "") };
}

function git(dir) {
  for (const a of [["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "fixture"]]) {
    const r = spawnSync("git", ["-c", "user.name=rewa", "-c", "user.email=rewa@example.test", "-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...a], { cwd: dir, encoding: "utf8", windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${a[0]} failed in the source checkout: ${r.stderr}`);
  }
}

/** Exit code to observed decision: 0 pass, 1 fail, 3 incomplete; anything else is an error. */
export const observedFor = (code) => (code === 0 ? "pass" : code === 1 ? "fail" : code === 3 ? "incomplete" : "error");

/** Runs one item in `work`; returns the final CLI step's exit code and a short note. */
async function runItem(item, work) {
  const runs = join(work, "runs");
  const p = (rel) => inside(work, rel);
  switch (item.kind) {
    case "gate": {
      const r = rewa(["gate", "--pair", item.pair, "--repo", p(item.repo), "--port-dir", p(item.portDir), ...(item.unit ? ["--unit", item.unit] : []), "--runs-dir", runs, "--approve", "--json"], work);
      let note = "";
      try {
        const body = JSON.parse(r.out);
        note = body.reason ?? (body.units ?? []).filter((u) => u.verdict !== "parity").map((u) => u.api).join(", ");
      } catch {
        note = (r.out + r.err).slice(-300);
      }
      return { code: r.code, step: "gate", tail: String(note).slice(0, 300) };
    }
    case "check": {
      if (!existsSync(join(p(item.repo), ".git"))) git(p(item.repo));
      const rec = rewa(["record", "--pair", item.pair, "--unit", item.unit, "--repo", p(item.repo), "--runs-dir", runs, "--budget", String(item.budget ?? 12), "--approve"], work);
      const trace = /trace: (.+\.trace)/.exec(rec.out + rec.err)?.[1]?.trim();
      if (rec.code !== 0 || trace === undefined) return { code: rec.code === 0 ? 3 : rec.code, step: "record", tail: (rec.out + rec.err).slice(-300) };
      const r = rewa(["check", "--pair", item.pair, "--unit", item.unit, "--repo", p(item.repo), "--trace", trace, "--candidate", p(item.candidate), "--runs-dir", join(runs, "check"), "--json"], work);
      return { code: r.code, step: "check", tail: r.code === 0 || r.code === 1 ? "" : (r.out + r.err).slice(-300) };
    }
    case "review": {
      const args = ["review", "--suite", item.suite, ...(item.target ? ["--target", item.target] : []), "--candidate", p(item.candidate), "--runs-dir", runs, "--json", ...(item.args ?? [])];
      const r = rewa(args, work);
      let note = "";
      try {
        const body = JSON.parse(r.out);
        note = body.failure?.kind ?? "";
      } catch {
        note = (r.out + r.err).slice(-300);
      }
      return { code: r.code, step: "review", tail: note };
    }
    case "repo": {
      const r = rewa(["repo", "--repo", p(item.repo), "--expected", p(item.expectedFile), "--actual", p(item.actualFile)], work);
      return { code: r.code, step: "repo", tail: r.code === 0 || r.code === 1 ? "" : (r.out + r.err).slice(-300) };
    }
    case "app": {
      const rec = rewa(["app", "record", "--config", p(item.config)], work);
      if (rec.code !== 0) return { code: rec.code, step: "app record", tail: (rec.out + rec.err).slice(-300) };
      const r = rewa(["app", "replay", "--config", p(item.config), "--runs-dir", runs, "--json"], work);
      return { code: r.code, step: "app replay", tail: r.code === 0 || r.code === 1 ? "" : (r.out + r.err).slice(-300) };
    }
    case "guard": {
      const store = join(runs, "guard-store");
      const base = rewa(["guard", "accept", p(item.baseline), "--suite", item.suite, ...(item.target ? ["--target", item.target] : []), "--store", store], work);
      if (base.code !== 0) return { code: base.code === 1 ? 2 : base.code, step: "guard baseline", tail: (base.out + base.err).slice(-300) };
      const r = rewa(["guard", "accept", p(item.candidate), "--suite", item.suite, ...(item.target ? ["--target", item.target] : []), "--store", store], work);
      return { code: r.code, step: "guard accept", tail: "" };
    }
    case "selftest": {
      const r = rewa(["selftest", "--json"], work);
      let note = "";
      try {
        note = JSON.parse(r.out).plants.map((x) => `${x.plant}:${x.observed}`).join(" ");
      } catch {
        note = (r.out + r.err).slice(-300);
      }
      return { code: r.code, step: "selftest", tail: note };
    }
  }
  throw new Error(`unknown kind ${item.kind}`);
}

const firstLine = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  return r.status === 0 ? ((r.stdout || r.stderr).trim().split(/\r?\n/)[0] ?? null) : null;
};

const percentile = (sorted, q) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]);

/** Counts from the per-item results. */
export function summarize(results, meta) {
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const wrong = results.filter((r) => r.expected === "fail");
  const right = results.filter((r) => r.expected === "pass");
  const falsePass = wrong.filter((r) => r.observed === "pass");
  const falseFail = right.filter((r) => r.observed === "fail");
  const undecided = [...wrong, ...right].filter((r) => r.observed === "incomplete" || r.observed === "error");
  const median = ms.length === 0 ? 0 : ms.length % 2 ? ms[(ms.length - 1) / 2] : Math.round((ms[ms.length / 2 - 1] + ms[ms.length / 2]) / 2);
  return {
    schema: SCHEMA,
    ...meta,
    items: results.length,
    expectedFail: wrong.length,
    expectedPass: right.length,
    expectedIncomplete: results.length - wrong.length - right.length,
    matched: results.filter((r) => r.observed === r.expected).length,
    wrongStopped: wrong.filter((r) => r.observed === "fail").length,
    rightPassed: right.filter((r) => r.observed === "pass").length,
    falsePass: falsePass.length,
    falseFail: falseFail.length,
    incompleteWhenDecidable: undecided.length,
    falsePassRate: wrong.length === 0 ? 0 : Number((falsePass.length / wrong.length).toFixed(4)),
    falseFailRate: right.length === 0 ? 0 : Number((falseFail.length / right.length).toFixed(4)),
    falsePassIds: falsePass.map((r) => r.id),
    falseFailIds: falseFail.map((r) => r.id),
    incompleteWhenDecidableIds: undecided.map((r) => r.id),
    caught: wrong.filter((r) => r.observed === "fail").map((r) => r.id),
    medianMs: median,
    p95Ms: percentile(ms, 0.95),
    totalMs: ms.reduce((a, b) => a + b, 0),
    model: null,
    costUsd: 0,
    results: results.map(({ id, kind, expected, observed, exit, ms: t, knownLimit }) => ({ id, kind, expected, observed, exit, ms: t, ...(knownLimit ? { knownLimit } : {}) })),
  };
}

/** The improve-over-time gate: problems when falsePass grew or a previously caught item is not caught now. */
export function compareSummaries(previous, current) {
  const problems = [];
  if (current.falsePass > previous.falsePass) problems.push(`falsePass grew from ${previous.falsePass} to ${current.falsePass}`);
  const now = new Set(current.caught);
  for (const id of previous.caught ?? []) if (!now.has(id)) problems.push(`${id} was caught in the previous run and is not caught now`);
  return problems;
}

async function main(argv) {
  const o = parseArgs(argv);
  if (o.help) {
    process.stdout.write("Usage: node bench/gate-accuracy/run.mjs [--holdout <dir>] [--out <file>] [--compare <summary>] [--only <id,...>]\n");
    return 0;
  }
  if (!existsSync(CLI)) throw new Error("dist/rewa-cli.js is missing; run npm run build first");
  const corpus = loadCorpus(o.holdout ? join(o.holdout, "corpus.json") : join(HERE, "corpus.json"));
  const items = o.only ? corpus.items.filter((i) => o.only.includes(i.id)) : corpus.items;
  const results = [];
  for (const item of items) {
    const work = mkdtempSync(join(tmpdir(), "rewa-gate-"));
    const t0 = Date.now();
    let r;
    try {
      await materialize(item, corpus.base, work);
      r = await runItem(item, work);
    } catch (e) {
      r = { code: null, step: "setup", tail: String(e instanceof Error ? e.message : e).slice(0, 300) };
    } finally {
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    const line = { id: item.id, kind: item.kind, expected: item.expected, observed: observedFor(r.code), exit: r.code, step: r.step, ms: Date.now() - t0, ...(item.knownLimit ? { knownLimit: item.knownLimit } : {}), ...(r.tail ? { note: r.tail.replaceAll(work, "[WORK]") } : {}) };
    results.push(line);
    process.stdout.write(JSON.stringify(line) + "\n");
  }
  const commit = spawnSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8", windowsHide: true }).stdout?.trim() || "unknown";
  const summary = summarize(results, {
    commit,
    version: JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version,
    node: process.version,
    go: firstLine("go", ["version"]),
    python: firstLine("python3", ["--version"]) ?? firstLine("python", ["--version"]),
    rustc: firstLine("rustc", ["--version"]),
    os: `${platform()} ${release()} ${arch()}`,
    corpus: o.holdout ? "holdout" : "bench/gate-accuracy/corpus.json",
    corpusSha256: corpus.sha256,
    ...(o.only ? { only: o.only } : {}),
  });
  process.stdout.write(JSON.stringify(summary) + "\n");
  if (o.out) {
    mkdirSync(dirname(o.out), { recursive: true });
    writeFileSync(o.out, JSON.stringify(summary, null, 2) + "\n");
  }
  if (o.compare) {
    const problems = compareSummaries(JSON.parse(readFileSync(o.compare, "utf8")), summary);
    for (const p of problems) process.stderr.write(`benchmark:gate compare: ${p}\n`);
    if (problems.length) return 1;
    process.stderr.write("benchmark:gate compare: no regression\n");
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`benchmark:gate: ${e instanceof Error ? e.message : String(e)}\n`);
      process.exitCode = 2;
    },
  );
}
