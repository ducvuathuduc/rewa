import { parser } from "@lezer/rust";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { currentKeyValues } from "../../config.js";
import type { CanonicalTag } from "../../engine/canonical.js";
import { childEnv, runChild, timeoutObservation } from "../../engine/child-runner.js";
import { STDOUT_CAP_BYTES, stdoutLimitReason } from "../../engine/harness-protocol.js";
import type { CanonicalType, UnitSignature } from "../../engine/types.js";
import type { TargetAdapter, ToolchainReq } from "../types.js";
import { decodeRustResult, encodeRustArg } from "./rust-wire.js";

const template = new URL("../../../harness/rust/runner.rs.tmpl", import.meta.url);
const buildVars = ["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "SYSTEMDRIVE", "TEMP", "TMP", "TMPDIR",
  "LOCALAPPDATA", "APPDATA", "RUSTUP_HOME", "RUSTUP_TOOLCHAIN", "CARGO_HOME", "LIB", "LIBPATH", "INCLUDE", "SDKROOT"];

export function rustToolchain(): ToolchainReq {
  return {
    adapter: "target", name: "rustc", versionQuery: { command: "rustc", args: ["--version"] },
    installHint: "Put a local Rust toolchain with rustc and a working native linker on PATH.",
    envVars: [...buildVars, "RUSTUP_AUTO_INSTALL"],
    probe: rustLinkProbe,
  };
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
      rmSync(dir, { recursive: true, force: true });
    }
  })();
  return linkProbe;
}

export const rustTypes: Readonly<Partial<Record<CanonicalTag, string>>> = {
  float: "f64", int: "i64", bool: "bool", str: "String", bytes: "Vec<u8>", list: "Vec<T>",
};

function rustType(t: CanonicalType): string {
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

// Only top-level public functions. rustc checks visibility, arity and types on the actual call.
// The Rattle target (./rattle.ts) passes its own runner template; the call it fills in is the same.
export function rustRunner(code: string, sig: UnitSignature, tmpl: URL = template): string {
  validateRustSignature(sig);
  const name = sig.unit.symbol;
  const snake = name.replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  const functions = new Map<string, boolean[]>();
  for (const fn of parser.parse(code).topNode.getChildren("FunctionItem")) {
    const id = fn.getChild("BoundIdentifier");
    const vis = fn.getChild("Vis");
    if (!id || !vis || code.slice(vis.from, vis.to) !== "pub") continue;
    const params = fn.getChild("ParamList")?.getChildren("Parameter") ?? [];
    functions.set(code.slice(id.from, id.to), params.map(p => !!p.getChild("ReferenceType")));
  }
  const symbol = functions.has(name) ? name : snake;
  const refs = functions.get(symbol);
  if (!refs) throw new Error(`no public Rust function for ${name} (also tried ${snake})`);
  const args = sig.params.map((p, i) => `${refs[i] ? "&" : ""}<${rustType(p.type)} as Wire>::read(&mut lines)`);
  const call = `let result: Result<${rustType(sig.returns)}, DomainError> = Outcome::outcome(port::${symbol}(${args.join(", ")}));`;
  return readFileSync(tmpl, "utf8").replace("{{CALL}}", call);
}

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const missing = (reason: string) => ({ kind: "missing" as const, reason });

export function createRustTarget(): TargetAdapter {
  const built = new Map<string, { dir: string; exe: string; signature: string }>();
  let seq = 0;
  function forget(path: string) {
    const old = built.get(path);
    built.delete(path);
    if (old) rmSync(old.dir, { recursive: true, force: true });
  }
  return {
    requiresCompleteTrace: true,
    portFiles: root => lstatSync(join(root, "port.rs"), { throwIfNoEntry: false })?.isFile() ? ["port.rs"] : [],
    async build(path, sig) {
      const root = resolve(path);
      forget(root);
      const dir = mkdtempSync(join(tmpdir(), "rewa-rust-"));
      try {
        if (!sig) throw new Error("Rust build requires a Unit signature");
        if (existsSync(join(root, "Cargo.toml"))) throw new Error("Cargo projects unsupported here, supply standalone port.rs");
        const file = join(root, "port.rs");
        if (!lstatSync(file).isFile()) throw new Error("expected a regular port.rs file");
        const code = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
        writeFileSync(join(dir, "runner.rs"), rustRunner(code, sig));
        writeFileSync(join(dir, "port.rs"), code);
        const exe = join(dir, process.platform === "win32" ? "runner.exe" : "runner");
        const run = await runChild({
          command: "rustc", cwd: dir, args: ["--edition=2021", "runner.rs", "-o", exe],
        }, {
          stdin: "", timeoutMs: 90_000,
          env: childEnv({ toolchainVars: buildVars, vars: { RUSTUP_AUTO_INSTALL: "0" }, keyValues: currentKeyValues() }),
        });
        if (run.kind === "spawn error") throw new Error(run.message);
        if (run.kind !== "exited") throw new Error(`rustc ${run.kind}: ${run.stderr}`);
        if (run.code !== 0 || !existsSync(exe)) return { exitCode: run.code || 1, output: run.stderr || "rustc produced no runner" };
        built.set(root, { dir, exe, signature: JSON.stringify(sig) });
        return { exitCode: 0, output: run.stderr };
      } catch (e) {
        return { exitCode: 1, output: "Rust build: " + message(e) };
      } finally {
        if (!built.has(root)) rmSync(dir, { recursive: true, force: true });
      }
    },
    async runCase(path, sig, cs, pinned) {
      const port = built.get(resolve(path));
      if (!port || port.signature !== JSON.stringify(sig)) return missing("Rust port not built for this signature");
      if (cs.args.length !== sig.params.length) return missing("wrong Rust argument count");
      const file = join(port.dir, "outcome-" + ++seq);
      try {
        const stdin = cs.args.map((v, i) => encodeRustArg(sig.params[i].type, v)).join("");
        const env = childEnv({ toolchainVars: ["SYSTEMROOT"], keyValues: currentKeyValues(),
          vars: { ...pinned.vars, TZ: pinned.zone, REWA_LOCALE: pinned.locale, REWA_INSTANT: pinned.instant, REWA_SEED: String(pinned.seed) } });
        const run = await runChild({ command: port.exe, args: [file], cwd: port.dir },
          { stdin, env, rawStdoutLimitBytes: STDOUT_CAP_BYTES });
        if (run.kind === "timeout") return timeoutObservation();
        if (run.kind === "spawn error") return missing(run.message);
        if (run.kind === "stdout limit") return missing(stdoutLimitReason(STDOUT_CAP_BYTES));
        if (run.code !== 0) return missing(`Rust exited with ${run.code ?? run.signal}: ${run.stderr.slice(-2048)}`);
        if (!existsSync(file)) return missing("Rust exited without an outcome");
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return missing("invalid or oversized Rust outcome");
        const stdout = run.stdout.toString();
        if (!Buffer.from(stdout).equals(run.stdout)) return missing("invalid UTF-8 on Rust stdout");
        return decodeRustResult(sig.returns, readFileSync(file), stdout);
      } catch (e) {
        return missing(message(e));
      } finally {
        rmSync(file, { force: true });
      }
    },
    dispose() {
      for (const root of built.keys()) forget(root);
    },
  };
}
