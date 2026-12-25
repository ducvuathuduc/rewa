// Experimental Rattle target. Unverified on a real Rattle toolchain: the
// build-and-run tests only run where REWA_RATTLE_HOME points at a
// bootstrapped checkout on x86-64 Linux (the manual rattle CI job). Everywhere
// else the tests check that the toolchain is reported missing and nothing passes.
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "../../src/audit.js";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { RATTLE_LIBRARY_CRATES, createRattleTarget, rattleProbe, rattleSetup, rattleToolchain } from "../../src/adapters/lang/rattle.js";
import { rustRunner } from "../../src/adapters/lang/rust.js";
import { ToolchainMissingError } from "../../src/adapters/registry.js";
import { portTargetFor } from "../../src/analyst/prompts.js";
import { bool, bytes, float, int, list, str } from "../../src/engine/canonical.js";
import type { CanonicalType, UnitSignature } from "../../src/engine/types.js";

const env = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "vi-VN", seed: 13, vars: {} };
const ready = rattleSetup().ok;
const target = createRattleTarget();
const dirs: string[] = [];
const scratch = mkdtempSync(join(tmpdir(), "rewa-rattle-test-"));
afterEach(() => {
  target.dispose?.();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function port(code: string) {
  const dir = mkdtempSync(join(tmpdir(), "rewa-rattle-port-"));
  dirs.push(dir);
  writeFileSync(join(dir, "port.rs"), code);
  return dir;
}

function signature(types: CanonicalType[], returns: CanonicalType): UnitSignature {
  return { unit: { file: "f.ts", symbol: "check" }, params: types.map((type, i) => ({ name: "p" + i, type })), returns };
}

describe("Rattle toolchain discovery", () => {
  it("refuses every host but x86-64 Linux", () => {
    for (const [platform, arch] of [["win32", "x64"], ["darwin", "arm64"], ["linux", "arm64"]]) {
      expect(rattleSetup({ REWA_RATTLE_HOME: scratch }, platform, arch)).toEqual({
        ok: false, reason: `Rattle runs only on x86-64 Linux; this host is ${platform}/${arch}`,
      });
    }
  });

  it("names the missing checkout, compiler and library interfaces", () => {
    expect(rattleSetup({}, "linux", "x64")).toEqual({ ok: false, reason: "REWA_RATTLE_HOME is not set" });
    const home = join(scratch, "rattle");
    mkdirSync(join(home, "build"), { recursive: true });
    expect(rattleSetup({ REWA_RATTLE_HOME: home }, "linux", "x64")).toMatchObject({ ok: false, reason: expect.stringContaining("no Rattle compiler at") });
    writeFileSync(join(home, "build", "rattle"), "");
    expect(rattleSetup({ REWA_RATTLE_HOME: home }, "linux", "x64")).toMatchObject({
      ok: false, reason: expect.stringContaining(`no built library interface for ${RATTLE_LIBRARY_CRATES.join(", ")}`),
    });
    for (const c of RATTLE_LIBRARY_CRATES) {
      mkdirSync(join(home, "bazel-bin", "library", c), { recursive: true });
      writeFileSync(join(home, "bazel-bin", "library", c, `${c}.rti`), "");
    }
    expect(rattleSetup({ REWA_RATTLE_HOME: home, REWA_RATTLE_BUILD_TIMEOUT_MS: "1000" }, "linux", "x64")).toMatchObject({
      ok: true, exe: join(home, "build", "rattle"), timeoutMs: 1000,
    });
  });

  it.runIf(process.platform === "linux" && process.arch === "x64")("treats a compiler that cannot build as missing", async () => {
    const home = join(scratch, "broken");
    mkdirSync(join(home, "build"), { recursive: true });
    for (const c of RATTLE_LIBRARY_CRATES) {
      mkdirSync(join(home, "bazel-bin", "library", c), { recursive: true });
      writeFileSync(join(home, "bazel-bin", "library", c, `${c}.rti`), "");
    }
    writeFileSync(join(home, "build", "rattle"), "#!/bin/sh\necho 'refused' >&2\nexit 7\n");
    chmodSync(join(home, "build", "rattle"), 0o755);
    expect(await rattleProbe({ REWA_RATTLE_HOME: home })).toContain("rattle cannot build a program (refused)");
  });

  it.runIf(!ready)("reports the rattle toolchain missing on this host, never ok", async () => {
    expect(await rattleProbe()).toMatch(/^unsupported here: .*experimental, unverified on a real Rattle toolchain/);
    const audit = new AuditLog(join(scratch, "audit.jsonl"), "run-rattle", []);
    const registry = createDefaultRegistry();
    for (const pair of ["typescript->rattle", "python->rattle"]) {
      const err = await registry.checkToolchains(pair, { audit }).then(() => undefined, (e: unknown) => e);
      expect(err).toBeInstanceOf(ToolchainMissingError);
      const failures = (err as ToolchainMissingError).failures.filter(f => f.toolchain === "rattle");
      expect(failures).toHaveLength(1);
      expect(failures[0]).toMatchObject({ adapter: "target", language: "rattle", status: "exit code" });
      expect((err as Error).message).toContain('missing toolchain "rattle" (target rattle): toolchain probe failed: unsupported here');
    }
    expect(rattleToolchain().installHint).toContain("unverified on a real Rattle toolchain");
  });

  it.runIf(!ready)("fails the build and yields no observation without the toolchain", async () => {
    const dir = port("pub fn check(a: i64) -> i64 { a }");
    const sig = signature([{ t: "int" }], { t: "int" });
    const build = await target.build(dir, sig);
    expect(build.exitCode).not.toBe(0);
    expect(build.output).toContain('missing toolchain "rattle"');
    expect(await target.runCase(dir, sig, { origin: "real", args: [int("1")] }, env)).toMatchObject({ kind: "missing" });
  });
});

describe("Rattle runner and prompt", () => {
  it("fills the Rattle runner with the Rust call and calls trait methods by path", () => {
    const sig: UnitSignature = { unit: { file: "f.ts", symbol: "toFahrenheit" }, params: [{ name: "c", type: { t: "float" } }], returns: { t: "float" } };
    const code = rustRunner("pub fn to_fahrenheit(c: f64) -> f64 { c }", sig, new URL("../../harness/rattle/runner.rs.tmpl", import.meta.url));
    expect(code).toContain("Outcome::outcome(port::to_fahrenheit(<f64 as Wire>::read(&mut lines)))");
    expect(code).not.toContain("{{CALL}}");
    expect(code).toContain("Wire::write(&value, &mut out)");
    expect(code).not.toMatch(/\bvalue\.write\(/);
  });

  it("asks for a Rust-dialect port.rs and states the dialect's abort and cast rules", () => {
    const t = portTargetFor("rattle");
    const input = {
      unitId: "f.ts#f", symbol: "f", sourceLang: "typescript", targetLang: "rattle", sourceFile: "f.ts", sourceText: "export function f() {}",
      params: [], returns: { t: "bool" }, typeMap: [], errorMap: [], traceSample: [], traceTotal: 0, existing: {},
    };
    expect(t.files("```rust\npub fn f() {}\n```\n", input)).toEqual({ "port.rs": "pub fn f() {}\n" });
    const prompt = t.build(input).system;
    for (const rule of ["Rattle compiler in its Rust dialect", "aborts", "truncate", "saturate", "HashMap", "Trait::name(&value)"]) {
      expect(prompt).toContain(rule);
    }
  });
});

// Runs only with a real Rattle toolchain (manual CI job .github/workflows/rattle.yml).
describe.runIf(ready)("Rattle build and replay on a real toolchain", () => {
  it("keeps stdout separate, round-trips borrowed Unicode, nested arrays, NULs, bytes and flags", async () => {
    const dir = port('pub fn check(s: &str, v: &[Vec<String>], b: &[u8], enabled: bool) -> Vec<Vec<String>> {' +
      'assert!(enabled && b == [0, 255]); println!("ok"); let mut result = v.to_vec(); result.push(vec![s.to_owned()]); result }');
    const nested: CanonicalType = { t: "list", of: { t: "list", of: { t: "str" } } };
    const sig = signature([{ t: "str" }, nested, { t: "bytes" }, { t: "bool" }], nested);
    const build = await target.build(dir, sig);
    expect(build.exitCode, build.output).toBe(0);
    const s = str("\ufeffHải Phòng\n\0😀");
    const row = list([str(""), str("x\ry")]);
    expect(await target.runCase(dir, sig, { origin: "real", args: [s, list([row]), bytes(Uint8Array.of(0, 255)), bool(true)] }, env)).toEqual({
      kind: "return", value: list([row, list([s])]), stdout: "ok\n", mutated: [],
    });
  }, 1_800_000);

  it("preserves -0 and subnormals, refuses stale executables on failed rebuild", async () => {
    const dir = port("pub fn check(a: Vec<f64>) -> Vec<f64> { a }");
    const floats: CanonicalType = { t: "list", of: { t: "float" } };
    const sig = signature([floats], floats);
    expect((await target.build(dir, sig)).exitCode).toBe(0);
    const value = list([-0, 0, NaN, Infinity, -Infinity, Number.MIN_VALUE, Number.MAX_VALUE].map(float));
    const run = () => target.runCase(dir, sig, { origin: "real", args: [value] }, env);
    expect(await run()).toMatchObject({ kind: "return", value });
    writeFileSync(join(dir, "port.rs"), "pub fn check(_: Vec<f64>) -> Vec<f64> { false }");
    expect((await target.build(dir, sig)).exitCode).not.toBe(0);
    expect(await run()).toMatchObject({ kind: "missing" });
  }, 1_800_000);

  it("reports overflow as an abort and truncates integer casts as the dialect documents", async () => {
    const dir = port("pub fn check(a: i64) -> i64 { if a == 0 { (a + 300) as u8 as i64 } else { a * i64::MAX } }");
    const sig = signature([{ t: "int" }], { t: "int" });
    expect((await target.build(dir, sig)).exitCode).toBe(0);
    expect(await target.runCase(dir, sig, { origin: "real", args: [int("0")] }, env)).toMatchObject({ kind: "return", value: int("44") });
    expect(await target.runCase(dir, sig, { origin: "real", args: [int("2")] }, env)).toMatchObject({
      kind: "missing", reason: expect.stringContaining("SIGILL"),
    });
  }, 1_800_000);
});
