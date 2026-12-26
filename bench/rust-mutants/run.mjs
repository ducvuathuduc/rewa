#!/usr/bin/env node
// Small changes in a right Rust port, one at a time: the gate has to pass the
// port as it is and stop every changed copy.
//
//   node bench/rust-mutants/run.mjs [--parallel <n>] [--out <file>]
//
// original/ is compare-versions 6.1.1 (MIT), port/ a Rust port of it, and
// mutants.json the changed lines that make the port answer differently.

import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const flag = (name, otherwise) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? otherwise : process.argv[i + 1];
};

/** Gates the port with one line replaced, or as it is. */
function gate(mutant) {
  const dir = mkdtempSync(join(tmpdir(), "rewa-mutant-"));
  const port = join(dir, "port");
  cpSync(join(HERE, "port"), port, { recursive: true });
  if (mutant !== undefined) {
    const lib = join(port, "src", "lib.rs");
    const lines = readFileSync(lib, "utf8").split(/\r?\n/);
    if (lines[mutant.line - 1] !== mutant.before) throw new Error(`${mutant.id}: line ${mutant.line} of port/src/lib.rs is another one`);
    lines[mutant.line - 1] = mutant.after;
    writeFileSync(lib, lines.join("\n"));
  }
  return new Promise((done) => {
    const at = Date.now();
    const child = spawn(process.execPath, [join(ROOT, "dist", "rewa-cli.js"), "gate", "--pair", "typescript->rust", "--repo", join(HERE, "original"), "--port-dir", port, "--approve", "--json"], { cwd: dir, windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.resume();
    child.on("close", (exit) => {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      const units = exit === 0 || exit === 1 ? (JSON.parse(out).units ?? []) : [];
      done({ exit, seconds: Math.round((Date.now() - at) / 100) / 10, matched: units.filter((u) => u.verdict === "parity").length, differs: units.filter((u) => u.verdict !== "parity").map((u) => u.api), ...(exit === 0 || exit === 1 ? {} : { error: out.slice(-500) }) });
    });
  });
}

const right = await gate();
console.log(`port as it is: exit ${right.exit}, ${right.matched} functions match, ${right.seconds} s`);
const mutants = JSON.parse(readFileSync(join(HERE, "mutants.json"), "utf8"));
const rows = [];
const queue = [...mutants];
await Promise.all(
  Array.from({ length: Number(flag("parallel", "4")) }, async () => {
    for (let m = queue.shift(); m !== undefined; m = queue.shift()) {
      const r = await gate(m);
      rows.push({ id: m.id, change: m.change, line: m.line, stopped: r.exit === 1, ...r });
      console.log(`${m.id} line ${m.line} ${m.change}: ${r.exit === 1 ? `stopped, ${r.differs.join(", ") || "does not build"}` : r.exit === 0 ? "PASSED" : `no answer, exit ${r.exit}`}`);
    }
  }),
);
rows.sort((a, b) => a.id.localeCompare(b.id));
const summary = { rightPortPassed: right.exit === 0, mutants: rows.length, stopped: rows.filter((r) => r.stopped).length, passed: rows.filter((r) => r.exit === 0).length, undecided: rows.filter((r) => r.exit !== 0 && r.exit !== 1).length };
console.log(JSON.stringify(summary));
const out = flag("out");
if (out !== undefined) writeFileSync(out, `${JSON.stringify({ schema: "rewa.bench.rust-mutants/1", rewa: JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version, system: `${process.platform} ${release()}`, node: process.version, summary, right, mutants: rows }, null, 2)}\n`);
process.exitCode = summary.rightPortPassed && summary.stopped === summary.mutants ? 0 : 1;
