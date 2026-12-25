#!/usr/bin/env node
// Release provenance check. Prints one JSON summary; exit 0 only when every step passes.
//
//   node scripts/release-check.mjs          full check (needs npm, git and Go; uses the npm cache)
//   node scripts/release-check.mjs --quick  steps 1 and 3 on the working tree (prepublishOnly)
//
// 1. The working tree is clean: what is packed is what is committed.
// 2. Two fresh clones of HEAD build and pack to byte-identical tarballs.
// 3. Every packed dist/**/*.js comes from a tracked src/**/*.ts, and no packed
//    text file contains a CR byte (the build must not depend on core.autocrlf).
// 4. The packed tarball, installed into an empty directory whose path holds a
//    space and non-ASCII characters, runs --version, pairs, doctor and the demo
//    through its installed bin shim, then the regression scenarios of
//    0.2.0-beta.3 through its own CLI.
//
// The packed tarball stays under TARBALL_BUDGET bytes, and no packed path holds
// ".agents" nor any packed file a user profile path or the owner's account name.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const quick = process.argv.includes("--quick");
const keep = process.argv.includes("--keep");
const win = process.platform === "win32";
const npm = win ? "npm.cmd" : "npm";
const summary = { schema: "rewa.release-check/1", mode: quick ? "quick" : "full", steps: {}, ok: false };

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, shell: win && cmd.endsWith(".cmd"), maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.status !== 0 && !opts.allowFail) {
    throw new Error(`${cmd} ${args.join(" ")} exited ${r.status}: ${(r.stderr || r.stdout || r.error?.message || "").slice(-1500)}`);
  }
  return r;
}
const git = (args, cwd = repo) => sh("git", ["-C", cwd, ...args]).stdout.trim();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
function step(name, fn) {
  try {
    summary.steps[name] = { ok: true, ...fn() };
  } catch (e) {
    summary.steps[name] = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return summary.steps[name].ok;
}
function finish() {
  summary.ok = Object.values(summary.steps).every((s) => s.ok);
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
  process.exit(summary.ok ? 0 : 1);
}

/** Files of a .tgz as [path, bytes]. */
function untar(tgz) {
  const data = gunzipSync(tgz);
  const files = [];
  for (let at = 0; at + 512 <= data.length; ) {
    const header = data.subarray(at, at + 512);
    if (header.every((b) => b === 0)) break;
    const field = (from, len) => header.subarray(from, from + len).toString("utf8").replace(/\0.*$/s, "");
    const size = parseInt(field(124, 12).trim() || "0", 8);
    const prefix = field(345, 155);
    const name = (prefix ? prefix + "/" : "") + field(0, 100);
    const type = String.fromCharCode(header[156] || 48);
    if (type === "0") files.push([name, data.subarray(at + 512, at + 512 + size)]);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

// Paths packed byte-for-byte on purpose (.gitattributes -text): digest-bound inputs.
const BINARY_PREFIXES = ["review/", "examples/", "bench/upstream-compare/rust-hh/target/"];
const TEXT = /\.(?:[cm]?js|ts|md|json|tmpl|go|py|rs|toml|txt|ya?ml|svg|html|css|sh|ps1|mod)$/i;
const TARBALL_BUDGET = 2 * 1024 * 1024;
// User profile paths and the owner's account name (assembled so this file does not contain it).
const LOCAL_PATHS = [/[A-Za-z]:\\{1,2}Users\\{1,2}/i, /\/Users\/[A-Za-z0-9._-]+\//, new RegExp(["die", "ut"].join(""), "i")];

function inspect(files) {
  const tracked = new Set(git(["ls-files", "src"]).split(/\r?\n/).filter(Boolean));
  const orphans = [];
  const withCr = [];
  const local = [];
  for (const [name, bytes] of files) {
    const path = name.replace(/^package\//, "");
    const m = /^dist\/(.+)\.js$/.exec(path);
    if (m && !tracked.has("src/" + m[1] + ".ts")) orphans.push(path);
    if (TEXT.test(path) && !BINARY_PREFIXES.some((p) => path.startsWith(p)) && bytes.includes(13)) withCr.push(path);
    const text = bytes.toString("latin1");
    if (path.includes(".agents") || LOCAL_PATHS.some((re) => re.test(text))) local.push(path);
  }
  if (orphans.length) throw new Error("dist files without tracked source: " + orphans.slice(0, 10).join(", "));
  if (withCr.length) throw new Error("packed text files with CR bytes: " + withCr.slice(0, 10).join(", "));
  if (local.length) throw new Error("packed files with .agents or a local path: " + local.slice(0, 10).join(", "));
  return { files: files.length, dist: files.filter(([n]) => /^package\/dist\//.test(n)).length };
}

const head = git(["rev-parse", "HEAD"]);
summary.commit = head;
const clean = step("clean-tree", () => {
  const status = git(["status", "--porcelain"]);
  if (status) throw new Error("working tree has changes:\n" + status.split("\n").slice(0, 10).join("\n"));
  return {};
});

if (quick) {
  step("packed-files", () => {
    const out = sh(npm, ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: repo }).stdout;
    const list = JSON.parse(out.slice(out.indexOf("[")))[0].files.map((f) => f.path);
    return inspect(list.map((p) => ["package/" + p, readFileSync(join(repo, p))]));
  });
  finish();
}
if (!clean) finish();

const work = mkdtempSync(join(tmpdir(), "rewa-release-"));
summary.work = keep ? work : undefined;
const tarballs = {};
for (const side of ["a", "b"]) {
  step("build-" + side, () => {
    const dir = join(work, side);
    git(["clone", "--quiet", "--no-local", "--no-checkout", repo, dir], work);
    git(["checkout", "--quiet", "--detach", head], dir);
    sh(npm, ["ci", "--prefer-offline", "--no-audit", "--no-fund", "--ignore-scripts"], { cwd: dir });
    sh(npm, ["run", "build"], { cwd: dir });
    mkdirSync(join(work, "packs-" + side));
    const out = sh(npm, ["pack", "--json", "--ignore-scripts", "--pack-destination", join(work, "packs-" + side)], { cwd: dir, allowFail: false, env: { ...process.env } });
    const name = JSON.parse(out.stdout.slice(out.stdout.indexOf("[")))[0].filename;
    const file = join(work, "packs-" + side, name);
    tarballs[side] = file;
    const bytes = readFileSync(file);
    return { tarball: name, bytes: bytes.length, sha256: sha256(bytes) };
  });
}
step("reproducible", () => {
  const a = summary.steps["build-a"], b = summary.steps["build-b"];
  if (!a?.ok || !b?.ok) throw new Error("a build failed");
  if (a.sha256 !== b.sha256) throw new Error(`tarballs differ: ${a.sha256} vs ${b.sha256}`);
  if (a.bytes >= TARBALL_BUDGET) throw new Error(`tarball is ${a.bytes} bytes, budget ${TARBALL_BUDGET}`);
  return { sha256: a.sha256, bytes: a.bytes, budget: TARBALL_BUDGET };
});
if (tarballs.a) step("packed-files", () => inspect(untar(readFileSync(tarballs.a))));

// ---- 4. the installed tarball -----------------------------------------------
// A space and non-ASCII characters in the install path catch shim quoting,
// path joins and spawn-with-shell bugs.
const app = join(work, "rewa pack Đức");
let cli;
const npx = (args) => sh(win ? "npx.cmd" : "npx", ["--no-install", "rewa-agents", ...args], { cwd: app, allowFail: true, timeout: 600000 });
if (tarballs.a) {
  step("install", () => {
    mkdirSync(app);
    writeFileSync(join(app, "package.json"), '{"name":"rewa-release-check","version":"1.0.0","private":true}\n');
    sh(npm, ["install", "--prefer-offline", "--no-audit", "--no-fund", tarballs.a], { cwd: app });
    cli = join(app, "node_modules", "rewa-agents", "dist", "rewa-cli.js");
    return { path: app, version: JSON.parse(readFileSync(join(app, "node_modules", "rewa-agents", "package.json"), "utf8")).version };
  });
}
const rewa = (args, cwd = app) => sh(process.execPath, [cli, ...args], { cwd, allowFail: true });
const put = (root, files) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
};

if (cli) {
  const scene = join(app, "scenarios");
  mkdirSync(scene);
  step("shim", () => {
    const version = npx(["--version"]);
    const want = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version;
    if (version.status !== 0 || !version.stdout.includes(want)) throw new Error("--version exited " + version.status + ": " + (version.stdout + version.stderr).slice(-400));
    const pairs = npx(["pairs"]);
    if (pairs.status !== 0) throw new Error("pairs exited " + pairs.status + ": " + (pairs.stdout + pairs.stderr).slice(-400));
    // doctor exits 5 when an optional toolchain or agent is missing on this machine.
    const doctor = npx(["doctor"]);
    if (doctor.status !== 0 && doctor.status !== 5) throw new Error("doctor exited " + doctor.status + ": " + (doctor.stdout + doctor.stderr).slice(-400));
    return { version: version.stdout.trim(), pairs: pairs.status, doctor: doctor.status };
  });

  step("demo", () => {
    const r = npx(["demo"]);
    if (r.status !== 0) throw new Error("demo exited " + r.status + ": " + (r.stdout + r.stderr).slice(-800));
    return { exit: 0 };
  });

  step("bug1-exact-numbers", () => {
    const root = join(scene, "pkg-num");
    put(root, {
      "package.json": '{"name":"num","exports":"./src/index.ts"}',
      "src/index.ts": "export function big(): number { return 2 ** 53; }\nexport function one(): number { return 1; }\nexport function tiny(): number { return 0; }\n",
      "expected.jsonl": '{"api":"big","id":"1","value":9007199254740992}\n{"api":"one","id":"2","value":1}\n{"api":"tiny","id":"3","value":0}\n',
      "actual.jsonl": '{"api":"big","id":"1","value":9007199254740993}\n{"api":"one","id":"2","value":1.0000000000000001}\n{"api":"tiny","id":"3","value":1e-400}\n',
      "unrep.jsonl": '{"api":"big","id":"1","value":9007199254740993}\n{"api":"one","id":"2","value":1}\n{"api":"tiny","id":"3","value":0}\n',
      "unrep-actual.jsonl": '{"api":"big","id":"1","value":9007199254740993}\n{"api":"one","id":"2","value":1}\n{"api":"tiny","id":"3","value":0}\n',
    });
    const differ = rewa(["repo", "--repo", root, "--expected", join(root, "expected.jsonl"), "--actual", join(root, "actual.jsonl")]);
    const refused = rewa(["repo", "--repo", root, "--expected", join(root, "unrep.jsonl"), "--actual", join(root, "unrep-actual.jsonl")]);
    const d = JSON.parse(differ.stdout);
    if (differ.status !== 1 || d.matched || d.differences.length !== 3) throw new Error("differing numbers matched: " + differ.stdout.slice(0, 400));
    if (refused.status !== 3) throw new Error("unrepresentable source value not refused: " + refused.stdout.slice(0, 400));
    return { differ: differ.status, refused: refused.status };
  });

  const js = join(scene, "js-src");
  put(js, {
    "package.json": '{"name":"jssrc","version":"1.0.0","type":"module"}',
    "src/alias.js": "/**\n * @param {number} x\n * @returns {number}\n */\nfunction inc(x) {\n  return x + 1;\n}\nexport { inc as plusOne };\nexport default inc;\n",
    "src/api.js": "/**\n * @param {number} a\n * @param {number} b\n * @returns {number}\n */\nexport function add(a, b) {\n  return a + b;\n}\n",
    "src/arr.js": "/**\n * @param {number} n\n * @returns {Array<number | undefined>}\n */\nexport function holes(n) {\n  const k = Math.min(Math.max(Math.trunc(n) || 0, 0), 5);\n  const a = new Array(k);\n  if (k > 1) a[1] = 1;\n  return a;\n}\n",
  });
  put(scene, {
    "ts-alias/src/alias.ts": "function inc(x: number): number {\n  return x + 1;\n}\nexport { inc as plusOne };\nexport default inc;\n",
    "ts-unexported/src/api.ts": "function add(a: number, b: number): number {\n  return a + b;\n}\nexport const unused = 0;\n",
    "ts-holes-undefined/src/arr.ts": "export function holes(n: number): Array<number | undefined> {\n  const k = Math.min(Math.max(Math.trunc(n) || 0, 0), 5);\n  const a: Array<number | undefined> = [];\n  for (let i = 0; i < k; i++) a.push(i === 1 ? 1 : undefined);\n  return a;\n}\n",
  });
  for (const a of [["init", "-q"], ["add", "-A"], ["-c", "user.name=rewa", "-c", "user.email=rewa@example.test", "commit", "-q", "-m", "fixture"]]) sh("git", ["-C", js, ...a]);
  const pair = "javascript->typescript";
  const record = (unit) => {
    const r = rewa(["record", "--pair", pair, "--unit", unit, "--repo", js, "--runs-dir", join(scene, "runs"), "--budget", "12", "--approve"]);
    const trace = /trace: (.+\.trace)/.exec(r.stdout + r.stderr)?.[1]?.trim();
    if (r.status !== 0 || !trace) throw new Error("record " + unit + " exited " + r.status + ": " + (r.stdout + r.stderr).slice(-400));
    return trace;
  };
  const check = (unit, trace, candidate) => {
    const r = rewa(["check", "--pair", pair, "--unit", unit, "--repo", js, "--trace", trace, "--candidate", join(scene, candidate), "--runs-dir", join(scene, "check-runs"), "--json"]);
    return { exit: r.status, status: JSON.parse(r.stdout).status };
  };
  step("bug3-array-holes", () => {
    const c = check("src/arr.js#holes", record("src/arr.js#holes"), "ts-holes-undefined");
    if (c.status !== "failed") throw new Error("hole filled with undefined passed: " + JSON.stringify(c));
    return c;
  });
  step("bug6-alias-export", () => {
    const c = check("src/alias.js#plusOne", record("src/alias.js#plusOne"), "ts-alias");
    if (c.status !== "passed") throw new Error("aliased export not checked: " + JSON.stringify(c));
    return c;
  });
  step("bug7-removed-export", () => {
    const c = check("src/api.js#add", record("src/api.js#add"), "ts-unexported");
    if (c.status !== "failed") throw new Error("candidate without the export passed: " + JSON.stringify(c));
    return c;
  });
  step("bug2-repair-guard", () => {
    const escape = (extra) => 'package port\n\nimport "strings"\n\nvar htmlEscapes = strings.NewReplacer(\n\t"&", "&amp;",\n\t"<", "&lt;",\n\t">", "&gt;",\n\t`"`, "&quot;",\n' +
      extra + ')\n\nfunc Escape(value string) string {\n\treturn htmlEscapes.Replace(value)\n}\n';
    put(scene, { "guard-a/escape.go": escape('\t"\'", "&#x27;",\n'), "guard-b/escape.go": escape('\t"\'", "&#39;",\n\t"`", "&#96;",\n') });
    const store = join(scene, "guard-store");
    const a = rewa(["guard", "accept", join(scene, "guard-a"), "--suite", "escape", "--store", store]);
    const b = rewa(["guard", "accept", join(scene, "guard-b"), "--suite", "escape", "--store", store]);
    if (a.status !== 0) throw new Error("baseline not accepted: " + (a.stdout + a.stderr).slice(-400));
    const out = JSON.parse(b.stdout);
    if (b.status !== 1 || out.accepted || !out.broken?.count) throw new Error("repair that broke a passing case was accepted: " + b.stdout.slice(0, 400));
    return { broken: out.broken.count, stdoutBytes: Buffer.byteLength(b.stdout) };
  });
}

if (!keep) rmSync(work, { recursive: true, force: true, maxRetries: 3 });
finish();
