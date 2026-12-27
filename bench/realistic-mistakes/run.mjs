// Realistic mistakes: gives every port of the set to `rewa gate`, one command
// for each, and counts the wrong ports that pass and the right ones that do
// not. No model takes part.
//
//   node bench/realistic-mistakes/run.mjs [--target rust|go] [--only <id>[/<port>],...] [--seed <n>] [--jobs <n>] [--out <file>]
//
// The labels do not come from REWA: `check/rust-check.mjs` and
// `check/go-check.mjs` call each port and its original on inputs chosen by hand.

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const CLI = resolve(HERE, "..", "..", "dist", "rewa-cli.js");
const MANIFEST = {
  rust: ["Cargo.toml", '[package]\nname = "port"\nversion = "0.1.0"\nedition = "2024"\n', "src/lib.rs"],
  go: ["go.mod", "module port\n\ngo 1.24\n", "port.go"],
};

const options = { jobs: "4" };
for (let i = 2; i < process.argv.length; i += 2) options[process.argv[i].replace(/^--/, "")] = process.argv[i + 1];
const wanted = options.only?.split(",");
const ports = Object.keys(MANIFEST).filter((t) => options.target === undefined || options.target === t).flatMap((target) =>
  readdirSync(join(HERE, "ports", target)).flatMap((id) => readdirSync(join(HERE, "ports", target, id)).map((file) => ({ target, id, file, port: file.replace(/\.\w+$/, "") }))),
).filter((p) => wanted === undefined || wanted.some((w) => w === p.id || w === `${p.id}/${p.port}`));

const run = (args, cwd) => new Promise((done) => {
  let out = "";
  const child = spawn(process.execPath, [CLI, ...args], { cwd, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  child.stdout.setEncoding("utf8").on("data", (text) => (out += text));
  child.on("close", (code) => done({ code, out }));
});

async function judge({ target, id, file, port }) {
  const work = mkdtempSync(join(tmpdir(), "rewa-realistic-"));
  const [name, text, place] = MANIFEST[target];
  cpSync(join(HERE, "originals", id), work, { recursive: true });
  mkdirSync(join(work, "port", "src"), { recursive: true });
  writeFileSync(join(work, "port", name), text);
  cpSync(join(HERE, "ports", target, id, file), join(work, "port", place));
  const started = Date.now();
  const { code, out } = await run(["gate", "--port-dir", "port", "--approve", "--json", ...(options.seed === undefined ? [] : ["--seed", options.seed])], work);
  const seconds = (Date.now() - started) / 1000;
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const right = port === "right";
  const said = { 0: "passed", 1: "failed" }[code] ?? "not decided";
  const unit = code === 1 ? (JSON.parse(out).units ?? []).find((u) => u.examples !== undefined) : undefined;
  const row = { target, id, port, right, said, ok: said === (right ? "passed" : "failed"), seconds: Number(seconds.toFixed(1)), ...(unit === undefined ? {} : { example: unit.examples[0] }) };
  console.log(JSON.stringify(row));
  return row;
}

const queue = [...ports];
const rows = [];
await Promise.all(Array.from({ length: Number(options.jobs) }, async () => {
  for (let p = queue.shift(); p !== undefined; p = queue.shift()) rows.push(await judge(p));
}));
rows.sort((a, b) => (`${a.target}/${a.id}/${a.port}` < `${b.target}/${b.id}/${b.port}` ? -1 : 1));
const count = (right, said) => rows.filter((r) => r.right === right && r.said === said).length;
const times = rows.map((r) => r.seconds).sort((a, b) => a - b);
const summary = {
  schema: "rewa.bench.realistic/1",
  version: JSON.parse(readFileSync(resolve(HERE, "..", "..", "package.json"), "utf8")).version,
  wrong: { ports: rows.filter((r) => !r.right).length, stopped: count(false, "failed"), passed: count(false, "passed"), notDecided: count(false, "not decided") },
  right: { ports: rows.filter((r) => r.right).length, passed: count(true, "passed"), refused: count(true, "failed"), notDecided: count(true, "not decided") },
  medianSeconds: times[Math.floor(times.length / 2)] ?? 0,
};
console.log(JSON.stringify(summary));
if (options.out !== undefined) writeFileSync(options.out, `${JSON.stringify({ ...summary, rows }, null, 1)}\n`);
process.exitCode = summary.wrong.passed + summary.right.refused > 0 ? 1 : 0;
