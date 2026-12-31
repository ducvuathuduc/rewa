#!/usr/bin/env node
// Measures REWA CLI startup, MCP initialize, one small `rewa gate` run, package
// size and production dependency size on this machine. Prints a markdown or JSON
// summary. No dependencies beyond Node 22.
//
//   node scripts/studies/startup-memory.mjs [--runs N] [--json] [--out file]
//                                           [--no-gate] [--no-pack]
//
// Method:
//   - Wall time is measured around a plain spawnSync of `node <entry> ...`
//     (1 warm-up run discarded, then N measured runs).
//   - Peak RSS comes from `process.resourceUsage().maxRSS` written by a tiny
//     preload probe (`node --import probe.mjs ...`) in a separate set of N
//     warm runs. On Windows and Linux maxRSS is in KB; on macOS it is bytes.
//     The probe covers the main process only, not child processes it spawns.
//   - MCP initialize: spawn dist/mcp/rewa-mcp.js, send one JSON-RPC
//     `initialize` line on stdin, measure time to the response line, close
//     stdin, wait for exit, read the probe's maxRSS.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = join(ROOT, "dist", "rewa-cli.js");
const MCP = join(ROOT, "dist", "mcp", "rewa-mcp.js");
const GATE_SOURCE = join(ROOT, "tests", "fixtures", "pairs", "js-ts", "source");
const GATE_PORT = join(ROOT, "tests", "fixtures", "pairs", "js-ts", "port-correct");

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name, fallback) => {
  const i = argv.indexOf(name);
  if (i !== -1 && argv[i + 1] !== undefined) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(name + "="));
  return eq === undefined ? fallback : eq.slice(name.length + 1);
};
const RUNS = Math.max(1, Number.parseInt(opt("--runs", "7"), 10) || 7);
const AS_JSON = flag("--json");
const OUT = opt("--out", undefined);
const SKIP_GATE = flag("--no-gate");
const SKIP_PACK = flag("--no-pack");
const TIMEOUT_MS = 180_000;

if (!existsSync(CLI)) {
  console.error(`missing ${CLI}; run npm run build first`);
  process.exit(1);
}

const workDir = mkdtempSync(join(tmpdir(), "rewa-startup-memory-"));
const probePath = join(workDir, "rss-probe.mjs");
writeFileSync(
  probePath,
  'import { writeFileSync } from "node:fs";\n' +
    'const out = process.env.REWA_RSS_PROBE_OUT;\n' +
    'if (out) process.on("exit", () => { try { writeFileSync(out, JSON.stringify({ maxRSS: process.resourceUsage().maxRSS })); } catch {} });\n',
);
const probeUrl = pathToFileURL(probePath).href;
let probeSeq = 0;

const cleanup = () => rmSync(workDir, { recursive: true, force: true });
process.on("exit", cleanup);

const round = (x, digits = 1) => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};
const rssMB = (raw) => (platform() === "darwin" ? raw / 1048576 : raw / 1024);
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const summarize = (values, digits = 1) => {
  if (values.length === 0) return null;
  return {
    n: values.length,
    median: round(median(values), digits),
    min: round(Math.min(...values), digits),
    max: round(Math.max(...values), digits),
  };
};

function runPlain(nodeArgs, timeout = TIMEOUT_MS) {
  const t0 = performance.now();
  const r = spawnSync(process.execPath, nodeArgs, {
    cwd: ROOT,
    encoding: "utf8",
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  const ms = performance.now() - t0;
  return { ms, status: r.status, signal: r.signal, error: r.error?.message, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function runProbe(nodeArgs, timeout = TIMEOUT_MS) {
  const outPath = join(workDir, `rss-${++probeSeq}.json`);
  const t0 = performance.now();
  const r = spawnSync(process.execPath, ["--import", probeUrl, ...nodeArgs], {
    cwd: ROOT,
    encoding: "utf8",
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, REWA_RSS_PROBE_OUT: outPath },
  });
  const ms = performance.now() - t0;
  let maxRSS = null;
  if (existsSync(outPath)) {
    try {
      maxRSS = JSON.parse(readFileSync(outPath, "utf8")).maxRSS;
    } catch {}
    rmSync(outPath, { force: true });
  }
  return { ms, status: r.status, signal: r.signal, error: r.error?.message, maxRSS };
}

function measureCommand(name, args, expectCodes, note) {
  // Warm-up (discarded), then wall-time runs without the probe.
  const warm = runPlain([CLI, ...args]);
  if (warm.error !== undefined || warm.status === null) {
    return { name, args, note, error: warm.error ?? `signal ${warm.signal}`, n: 0 };
  }
  const wall = [];
  const rss = [];
  const exits = new Set();
  const errors = [];
  for (let i = 0; i < RUNS; i++) {
    const r = runPlain([CLI, ...args]);
    if (r.error !== undefined || r.status === null) errors.push(r.error ?? `signal ${r.signal}`);
    else {
      wall.push(r.ms);
      exits.add(r.status);
    }
  }
  // Warm-up probe run, then RSS runs.
  runProbe([CLI, ...args]);
  for (let i = 0; i < RUNS; i++) {
    const r = runProbe([CLI, ...args]);
    if (r.error !== undefined || r.maxRSS === null) errors.push(r.error ?? "probe produced no maxRSS");
    else rss.push(rssMB(r.maxRSS));
  }
  const unexpected = [...exits].filter((c) => !expectCodes.includes(c));
  return {
    name,
    args,
    ...(note ? { note } : {}),
    exitCodes: [...exits],
    n: wall.length,
    wallMs: summarize(wall),
    peakRssMB: summarize(rss),
    wallValuesMs: wall.map((x) => round(x)),
    peakRssValuesMB: rss.map((x) => round(x)),
    ...(unexpected.length ? { warning: `unexpected exit code(s): ${unexpected.join(", ")}` } : {}),
    ...(errors.length ? { errors } : {}),
  };
}

function measureMcpOnce(probe) {
  return new Promise((resolveRun) => {
    const runsDir = mkdtempSync(join(workDir, "mcp-runs-"));
    const outPath = join(workDir, `mcp-rss-${++probeSeq}.json`);
    const nodeArgs = probe ? ["--import", probeUrl, MCP, "--runs-dir", runsDir] : [MCP, "--runs-dir", runsDir];
    const env = { ...process.env };
    if (probe) env.REWA_RSS_PROBE_OUT = outPath;
    const t0 = performance.now();
    let child;
    try {
      child = spawn(process.execPath, nodeArgs, { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"], env, windowsHide: true });
    } catch (e) {
      rmSync(runsDir, { recursive: true, force: true });
      resolveRun({ error: e.message });
      return;
    }
    let initMs = null;
    let exitCode = null;
    let responseOk = false;
    let error = null;
    let buf = "";
    let stderr = "";
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let maxRSS = null;
      if (probe && existsSync(outPath)) {
        try {
          maxRSS = JSON.parse(readFileSync(outPath, "utf8")).maxRSS;
        } catch {}
        rmSync(outPath, { force: true });
      }
      rmSync(runsDir, { recursive: true, force: true });
      resolveRun({
        initMs,
        exitCode,
        responseOk,
        rssMB: maxRSS === null ? null : rssMB(maxRSS),
        ...(error ? { error, stderr: stderr.slice(0, 400) } : {}),
      });
    };
    const timer = setTimeout(() => {
      error = error ?? `timeout after ${TIMEOUT_MS} ms`;
      try {
        child.kill();
      } catch {}
      finish();
    }, TIMEOUT_MS);
    child.on("error", (e) => {
      error = e.message;
      finish();
    });
    child.stdin.on("error", () => {});
    child.stderr.on("data", (d) => {
      if (stderr.length < 4000) stderr += d.toString();
    });
    child.stdout.on("data", (d) => {
      if (initMs !== null) return;
      buf += d.toString();
      const line = buf.split(/\r?\n/).find((l) => l.trim().length > 0);
      if (line === undefined) return;
      initMs = performance.now() - t0;
      try {
        const msg = JSON.parse(line);
        responseOk = Boolean(msg?.result?.serverInfo?.name);
      } catch {}
      try {
        child.stdin.end();
      } catch {}
    });
    child.on("exit", (code, signal) => {
      exitCode = code;
      if (initMs === null) error = error ?? `exited before initialize (code ${code}, signal ${signal})`;
      finish();
    });
    const request = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "rewa-startup-memory", version: "1.0.0" },
      },
    };
    try {
      child.stdin.write(JSON.stringify(request) + "\n");
    } catch (e) {
      error = e.message;
      finish();
    }
  });
}

async function measureMcp() {
  const warm = await measureMcpOnce(false);
  if (warm.error !== undefined) return { name: "mcp initialize", error: warm.error, stderr: warm.stderr };
  const init = [];
  const rss = [];
  const errors = [];
  let responseOk = true;
  for (let i = 0; i < RUNS; i++) {
    const r = await measureMcpOnce(false);
    if (r.error !== undefined || r.initMs === null) errors.push(r.error ?? "no initialize response");
    else {
      init.push(r.initMs);
      if (!r.responseOk) responseOk = false;
    }
  }
  await measureMcpOnce(true);
  for (let i = 0; i < RUNS; i++) {
    const r = await measureMcpOnce(true);
    if (r.error !== undefined || r.rssMB === null) errors.push(r.error ?? "probe produced no maxRSS");
    else rss.push(r.rssMB);
  }
  return {
    name: "mcp initialize (dist/mcp/rewa-mcp.js)",
    args: ["--runs-dir", "<temp>"],
    note: "wall = spawn to JSON-RPC initialize response; stdin closed after response",
    n: init.length,
    wallMs: summarize(init),
    peakRssMB: summarize(rss),
    wallValuesMs: init.map((x) => round(x)),
    peakRssValuesMB: rss.map((x) => round(x)),
    responseOk,
    ...(errors.length ? { errors } : {}),
  };
}

function measureGate() {
  if (SKIP_GATE) return { name: "gate --unit (js-ts fixture)", skipped: "--no-gate" };
  if (!existsSync(GATE_SOURCE) || !existsSync(GATE_PORT)) {
    return { name: "gate --unit (js-ts fixture)", skipped: "fixture tests/fixtures/pairs/js-ts not found" };
  }
  const args = [
    "gate",
    "--pair",
    "javascript->typescript",
    "--unit",
    "src/pricing.js#lineTotal",
    "--repo",
    GATE_SOURCE,
    "--port-dir",
    GATE_PORT,
    "--runs-dir",
    "<temp>",
    "--approve",
  ];
  const run = (probe) => {
    const runsDir = mkdtempSync(join(workDir, "gate-runs-"));
    const realArgs = args.map((a) => (a === "<temp>" ? runsDir : a));
    const r = probe ? runProbe([CLI, ...realArgs]) : runPlain([CLI, ...realArgs]);
    rmSync(runsDir, { recursive: true, force: true });
    return r;
  };
  const warm = run(false);
  if (warm.error !== undefined || warm.status === null) {
    return { name: "gate --unit (js-ts fixture)", args, error: warm.error ?? `signal ${warm.signal}`, n: 0 };
  }
  const wall = [];
  const rss = [];
  const exits = new Set();
  const errors = [];
  for (let i = 0; i < RUNS; i++) {
    const r = run(false);
    if (r.error !== undefined || r.status === null) errors.push(r.error ?? `signal ${r.signal}`);
    else {
      wall.push(r.ms);
      exits.add(r.status);
    }
  }
  run(true);
  for (let i = 0; i < RUNS; i++) {
    const r = run(true);
    if (r.error !== undefined || r.maxRSS === null) errors.push(r.error ?? "probe produced no maxRSS");
    else rss.push(rssMB(r.maxRSS));
  }
  return {
    name: "gate --unit (js-ts fixture)",
    args,
    note: "fixture tests/fixtures/pairs/js-ts; peak RSS is the CLI process, not child processes",
    exitCodes: [...exits],
    n: wall.length,
    wallMs: summarize(wall),
    peakRssMB: summarize(rss),
    wallValuesMs: wall.map((x) => round(x)),
    peakRssValuesMB: rss.map((x) => round(x)),
    ...(errors.length ? { errors } : {}),
  };
}

function npm(args, timeout = 120_000) {
  const r = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", args, {
    cwd: ROOT,
    encoding: "utf8",
    timeout,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    shell: process.platform === "win32",
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error?.message };
}

function dirBytes(dir) {
  let total = 0;
  let stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(cur, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(p);
      else {
        try {
          total += statSync(p).size;
        } catch {}
      }
    }
  }
  return total;
}

function measurePackage() {
  const out = { name: "package" };
  if (!SKIP_PACK) {
    const pack = npm(["pack", "--dry-run", "--json"]);
    if (pack.status === 0) {
      try {
        const j = JSON.parse(pack.stdout);
        const e = Array.isArray(j) ? j[0] : j;
        out.tarballBytes = e.size;
        out.unpackedBytes = e.unpackedSize;
        out.files = e.entryCount ?? e.files?.length ?? null;
        out.version = e.version;
        out.name = e.name;
      } catch (err) {
        out.packError = `cannot parse npm pack output: ${err.message}`;
      }
    } else {
      out.packError = pack.error ?? `npm pack exited ${pack.status}: ${pack.stderr.slice(0, 300)}`;
    }
    const ls = npm(["ls", "--omit=dev", "--parseable", "--all"], 60_000);
    if (ls.status === 0) {
      const dirs = ls.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((p) => p.length > 0 && p.includes("node_modules"));
      const sizes = dirs
        .map((p) => ({ path: p.replace(/^.*node_modules[\\/]/, ""), bytes: dirBytes(p) }))
        .sort((a, b) => b.bytes - a.bytes);
      out.prodDeps = {
        packages: sizes.length,
        bytes: sizes.reduce((a, b) => a + b.bytes, 0),
        top: sizes.slice(0, 6).map((s) => ({ name: s.path, bytes: s.bytes })),
      };
    } else {
      out.prodDepsError = ls.error ?? `npm ls exited ${ls.status}: ${ls.stderr.slice(0, 300)}`;
    }
    const view = npm(["view", "rewa-agents", "version", "dist.unpackedSize", "dist.fileCount", "dist.size", "--json"], 30_000);
    if (view.status === 0) {
      try {
        out.publishedLatest = JSON.parse(view.stdout);
      } catch {
        out.publishedLatest = null;
      }
    } else {
      out.publishedLatest = null;
      out.publishedError = view.error ?? `npm view exited ${view.status}`;
    }
  }
  return out;
}

const machine = {
  os: `${platform()} ${release()}`,
  arch: arch(),
  cpu: cpus()[0]?.model ?? "unknown",
  cores: cpus().length,
  totalMemoryGB: round(totalmem() / 1073741824, 1),
  node: process.version,
  date: new Date().toISOString(),
};

const commandSpecs = [
  { name: "--version", args: ["--version"], expect: [0] },
  { name: "--help", args: ["--help"], expect: [0] },
  { name: "pairs", args: ["pairs"], expect: [0] },
  { name: "doctor", args: ["doctor"], expect: [0, 3], note: "spawns toolchain probes; exit 3 when a toolchain is missing" },
  { name: "gate --help", args: ["gate", "--help"], expect: [0], note: "loads the engine command module for help" },
  { name: "plan --help", args: ["plan", "--help"], expect: [0], note: "loads the engine command module for help" },
];

const baselinePlain = [];
for (let i = 0; i < RUNS; i++) {
  const r = runPlain(["-e", ""]);
  if (r.error === undefined && r.status === 0) baselinePlain.push(r.ms);
}
const baselineRss = [];
for (let i = 0; i < RUNS; i++) {
  const r = runProbe(["-e", ""]);
  if (r.error === undefined && r.maxRSS !== null) baselineRss.push(rssMB(r.maxRSS));
}

const commands = commandSpecs.map((c) => measureCommand(c.name, c.args, c.expect, c.note));
const mcp = await measureMcp();
const gate = measureGate();
const pkg = measurePackage();

const summary = {
  schema: "rewa.startup-memory/1",
  machine,
  method: {
    runs: RUNS,
    warmup: "1 discarded warm-up per command and per probe set",
    wall: "performance.now() around spawnSync(node, [entry, ...args])",
    rss: "process.resourceUsage().maxRSS via --import preload probe; KB on Windows/Linux, bytes on macOS; main process only",
    mcp: "spawn dist/mcp/rewa-mcp.js, write one JSON-RPC initialize line, time to response line, close stdin",
  },
  nodeBaseline: { wallMs: summarize(baselinePlain), peakRssMB: summarize(baselineRss) },
  commands,
  mcp,
  gate,
  package: pkg,
};

function markdown(s) {
  const ms = (x) => (x === null || x === undefined ? "n/a" : `${x.median} (${x.min}–${x.max})`);
  const lines = [];
  lines.push("# REWA startup and memory");
  lines.push("");
  lines.push(`Machine: ${s.machine.cpu} (${s.machine.cores} cores), ${s.machine.totalMemoryGB} GB RAM, ${s.machine.os} ${s.machine.arch}, Node ${s.machine.node}`);
  lines.push(`Runs: ${s.method.runs} warm runs per command after 1 discarded warm-up (median, min–max).`);
  lines.push("");
  lines.push("| Command | Exit | Wall ms | Peak RSS MB |");
  lines.push("| --- | --- | --- | --- |");
  const row = (r) => {
    const exit = r.error !== undefined ? "error" : (r.exitCodes ?? []).join(",") || (r.responseOk === false ? "bad response" : "0");
    lines.push(`| \`${r.name}\` | ${exit} | ${ms(r.wallMs)} | ${ms(r.peakRssMB)} |`);
  };
  row({ name: "node -e '' (baseline)", exitCodes: [0], wallMs: s.nodeBaseline.wallMs, peakRssMB: s.nodeBaseline.peakRssMB });
  for (const c of s.commands) {
    if (c.error !== undefined) lines.push(`| \`${c.name}\` | error | n/a | n/a |`);
    else row(c);
  }
  if (s.mcp.error !== undefined) lines.push(`| \`${s.mcp.name}\` | error | n/a | n/a |`);
  else row(s.mcp);
  if (s.gate.skipped !== undefined) lines.push(`| \`${s.gate.name}\` | skipped | n/a | n/a |`);
  else if (s.gate.error !== undefined) lines.push(`| \`${s.gate.name}\` | error | n/a | n/a |`);
  else row(s.gate);
  lines.push("");
  const p = s.package;
  if (p.tarballBytes !== undefined) {
    lines.push("## Package");
    lines.push("");
    lines.push(`- Tarball: ${p.tarballBytes} bytes (${round(p.tarballBytes / 1048576, 2)} MiB); unpacked: ${p.unpackedBytes} bytes (${round(p.unpackedBytes / 1048576, 2)} MiB); files: ${p.files}`);
  }
  if (p.prodDeps !== undefined) {
    lines.push(`- Installed production dependencies: ${p.prodDeps.packages} packages, ${round(p.prodDeps.bytes / 1048576, 1)} MiB`);
    lines.push(`- Largest: ${p.prodDeps.top.map((d) => `${d.name} ${round(d.bytes / 1048576, 1)} MiB`).join(", ")}`);
  }
  if (p.publishedLatest) {
    const v = p.publishedLatest;
    lines.push(`- Published latest on npm: ${v.version ?? "?"}, unpacked ${v["dist.unpackedSize"] ?? "?"} bytes, files ${v["dist.fileCount"] ?? "?"}`);
  }
  return lines.join("\n") + "\n";
}

const text = AS_JSON ? JSON.stringify(summary, null, 2) + "\n" : markdown(summary);
if (OUT !== undefined) writeFileSync(OUT, text);
process.stdout.write(text);
