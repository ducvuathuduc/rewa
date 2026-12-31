// Untyped numbers of a JavaScript or Python original against integer parameters of a Rust port, and a default argument of Python against a required parameter of a port.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { pythonAvailable, rustLinks } from "../helpers/toolchains.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const work = mkdtempSync(join(tmpdir(), "rewa-whole-defaults-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const put = (name: string, files: Record<string, string>): string => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, name, file)), { recursive: true });
    writeFileSync(join(work, name, file), text);
  }
  return join(work, name);
};

interface Answer {
  units: { api: string; verdict: string }[];
  notChecked: { api: string; reason: string }[];
}

const gate = (pair: string, repo: string, port: string): { status: number | null; answer: Answer; stderr: string } => {
  const r = spawnSync(process.execPath, ["--import", TSX, join(ROOT, "src", "rewa-cli.ts"), "gate", "--pair", pair, "--repo", repo, "--port-dir", port, "--approve", "--json"], { cwd: put("cwd", { "empty.txt": "" }), encoding: "utf8" });
  return { status: r.status, answer: JSON.parse(r.stdout || "{}") as Answer, stderr: r.stderr };
};

const CRATE = '[package]\nname = "port"\nversion = "0.1.0"\nedition = "2021"\n';
const crate = (code: string): Record<string, string> => ({ "Cargo.toml": CRATE, "src/lib.rs": code });

it.runIf(rustLinks())("passes a right Rust port with usize or i64 for an untyped JavaScript number, and fails a wrong one", () => {
  const repo = put("js-number", { "index.js": "export function twice(indent) { return indent * 2; }\n" });
  for (const [name, ty] of [["usize", "usize"], ["i64", "i64"]] as const) {
    const right = gate("typescript->rust", repo, put(`js-${name}`, crate(`pub fn twice(indent: ${ty}) -> ${ty} { indent * 2 }\n`)));
    expect(right.answer.notChecked).toEqual([]);
    expect(right.answer.units.map((u) => [u.api, u.verdict])).toEqual([["twice", "parity"]]);
    expect(right.status).toBe(0);
  }
  const wrong = gate("typescript->rust", repo, put("js-wrong", crate("pub fn twice(indent: usize) -> usize { indent * 2 + 1 }\n")));
  expect(wrong.answer.units.map((u) => [u.api, u.verdict])).toEqual([["twice", "failed"]]);
  expect(wrong.status).toBe(1);
}, 240_000);

it.runIf(pythonAvailable() && rustLinks())("passes a right Rust port with usize for an untyped Python number, and fails a wrong one", () => {
  const repo = put("py-number", { "util.py": "def twice(indent):\n    return indent * 2\n" });
  const right = gate("python->rust", repo, put("py-usize", crate("pub fn twice(indent: usize) -> usize { indent * 2 }\n")));
  expect(right.answer.notChecked).toEqual([]);
  expect(right.answer.units.map((u) => [u.api, u.verdict])).toEqual([["twice", "parity"]]);
  expect(right.status).toBe(0);
  const wrong = gate("python->rust", repo, put("py-wrong", crate("pub fn twice(indent: usize) -> usize { indent * 2 + 1 }\n")));
  expect(wrong.answer.units.map((u) => [u.api, u.verdict])).toEqual([["twice", "failed"]]);
  expect(wrong.status).toBe(1);
}, 240_000);

it.runIf(pythonAvailable() && rustLinks())("gives a Rust port a Python default argument when the call leaves it out, and still fails a wrong one", () => {
  const repo = put("py-default", { "util.py": 'def json_safe(value: str, content_type: str = "application/octet-stream") -> str:\n    return f"{content_type}:{value}"\n' });
  const right = gate("python->rust", repo, put("default-right", crate('pub fn json_safe(value: &str, content_type: &str) -> String { format!("{}:{}", content_type, value) }\n')));
  expect(right.answer.notChecked).toEqual([]);
  expect(right.answer.units.map((u) => [u.api, u.verdict])).toEqual([["json_safe", "parity"]]);
  expect(right.status).toBe(0);
  const wrong = gate("python->rust", repo, put("default-wrong", crate('pub fn json_safe(value: &str, content_type: &str) -> String { format!("{}:{}", value, content_type) }\n')));
  expect(wrong.answer.units.map((u) => [u.api, u.verdict])).toEqual([["json_safe", "failed"]]);
  expect(wrong.status).toBe(1);
  // A port parameter that takes a missing value still gets undefined, so its own default is compared.
  const wrongOption = gate("python->rust", repo, put("default-wrong-option", crate('pub fn json_safe(value: &str, content_type: Option<&str>) -> String { format!("{}:{}", content_type.unwrap_or("x"), value) }\n')));
  expect(wrongOption.answer.units.map((u) => [u.api, u.verdict])).toEqual([["json_safe", "failed"]]);
  expect(wrongOption.status).toBe(1);
}, 240_000);
