import { parser } from "@lezer/rust";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { removeTemp } from "../../temp.js";
import { currentKeyValues } from "../../config.js";
import type { CanonicalTag } from "../../engine/canonical.js";
import { BATCH_STDOUT_BYTES, childEnv, mayStartAgain, runChild, timeoutObservation } from "../../engine/child-runner.js";
import { STDOUT_CAP_BYTES, stdoutLimitReason } from "../../engine/harness-protocol.js";
import type { Case, CanonicalType, UnitSignature } from "../../engine/types.js";
import type { CaseEnv, CaseResult, TargetAdapter, ToolchainReq } from "../types.js";
import { decodeRustResult, encodeRustArg } from "./rust-wire.js";

const template = new URL("../../../harness/rust/runner.rs.tmpl", import.meta.url);
const buildVars = ["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "SYSTEMDRIVE", "TEMP", "TMP", "TMPDIR",
  "LOCALAPPDATA", "APPDATA", "RUSTUP_HOME", "RUSTUP_TOOLCHAIN", "CARGO_HOME", "LIB", "LIBPATH", "INCLUDE", "SDKROOT"];

export function rustToolchain(): ToolchainReq {
  return {
    adapter: "target", name: "rustc", versionQuery: { command: "rustc", args: ["--version"] },
    installHint: "Put a local Rust toolchain with rustc and a working native linker on PATH.",
    envVars: [...buildVars, "RUSTUP_AUTO_INSTALL"],
    probe: linksHere,
  };
}

/**
 * Why rustc cannot link here, after a look at the other installed toolchains:
 * the default one of Windows needs a linker from Microsoft, and the GNU one
 * brings its own. One that links is used from then on.
 */
async function linksHere(): Promise<string | undefined> {
  const problem = await rustLinkProbe();
  const other = problem === undefined ? undefined : linkingToolchain(process.env);
  if (other === undefined) return problem;
  process.env.RUSTUP_TOOLCHAIN = other;
  linkProbe = Promise.resolve(undefined);
  return undefined;
}

/** The first other toolchain of `rustup toolchain list` that compiles and links a program. */
export function linkingToolchain(env: NodeJS.ProcessEnv): string | undefined {
  const quiet = { ...env, RUSTUP_AUTO_INSTALL: "0" };
  const list = spawnSync("rustup", ["toolchain", "list"], { env: quiet, encoding: "utf8", timeout: 10000, windowsHide: true });
  if (list.status !== 0) return undefined;
  const others = list.stdout.split(/\r?\n/).filter((l) => l.trim() !== "" && !/\((?:.*\b)?active\b/.test(l)).map((l) => l.trim().split(/\s/)[0]!);
  const dir = mkdtempSync(join(tmpdir(), "rewa-rust-probe-"));
  try {
    writeFileSync(join(dir, "probe.rs"), "fn main() {}\n");
    return others.slice(0, 4).find((name) =>
      spawnSync("rustc", ["--edition=2021", "probe.rs", "-o", `probe-${others.indexOf(name)}.exe`], { cwd: dir, env: { ...quiet, RUSTUP_TOOLCHAIN: name }, timeout: 60000, windowsHide: true }).status === 0);
  } finally {
    removeTemp(dir);
  }
}

let linkProbe: Promise<string | undefined> | undefined;

/**
 * Compiles and links `fn main(){}` once per process. rustc answers
 * `--version` on machines without a native linker, and a port built there
 * would otherwise fail as a candidate build error.
 */
export function rustLinkProbe(): Promise<string | undefined> {
  linkProbe ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "rewa-rust-probe-"));
    try {
      writeFileSync(join(dir, "probe.rs"), "fn main() {}\n");
      const exe = join(dir, process.platform === "win32" ? "probe.exe" : "probe");
      const run = await runChild({ command: "rustc", cwd: dir, args: ["--edition=2021", "probe.rs", "-o", exe] }, {
        stdin: "", timeoutMs: 90_000,
        env: childEnv({ toolchainVars: buildVars, vars: { RUSTUP_AUTO_INSTALL: "0" }, keyValues: currentKeyValues() }),
      });
      if (run.kind === "spawn error") return run.message;
      if (run.kind !== "exited") return `rustc ${run.kind}`;
      if (run.code === 0 && existsSync(exe)) return undefined;
      const tail = run.stderr.trim().split(/\r?\n/).filter(l => /linker|link\.exe|cc|error/i.test(l)).slice(0, 2).join(" ");
      return `rustc cannot link a program (${tail.slice(0, 300) || "exit " + run.code}); install the MSVC C++ build tools or select a GNU toolchain`;
    } finally {
      removeTemp(dir);
    }
  })();
  return linkProbe;
}

export const rustTypes: Readonly<Partial<Record<CanonicalTag, string>>> = {
  float: "f64", int: "i64", bool: "bool", str: "String", bytes: "Vec<u8>", list: "Vec<T>",
};

export const snakeCase = (name: string): string =>
  name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

export function rustType(t: CanonicalType): string {
  if (t.t === "list") return `Vec<${rustType(t.of)}>`;
  const type = t.t === "union" ? undefined : rustTypes[t.t];
  if (type) return type;
  throw new Error(`unsupported Rust type: ${t.t}`);
}

export function validateRustSignature(sig: UnitSignature): void {
  if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(sig.unit.symbol)) throw new Error("unsupported Rust symbol");
  if (sig.omitted?.length || sig.params.some(p => p.mutable)) throw new Error("unsupported omitted or mutable Rust parameter");
  for (const p of sig.params) rustType(p.type);
  rustType(sig.returns);
}

/** Top-level `pub fn` items by name, with which parameters are references. */
function publicFunctions(code: string): Map<string, boolean[]> {
  const functions = new Map<string, boolean[]>();
  for (const fn of parser.parse(code).topNode.getChildren("FunctionItem")) {
    const id = fn.getChild("BoundIdentifier");
    const vis = fn.getChild("Vis");
    if (!id || !vis || code.slice(vis.from, vis.to) !== "pub") continue;
    const params = fn.getChild("ParamList")?.getChildren("Parameter") ?? [];
    functions.set(code.slice(id.from, id.to), params.map(p => !!p.getChild("ReferenceType")));
  }
  return functions;
}

// Only top-level public functions. rustc checks visibility, arity and types on the actual call.
// The Rattle target (./rattle.ts) passes its own runner template; the call it fills in is the same.
// `code` is one file, or the crate root followed by its modules (a root may re-export a module's function).
export function rustRunner(code: string | readonly string[], sig: UnitSignature, tmpl: URL = template): string {
  validateRustSignature(sig);
  const name = sig.unit.symbol;
  const snake = snakeCase(name);
  const files = (typeof code === "string" ? [code] : code).map(publicFunctions);
  const symbol = files.some(f => f.has(name)) ? name : snake;
  const refs = files.find(f => f.has(symbol))?.get(symbol);
  if (!refs) throw new Error(`no public Rust function for ${name} (also tried ${snake})`);
  const args = sig.params.map((p, i) => `${refs[i] ? "&" : ""}<${rustType(p.type)} as Wire>::read(&mut lines)`);
  const call = `let result: Result<${rustType(sig.returns)}, DomainError> = Outcome::outcome(port::${symbol}(${args.join(", ")}));`;
  return readFileSync(tmpl, "utf8").replace("{{CALL}}", call);
}

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;

/**
 * The Rust files of a port directory: a standalone `port.rs`, or the library of
 * a Cargo package (`src/lib.rs` and its modules, not `src/main.rs` or
 * `src/bin/`). Paths are relative to the directory, the root file first.
 */
export function rustSources(root: string): { crate: boolean; files: string[] } {
  const isFile = (p: string) => lstatSync(join(root, p), { throwIfNoEntry: false })?.isFile() === true;
  const cargo = isFile("Cargo.toml");
  if (isFile("port.rs")) {
    if (cargo) throw new Error("both port.rs and Cargo.toml are here: keep one, so it is clear which code is checked");
    return { crate: false, files: ["port.rs"] };
  }
  if (!cargo) throw new Error("expected port.rs, or a Cargo package with src/lib.rs");
  if (!isFile("src/lib.rs")) throw new Error("the Cargo package needs src/lib.rs with the public functions (a workspace root is not a package)");
  const files = ["src/lib.rs"];
  const walk = (dir: string): void => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory() && p !== "src/bin") walk(p);
      else if (e.isFile() && e.name.endsWith(".rs") && p !== "src/lib.rs" && p !== "src/main.rs") files.push(p);
    }
  };
  walk("src");
  return { crate: true, files };
}

const MAX_OUTCOME_BYTES = 4 * 1024 * 1024;

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const missing = (reason: string) => ({ kind: "missing" as const, reason });

/**
 * The results a runner reported, in order: the length-prefixed outcomes in
 * `data`, each with the part of `stdout` before its `end` word. `rest` is what
 * the port printed after the last one.
 */
function runnerResults(returns: CanonicalType, data: Buffer, stdout: Buffer, end: string): { results: CaseResult[]; rest: Buffer } {
  const results: CaseResult[] = [];
  for (let at = 0, from = 0; ;) {
    const line = data.indexOf("\n", at);
    const cut = stdout.indexOf(end, from);
    if (line < 0 || cut < 0) return { results, rest: stdout.subarray(from) };
    const size = Number(data.toString("latin1", at, line));
    const block = data.subarray(line + 1, (at = line + 1 + size));
    const printed = stdout.subarray(from, cut);
    from = cut + end.length;
    results.push(runnerResult(returns, block, printed));
  }
}

function runnerResult(returns: CanonicalType, block: Buffer, printed: Buffer): CaseResult {
  if (block.length > MAX_OUTCOME_BYTES) return missing("oversized Rust outcome");
  if (printed.length > STDOUT_CAP_BYTES) return missing(stdoutLimitReason(STDOUT_CAP_BYTES));
  const text = printed.toString();
  if (!Buffer.from(text).equals(printed)) return missing("invalid UTF-8 on Rust stdout");
  const panic = /^panic\n([0-9a-f]*)\n$/.exec(block.toString("latin1", 0, 8192));
  if (panic) return missing(`Rust port ${Buffer.from(panic[1], "hex").toString().trim().slice(0, 2048)}`);
  try {
    return decodeRustResult(returns, block, text);
  } catch (e) {
    return missing(message(e));
  }
}

/** Debug assertions off, as in the release build people ship: a call inside `debug_assert!` does not run there. Overflow still panics instead of giving a wrong number. */
const CHECKS = ["-Cdebug-assertions=off", "-Coverflow-checks=on"];

export function createRustTarget(): TargetAdapter {
  const built = new Map<string, { dir: string; exe: string; signature: string }>();
  // The compiled library of each Cargo package: every Unit of it needs only its own small runner.
  const libraries = new Map<string, { digest: string; dir: string; lib: string }>();
  let seq = 0;
  async function rustc(cwd: string, args: string[]) {
    const run = await runChild({ command: "rustc", cwd, args }, {
      stdin: "", timeoutMs: 90_000,
      env: childEnv({ toolchainVars: buildVars, vars: { RUSTUP_AUTO_INSTALL: "0" }, keyValues: currentKeyValues() }),
    });
    if (run.kind === "spawn error") throw new Error(run.message);
    if (run.kind !== "exited") throw new Error(`rustc ${run.kind}: ${run.stderr}`);
    return run;
  }
  async function library(root: string, files: readonly { path: string; text: string }[]): Promise<{ lib: string } | { exitCode: number; output: string }> {
    const manifest = readFileSync(join(root, "Cargo.toml"), "utf8");
    const edition = /^\s*edition\s*=\s*"(\d{4})"/m.exec(manifest)?.[1] ?? "2015";
    const digest = createHash("sha256").update(JSON.stringify([edition, files])).digest("hex");
    const old = libraries.get(root);
    if (old?.digest === digest) return { lib: old.lib };
    if (old) removeTemp(old.dir);
    libraries.delete(root);
    const dir = mkdtempSync(join(tmpdir(), "rewa-rust-lib-"));
    for (const f of files) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.text);
    }
    const lib = join(dir, "libport.rlib");
    try {
      const run = await rustc(dir, [`--edition=${edition}`, ...CHECKS, "--crate-type=rlib", "--crate-name=port", "src/lib.rs", "-o", lib]);
      if (run.code === 0 && existsSync(lib)) {
        libraries.set(root, { digest, dir, lib });
        return { lib };
      }
      const external = /E0432|E0433|E0463/.test(run.stderr) && /^\s*\[dependencies/m.test(manifest)
        ? "\nREWA compiles src/lib.rs with the standard library only: move code that needs a Cargo dependency out of the library." : "";
      return { exitCode: run.code || 1, output: (run.stderr || "rustc produced no library") + external };
    } finally {
      if (libraries.get(root)?.dir !== dir) removeTemp(dir);
    }
  }
  function forget(path: string) {
    const old = built.get(path);
    built.delete(path);
    if (old) removeTemp(old.dir);
  }
  /** One runner process for the Cases in `inputs`. `stop` says why the first Case without a result has none. */
  async function start(port: { dir: string; exe: string }, returns: CanonicalType, inputs: readonly string[], pinned: CaseEnv): Promise<{ results: CaseResult[]; stop: CaseResult; lost?: number }> {
    const file = join(port.dir, "outcome-" + ++seq);
    const end = `${randomUUID()}\n`;
    const several = inputs.length > 1;
    try {
      const env = childEnv({ toolchainVars: ["SYSTEMROOT"], keyValues: currentKeyValues(),
        vars: { ...pinned.vars, TZ: pinned.zone, REWA_LOCALE: pinned.locale, REWA_INSTANT: pinned.instant, REWA_SEED: String(pinned.seed) } });
      const run = await runChild({ command: port.exe, args: [file, end], cwd: port.dir },
        { stdin: `${inputs.length}\n${inputs.join("")}`, env, limitPerOutput: several, rawStdoutLimitBytes: several ? BATCH_STDOUT_BYTES : STDOUT_CAP_BYTES + end.length });
      if (run.kind === "spawn error") return { results: [], stop: missing(run.message) };
      if (run.kind === "stdout limit") return { results: [], stop: missing(stdoutLimitReason(STDOUT_CAP_BYTES)) };
      const data = lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file) : Buffer.alloc(0);
      const { results, rest } = runnerResults(returns, data, run.stdout, end);
      if (run.kind === "timeout") return { results, stop: timeoutObservation(), lost: 2_500 };
      const all = results.length === inputs.length;
      if (run.code !== 0) return { results: all ? [] : results, stop: missing(`Rust exited with ${run.code ?? run.signal}: ${run.stderr.slice(-2048)}`) };
      if (all && rest.length > 0) return { results: [], stop: missing("the Rust port printed after its result") };
      return { results, stop: missing("Rust exited without an outcome") };
    } finally {
      removeTemp(file);
    }
  }
  async function run(path: string, sig: UnitSignature, cases: readonly Case[], pinned: CaseEnv, together: boolean): Promise<(CaseResult | undefined)[]> {
    const port = built.get(resolve(path));
    if (!port || port.signature !== JSON.stringify(sig)) return cases.map(() => missing("Rust port not built for this signature"));
    const todo: { i: number; stdin: string }[] = [];
    const out = cases.map((cs, i): CaseResult | undefined => {
      if (cs.args.length !== sig.params.length) return missing("wrong Rust argument count");
      try {
        todo.push({ i, stdin: cs.args.map((v, k) => encodeRustArg(sig.params[k].type, v)).join("") });
        return undefined;
      } catch (e) {
        return missing(message(e));
      }
    });
    let lostMs = 0;
    for (let starts = 0; todo.length > 0 && (together ? mayStartAgain(starts, lostMs) : starts === 0); starts++) {
      const { results, stop, lost } = await start(port, sig.returns, todo.map(t => t.stdin), pinned);
      lostMs += lost ?? 0;
      for (const r of results) out[todo.shift()!.i] = r;
      const at = todo.shift();
      if (at && !together) out[at.i] = stop;
    }
    return out;
  }
  return {
    requiresCompleteTrace: true,
    portFiles: root => {
      try {
        const { crate, files } = rustSources(root);
        return crate ? ["Cargo.toml", ...files] : files;
      } catch {
        return [];
      }
    },
    async build(path, sig) {
      const root = resolve(path);
      forget(root);
      const dir = mkdtempSync(join(tmpdir(), "rewa-rust-"));
      try {
        if (!sig) throw new Error("Rust build requires a Unit signature");
        const { crate, files } = rustSources(root);
        let size = 0;
        const sources = files.map(path => {
          const data = readFileSync(join(root, path));
          if ((size += data.length) > MAX_SOURCE_BYTES) throw new Error("the Rust sources are larger than 8 MiB");
          return { path, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data) };
        });
        let runner = rustRunner(sources.map(f => f.text), sig);
        const link: string[] = [];
        if (crate) {
          const built = await library(root, sources);
          if (!("lib" in built)) return built;
          runner = runner.replace(/^mod port;$/m, "");
          link.push("--extern", `port=${built.lib}`);
        } else writeFileSync(join(dir, "port.rs"), sources[0].text);
        writeFileSync(join(dir, "runner.rs"), runner);
        const exe = join(dir, process.platform === "win32" ? "runner.exe" : "runner");
        const run = await rustc(dir, ["--edition=2021", ...CHECKS, ...link, "runner.rs", "-o", exe]);
        if (run.code !== 0 || !existsSync(exe)) return { exitCode: run.code || 1, output: run.stderr || "rustc produced no runner" };
        built.set(root, { dir, exe, signature: JSON.stringify(sig) });
        return { exitCode: 0, output: run.stderr };
      } catch (e) {
        return { exitCode: 1, output: "Rust build: " + message(e) };
      } finally {
        if (!built.has(root)) removeTemp(dir);
      }
    },
    runCase: async (path, sig, cs, pinned) => (await run(path, sig, [cs], pinned, false))[0]!,
    runCases: (path, sig, cases, pinned) => run(path, sig, cases, pinned, true),
    dispose() {
      for (const root of built.keys()) forget(root);
      for (const { dir } of libraries.values()) removeTemp(dir);
      libraries.clear();
    },
  };
}
