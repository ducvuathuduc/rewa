import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { rustLinks } from "../helpers/toolchains.js";
import { createRustTarget } from "../../src/adapters/lang/rust.js";
import { decodeRustResult, encodeRustArg } from "../../src/adapters/lang/rust-wire.js";
import { bool, bytes, float, int, list, str } from "../../src/engine/canonical.js";
import type { CanonicalType, UnitSignature } from "../../src/engine/types.js";

const env = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "vi-VN", seed: 13, vars: {} };
const target = createRustTarget();
const dirs: string[] = [];
afterEach(() => {
  target.dispose?.();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function port(code: string) {
  const dir = mkdtempSync(join(tmpdir(), "rewa-rust-port-"));
  dirs.push(dir);
  writeFileSync(join(dir, "port.rs"), code);
  return dir;
}

function signature(types: CanonicalType[], returns: CanonicalType): UnitSignature {
  return { unit: { file: "f.ts", symbol: "check" }, params: types.map((type, i) => ({ name: "p" + i, type })), returns };
}

it.runIf(rustLinks())("keeps stdout separate, round-trips borrowed Unicode, nested arrays, NULs, bytes and flags", async () => {
  const dir = port('pub fn check(s: &str, v: &[Vec<String>], b: &[u8], enabled: bool) -> Vec<Vec<String>> {' +
    'assert!(enabled && b == [0, 255]); println!("ok"); let mut result = v.to_vec(); result.push(vec![s.to_owned()]); result }');
  const nested: CanonicalType = { t: "list", of: { t: "list", of: { t: "str" } } };
  const sig = signature([{ t: "str" }, nested, { t: "bytes" }, { t: "bool" }], nested);
  const build = await target.build(dir, sig);
  expect(build.exitCode, build.output).toBe(0);
  const s = str("\ufeffHải Phòng\n\0😀");
  const row = list([str(""), str("x\ry")]);
  const args = [s, list([row]), bytes(Uint8Array.of(0, 255)), bool(true)];
  expect(await target.runCase(dir, sig, { origin: "real", args }, env)).toEqual({
    kind: "return", value: list([row, list([s])]), stdout: "ok\n", mutated: [],
  });
});

it.runIf(rustLinks())("preserves -0 and subnormals, refuses stale executables on failed rebuild", async () => {
  const dir = port("pub fn check(a: Vec<f64>) -> Vec<f64> { a }");
  const floats: CanonicalType = { t: "list", of: { t: "float" } };
  const sig = signature([floats], floats);
  const build = await target.build(dir, sig);
  expect(build.exitCode, build.output).toBe(0);
  const value = list([-0, 0, NaN, Infinity, -Infinity, Number.MIN_VALUE, Number.MAX_VALUE].map(float));
  const run = () => target.runCase(dir, sig, { origin: "real", args: [value] }, env);
  expect(await run()).toMatchObject({ kind: "return", value });
  writeFileSync(join(dir, "port.rs"), "pub fn check(_: Vec<f64>) -> Vec<f64> { false }");
  expect((await target.build(dir, sig)).exitCode).not.toBe(0);
  expect(await run()).toMatchObject({ kind: "missing" });
});

it.runIf(rustLinks())("answers several Cases from one process and leaves out the one that ends it", async () => {
  const dir = port(`pub fn check(s: &str) -> Result<String, (&'static str, String)> {
    println!("saw {s}");
    match s {
      "panic" => panic!("no {s} here"),
      "exit" => std::process::exit(0),
      "err" => Err(("RangeError", s.to_uppercase())),
      _ => Ok(format!("{s}!")),
    }
  }`);
  const sig = signature([{ t: "str" }], { t: "str" });
  const build = await target.build(dir, sig);
  expect(build.exitCode, build.output).toBe(0);
  const cases = ["a", "err", "panic", "b", "exit", "\ud800", "c"].map((s) => ({ origin: "real" as const, args: [str(s)] }));
  const together = await target.runCases!(dir, sig, cases, env);
  expect(together[0]).toEqual({ kind: "return", value: str("a!"), stdout: "saw a\n", mutated: [] });
  expect(together[1]).toEqual({ kind: "throw", error: { kind: "RangeError", message: "ERR" }, stdout: "saw err\n", mutated: [] });
  expect(together[2]).toEqual({ kind: "missing", reason: expect.stringMatching(/^Rust port panicked at port\.rs:4:\d+:\nno panic here$/) });
  expect(together[4]).toBeUndefined();
  for (const i of [0, 1, 2, 3, 5, 6]) expect(together[i], String(i)).toEqual(await target.runCase(dir, sig, cases[i], env));
  expect(await target.runCase(dir, sig, cases[4], env)).toEqual({ kind: "missing", reason: "Rust exited without an outcome" });
  const none = signature([], { t: "str" });
  writeFileSync(join(dir, "port.rs"), 'pub fn check() -> &\'static str { "x" }');
  expect((await target.build(dir, none)).exitCode).toBe(0);
  expect(await target.runCases!(dir, none, [{ origin: "real", args: [] }, { origin: "real", args: [] }], env)).toHaveLength(2);
});

it("rejects invalid wire values, oversized integers, mismatched types and unrepresentable strings", () => {
  for (const [t, v] of [["int", int("9223372036854775808")], ["int", int("-9223372036854775809")],
    ["str", str("\ud800")], ["float", int(0)]] as const) {
    expect(() => encodeRustArg({ t }, v)).toThrow();
  }
  for (const s of ["", "ok\ntrue", "ok\ntrue\nfalse\n", "ok\n1\n", "err\n74696d656f7574\n\n"]) {
    expect(() => decodeRustResult({ t: "bool" }, Buffer.from(s), "")).toThrow();
  }
  for (const [t, v] of [["bytes", bytes(Uint8Array.of(1, 127, 255))], ["int", int("-9223372036854775808")],
    ["int", int("9223372036854775807")]] as const) {
    const data = Buffer.from("ok\n" + encodeRustArg({ t }, v));
    expect(decodeRustResult({ t }, data, "")).toMatchObject({ kind: "return", value: v });
  }
});

it("refuses a directory with both port.rs and Cargo.toml, and one with neither", async () => {
  const dir = port("pub fn check() -> bool { true }");
  writeFileSync(join(dir, "Cargo.toml"), "[workspace]\n");
  expect(await target.build(dir, signature([], { t: "bool" }))).toMatchObject({
    exitCode: 1, output: expect.stringContaining("both port.rs and Cargo.toml"),
  });
  rmSync(join(dir, "port.rs"));
  expect(await target.build(dir, signature([], { t: "bool" }))).toMatchObject({
    exitCode: 1, output: expect.stringContaining("needs src/lib.rs"),
  });
  rmSync(join(dir, "Cargo.toml"));
  expect(await target.build(dir, signature([], { t: "bool" }))).toMatchObject({
    exitCode: 1, output: expect.stringContaining("expected port.rs"),
  });
});

function crate(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "rewa-rust-crate-"));
  dirs.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
}

it.runIf(rustLinks())("checks the library of a Cargo package: modules, crate paths, re-exports and an integer result", async () => {
  const dir = crate({
    "Cargo.toml": '[package]\nname = "p"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\nserde_json = "1"\n',
    "src/lib.rs": "#![forbid(unsafe_code)]\nmod order;\nmod util;\npub use order::check;\n",
    "src/order.rs": "use crate::util::rank;\npub fn check(a: &str, b: &str) -> Result<i32, (&'static str, String)> {\n" +
      '  if a.is_empty() { return Err(("TypeError", "empty".into())); }\n  Ok(rank(a, b))\n}\n',
    "src/util.rs": "pub fn rank(a: &str, b: &str) -> i32 { a.cmp(b) as i32 }\n",
    // The binary needs a dependency; the library alone is compiled.
    "src/bin/calls.rs": "fn main() { let _: serde_json::Value = serde_json::Value::Null; }\n",
  });
  const sig = signature([{ t: "str" }, { t: "str" }], { t: "float" });
  expect(target.portFiles?.(dir)).toEqual(["Cargo.toml", "src/lib.rs", "src/order.rs", "src/util.rs"]);
  const build = await target.build(dir, sig);
  expect(build.exitCode, build.output).toBe(0);
  const run = (...args: string[]) => target.runCase(dir, sig, { origin: "real", args: args.map(str) }, env);
  expect(await run("a", "b")).toMatchObject({ kind: "return", value: float(-1) });
  expect(await run("", "b")).toMatchObject({ kind: "throw", error: { kind: "TypeError", message: "empty" } });
  // A changed module is compiled again, not taken from the library built before.
  writeFileSync(join(dir, "src/util.rs"), "pub fn rank(a: &str, b: &str) -> i32 { b.cmp(a) as i32 }\n");
  expect((await target.build(dir, sig)).exitCode).toBe(0);
  expect(await run("a", "b")).toMatchObject({ kind: "return", value: float(1) });
});

it.runIf(rustLinks())("does not round a wide integer result to an equal float", async () => {
  const dir = port("pub fn check() -> i64 { 9007199254740993 }");
  const sig = signature([], { t: "float" });
  const build = await target.build(dir, sig);
  expect(build.exitCode, build.output).toBe(0);
  expect(await target.runCase(dir, sig, { origin: "real", args: [] }, env)).toMatchObject({ kind: "missing" });
});
