#!/usr/bin/env node
// Every language pair, two ports each: the sample library as it is (right) and
// with one planted mistake in each of its nine functions (wrong). The gate has
// to pass the first and name every function of the second.
//
//   node bench/language-matrix/run.mjs [--from <language,...>] [--to <language,...>] [--parallel <n>] [--out <file>]
//
// Languages without a toolchain on this computer show up as stopped gates: name the ones you have.

import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WRONG } from "./mistakes.mjs";

export const SCHEMA = "rewa.bench.languages/1";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(ROOT, "dist", "rewa-cli.js");
const SAMPLES = join(ROOT, "tests", "fixtures", "kits");
export const LANGUAGES = readdirSync(SAMPLES).filter((d) => statSync(join(SAMPLES, d)).isDirectory());

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : [join(dir, f.name)]));

/** Copies the library of a language to `to` and plants its mistakes. */
export function plant(language, to) {
  cpSync(join(SAMPLES, language), to, { recursive: true });
  for (const [name, [right, wrong]] of Object.entries(WRONG[language])) {
    const found = files(to).filter((f) => !/[\\/]tests?[\\/]/.test(f)).map((f) => [f, readFileSync(f, "utf8")]).filter(([, text]) => text.replaceAll("\r\n", "\n").split(right).length === 2);
    if (found.length !== 1) throw new Error(`${language}: the text for ${name} occurs in ${found.length} files, not once in one`);
    const [file, text] = found[0];
    writeFileSync(file, text.replaceAll("\r\n", "\n").replace(right, () => wrong));
  }
}

/** Results are public: no folder or account name of the computer that ran them. */
const PRIVATE = [[ROOT, "<rewa>"], [tmpdir(), "<temp>"], [homedir(), "<home>"]].flatMap(([dir, name]) => [dir.replaceAll("\\", "\\\\"), dir, dir.replaceAll("\\", "/")].map((form) => [form, name]));
const tidy = (text) => PRIVATE.reduce((t, [dir, name]) => t.replaceAll(dir, name), text);

/** Gates one port; `want` tells what each function should get. */
export function gate(pair, repo, port) {
  return new Promise((done) => {
    const cwd = mkdtempSync(join(tmpdir(), "rewa-matrix-"));
    const at = Date.now();
    const child = spawn(process.execPath, [CLI, "gate", "--pair", pair, "--repo", repo, "--port-dir", port, "--approve", "--json"], { cwd, windowsHide: true });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (exit) => {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      let r;
      out = tidy(out);
      err = tidy(err);
      try {
        r = JSON.parse(out);
      } catch {
        r = { units: [], notChecked: [], reason: (err || out).slice(0, 600) };
      }
      done({
        exit,
        seconds: Math.round((Date.now() - at) / 100) / 10,
        cases: r.units.reduce((n, u) => n + u.cases, 0),
        match: r.units.filter((u) => u.verdict === "parity").map((u) => u.api),
        differ: r.units.filter((u) => u.verdict !== "parity").map((u) => u.api),
        notChecked: r.notChecked.map((n) => n.api),
        ...(r.reason || r.build ? { stopped: String(r.reason ?? r.build).slice(0, 600) } : {}),
        why: r.units.filter((u) => u.verdict !== "parity").map((u) => `${u.api}: ${JSON.stringify(u.examples?.[0] ?? u.reason ?? "").slice(0, 300)}`),
      });
    });
  });
}

async function main() {
  const arg = (name, fallback) => (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : fallback);
  const pick = (name) => arg(name, LANGUAGES.join(",")).split(",");
  const jobs = pick("from").flatMap((source) => pick("to").filter((target) => target !== source).flatMap((target) => [false, true].map((wrong) => ({ source, target, wrong }))));
  const rows = [];
  const work = mkdtempSync(join(tmpdir(), "rewa-matrix-ports-"));
  for (const language of pick("to")) plant(language, join(work, language));
  const queue = [...jobs];
  const started = Date.now();
  await Promise.all(Array.from({ length: Number(arg("parallel", "3")) }, async () => {
    for (let j = queue.shift(); j !== undefined; j = queue.shift()) {
      const r = await gate(`${j.source}->${j.target}`, join(SAMPLES, j.source), j.wrong ? join(work, j.target) : join(SAMPLES, j.target));
      const functions = r.match.length + r.differ.length + r.notChecked.length;
      const good = j.wrong ? r.exit === 1 && r.differ.length === 9 : r.exit === 0 && r.match.length === 9;
      rows.push({ pair: `${j.source}->${j.target}`, port: j.wrong ? "wrong" : "right", asExpected: good, functions, ...r, ...(good ? { why: undefined } : {}) });
      console.log(`${good ? "ok  " : "MISS"} ${`${j.source}->${j.target}`.padEnd(24)} ${j.wrong ? "wrong" : "right"} port   ${r.match.length} match, ${r.differ.length} differ, ${r.notChecked.length} not checked   ${r.cases} cases   ${r.seconds} s`);
      if (!good) console.log(`     ${[...(r.stopped ? [r.stopped] : []), ...(j.wrong ? [`passed: ${r.match.join(", ")}`] : r.why)].join("\n     ")}`);
    }
  }));
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  rows.sort((a, b) => a.pair.localeCompare(b.pair) || a.port.localeCompare(b.port));
  const right = rows.filter((r) => r.port === "right");
  const wrong = rows.filter((r) => r.port === "wrong");
  const sum = (of, get) => of.reduce((n, r) => n + get(r), 0);
  const times = rows.map((r) => r.seconds).sort((a, b) => a - b);
  const summary = {
    schema: SCHEMA,
    version: JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version,
    platform: `${process.platform} ${release()} ${process.arch}`,
    node: process.version,
    pairs: right.length,
    right: { ports: right.length, passed: right.filter((r) => r.exit === 0).length, functions: sum(right, (r) => r.functions), match: sum(right, (r) => r.match.length) },
    wrong: { ports: wrong.length, passed: wrong.filter((r) => r.exit === 0).length, functions: sum(wrong, (r) => r.functions), caught: sum(wrong, (r) => r.differ.length), missed: sum(wrong, (r) => r.match.length) },
    cases: sum(rows, (r) => r.cases),
    secondsPerGate: { median: times[Math.floor(times.length / 2)], max: times.at(-1) },
    seconds: Math.round((Date.now() - started) / 1000),
    rows,
  };
  if (arg("out")) writeFileSync(arg("out"), `${JSON.stringify(summary, null, 1)}\n`);
  console.log(JSON.stringify({ ...summary, rows: undefined }));
  process.exitCode = rows.every((r) => r.asExpected) ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
