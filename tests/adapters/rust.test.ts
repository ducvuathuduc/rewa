import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

it("refuses a Cargo project instead of silently compiling a different port.rs", async () => {
  const dir = port("pub fn check() -> bool { true }");
  writeFileSync(join(dir, "Cargo.toml"), "[workspace]\n");
  expect(await target.build(dir, signature([], { t: "bool" }))).toMatchObject({
    exitCode: 1, output: expect.stringContaining("Cargo projects unsupported"),
  });
});
