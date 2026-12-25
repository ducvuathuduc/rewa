// Experimental Rattle target (anthropics/rattle, research preview, Apache-2.0).
// Unverified on a real Rattle toolchain: REWA has never built or run a port
// with it. Rattle accepts ordinary `.rs` files as its Rust dialect, so this
// target reuses the Rust adapter's prompt rules, wire format and runner call
// (./rust.ts, ./rust-wire.ts) and builds with `rattle build --unproved` (R0:
// no proof verdict). Rattle runs only on x86-64 Linux and has no binary
// release; without a bootstrapped checkout the toolchain probe fails, so every
// gate stops on a missing toolchain and never passes.
//
// Rust-dialect differences a port must respect (rattle/tests/dialect/README.md):
// integer casts truncate and float-to-int casts saturate, overflow, division
// by zero and bad indexes panic, a panic aborts with SIGILL and never unwinds,
// HashMap::new() has a fixed seed, and library methods win lookup over a
// trait's. Replay runs on the Rattle binary; nothing is inferred from rustc.

import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { currentKeyValues } from "../../config.js";
import { childEnv, runChild, timeoutObservation } from "../../engine/child-runner.js";
import { STDOUT_CAP_BYTES, stdoutLimitReason } from "../../engine/harness-protocol.js";
import type { TargetAdapter, ToolchainReq } from "../types.js";
import { rustRunner } from "./rust.js";
import { decodeRustResult, encodeRustArg } from "./rust-wire.js";

const template = new URL("../../../harness/rattle/runner.rs.tmpl", import.meta.url);

/** Standard library crates a dialect program links, in dependency order (rattle/README.md "Building without proofs"). */
export const RATTLE_LIBRARY_CRATES = ["core", "os", "access", "heap", "global", "alloc", "std"] as const;

/** Commit of anthropics/rattle this adapter was written against. */
export const RATTLE_PINNED_COMMIT = "3237c14";

export const RATTLE_EXPERIMENTAL_NOTE = "experimental, unverified on a real Rattle toolchain";

const DEFAULT_BUILD_TIMEOUT_MS = 900_000;
const buildVars = ["PATH", "HOME", "TMPDIR", "LANG"];

export type RattleSetup =
  | { ok: true; exe: string; home: string; rti: Record<string, string>; timeoutMs: number }
  | { ok: false; reason: string };

/**
 * Where the Rattle toolchain is, from REWA_RATTLE_HOME (the `rattle/` folder
 * of a bootstrapped checkout with `build/rattle` and the library's `.rti`
 * files under `bazel-bin/library`) and optionally REWA_RATTLE (the compiler).
 */
export function rattleSetup(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, arch: string = process.arch): RattleSetup {
  if (platform !== "linux" || arch !== "x64") {
    return { ok: false, reason: `Rattle runs only on x86-64 Linux; this host is ${platform}/${arch}` };
  }
  const home = env.REWA_RATTLE_HOME?.trim();
  if (!home) return { ok: false, reason: "REWA_RATTLE_HOME is not set" };
  const exe = env.REWA_RATTLE?.trim() || join(home, "build", "rattle");
  if (!statSync(exe, { throwIfNoEntry: false })?.isFile()) return { ok: false, reason: `no Rattle compiler at ${exe}` };
  const rti: Record<string, string> = {};
  const missingRti: string[] = [];
  for (const c of RATTLE_LIBRARY_CRATES) {
    rti[c] = join(home, "bazel-bin", "library", c, `${c}.rti`);
    if (!statSync(rti[c], { throwIfNoEntry: false })?.isFile()) missingRti.push(c);
  }
  if (missingRti.length > 0) {
    return { ok: false, reason: `no built library interface for ${missingRti.join(", ")} under ${join(home, "bazel-bin", "library")}` };
  }
  const raw = env.REWA_RATTLE_BUILD_TIMEOUT_MS?.trim();
  const timeoutMs = raw && /^\d+$/.test(raw) && Number(raw) > 0 ? Number(raw) : DEFAULT_BUILD_TIMEOUT_MS;
  return { ok: true, exe, home, rti, timeoutMs };
}

/** `rattle build --unproved` of `<dir>/<crate>.rs` (with `mod port;` beside it) into `<dir>/<crate>`. */
function buildArgs(setup: Extract<RattleSetup, { ok: true }>, dir: string, crate: string): string[] {
  return [
    "build", "--unproved", "--crate-name", crate, "--output", join(dir, crate),
    "--library-crates", RATTLE_LIBRARY_CRATES.join(","), "--edition", `${crate}/2021`,
    ...RATTLE_LIBRARY_CRATES.map(c => `${c}=${setup.rti[c]}`),
    `${crate}=${join(dir, `${crate}.rs`)},core,std`,
  ];
}

function compile(setup: Extract<RattleSetup, { ok: true }>, dir: string, crate: string) {
  return runChild({ command: setup.exe, cwd: dir, args: buildArgs(setup, dir, crate) }, {
    stdin: "", timeoutMs: setup.timeoutMs,
    env: childEnv({ toolchainVars: buildVars, vars: {}, keyValues: currentKeyValues() }),
  });
}

const probes = new Map<string, Promise<string | undefined>>();

/**
 * Resolves to why the Rattle toolchain cannot build here, or undefined. Off
 * x86-64 Linux, or without a configured checkout, this is the reason the
 * gates stop. With one, it builds and runs `fn main() {}` once per setup.
 */
export function rattleProbe(env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const setup = rattleSetup(env);
  if (!setup.ok) return Promise.resolve(`unsupported here: ${setup.reason} (${RATTLE_EXPERIMENTAL_NOTE})`);
  const key = JSON.stringify(setup);
  let p = probes.get(key);
  if (p === undefined) {
    p = (async () => {
      const dir = mkdtempSync(join(tmpdir(), "rewa-rattle-probe-"));
      try {
        writeFileSync(join(dir, "probe.rs"), "fn main() {}\n");
        const run = await compile(setup, dir, "probe");
        if (run.kind === "spawn error") return `rattle did not start: ${run.message}`;
        if (run.kind !== "exited") return `rattle build ${run.kind}`;
        if (run.code !== 0 || !existsSync(join(dir, "probe"))) {
          return `rattle cannot build a program (${run.stderr.trim().slice(0, 300) || "exit " + (run.code ?? run.signal)})`;
        }
        const started = await runChild({ command: join(dir, "probe"), cwd: dir, args: [] }, {
          stdin: "", timeoutMs: 10_000, env: childEnv({ toolchainVars: [], vars: {}, keyValues: currentKeyValues() }),
        });
        if (started.kind !== "exited" || started.code !== 0) return "a program that rattle built did not run";
        return undefined;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    })();
    probes.set(key, p);
  }
  return p;
}

export function rattleToolchain(): ToolchainReq {
  return {
    adapter: "target", name: "rattle",
    // The rattle CLI has no --version. Node prints the configured checkout; the probe decides.
    versionQuery: {
      command: process.execPath,
      args: ["-e", `console.log("rattle (${RATTLE_EXPERIMENTAL_NOTE}; written for anthropics/rattle ${RATTLE_PINNED_COMMIT}) home=" + (process.env.REWA_RATTLE_HOME || "unset"))`],
    },
    installHint: "Rattle is experimental in REWA and unverified on a real Rattle toolchain. It runs only on x86-64 Linux. "
      + "Bootstrap anthropics/rattle (rattle/bootstrap.sh needs 32 GiB RAM), build its library with "
      + "`bazel build --output_groups=code //library/{core,os,access,heap,global,alloc,std}`, then set REWA_RATTLE_HOME to the rattle/ folder "
      + "(REWA_RATTLE overrides build/rattle; REWA_RATTLE_BUILD_TIMEOUT_MS sets the build limit).",
    envVars: ["REWA_RATTLE_HOME", "REWA_RATTLE", "REWA_RATTLE_BUILD_TIMEOUT_MS"],
    probe: () => rattleProbe(),
  };
}

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const missing = (reason: string) => ({ kind: "missing" as const, reason });

export function createRattleTarget(): TargetAdapter {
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
      const setup = rattleSetup();
      if (!setup.ok) return { exitCode: 1, output: `Rattle build: missing toolchain "rattle", unsupported here: ${setup.reason}` };
      const dir = mkdtempSync(join(tmpdir(), "rewa-rattle-"));
      try {
        if (!sig) throw new Error("Rattle build requires a Unit signature");
        if (existsSync(join(root, "Cargo.toml"))) throw new Error("Cargo projects unsupported here, supply standalone port.rs");
        const file = join(root, "port.rs");
        if (!lstatSync(file).isFile()) throw new Error("expected a regular port.rs file");
        const code = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
        writeFileSync(join(dir, "runner.rs"), rustRunner(code, sig, template));
        writeFileSync(join(dir, "port.rs"), code);
        const exe = join(dir, "runner");
        const run = await compile(setup, dir, "runner");
        if (run.kind === "spawn error") throw new Error(run.message);
        if (run.kind !== "exited") throw new Error(`rattle ${run.kind}: ${run.stderr}`);
        if (run.code !== 0 || !existsSync(exe)) return { exitCode: run.code || 1, output: run.stderr || "rattle produced no runner" };
        built.set(root, { dir, exe, signature: JSON.stringify(sig) });
        return { exitCode: 0, output: run.stderr };
      } catch (e) {
        return { exitCode: 1, output: "Rattle build: " + message(e) };
      } finally {
        if (!built.has(root)) rmSync(dir, { recursive: true, force: true });
      }
    },
    async runCase(path, sig, cs, pinned) {
      const port = built.get(resolve(path));
      if (!port || port.signature !== JSON.stringify(sig)) return missing("Rattle port not built for this signature");
      if (cs.args.length !== sig.params.length) return missing("wrong Rattle argument count");
      const file = join(port.dir, "outcome-" + ++seq);
      try {
        const stdin = cs.args.map((v, i) => encodeRustArg(sig.params[i].type, v)).join("");
        const env = childEnv({ toolchainVars: [], keyValues: currentKeyValues(),
          vars: { ...pinned.vars, TZ: pinned.zone, REWA_LOCALE: pinned.locale, REWA_INSTANT: pinned.instant, REWA_SEED: String(pinned.seed) } });
        const run = await runChild({ command: port.exe, args: [file], cwd: port.dir },
          { stdin, env, rawStdoutLimitBytes: STDOUT_CAP_BYTES });
        if (run.kind === "timeout") return timeoutObservation();
        if (run.kind === "spawn error") return missing(run.message);
        if (run.kind === "stdout limit") return missing(stdoutLimitReason(STDOUT_CAP_BYTES));
        if (run.signal === "SIGILL") return missing(`Rattle port aborted (SIGILL: a panic, overflow, division by zero or bad index): ${run.stderr.slice(-2048)}`);
        if (run.code !== 0) return missing(`Rattle exited with ${run.code ?? run.signal}: ${run.stderr.slice(-2048)}`);
        if (!existsSync(file)) return missing("Rattle exited without an outcome");
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return missing("invalid or oversized Rattle outcome");
        const stdout = run.stdout.toString();
        if (!Buffer.from(stdout).equals(run.stdout)) return missing("invalid UTF-8 on Rattle stdout");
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
