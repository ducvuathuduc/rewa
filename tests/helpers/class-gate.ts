// The gate of a class below tests/fixtures/classes against its Rust port, for the tests that compare methods.

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect } from "vitest";
import { removeTemp } from "../../src/temp.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
export const FIXTURES = join(ROOT, "tests", "fixtures", "classes");
/** A folder of the test file that loads this one. */
export const work = mkdtempSync(join(tmpdir(), "rewa-classes-"));
afterAll(() => removeTemp(work));

export interface Gated {
  units: { api: string; verdict: string; examples?: { call: string; original: string; port: string }[] }[];
  notChecked: { api: string; reason: string }[];
  notes?: string[];
}
let n = 0;
/** The gate of a class against its port, with one piece of the port written in another way. */
export function gated(name: string, change?: [from: string, to: string], pair = "typescript->rust"): [number | null, Record<string, string>, Gated] {
  const port = join(work, `${name}-${++n}`);
  cpSync(join(FIXTURES, `${name}-rust`), port, { recursive: true });
  if (change !== undefined) {
    const text = readFileSync(join(port, "port.rs"), "utf8").replaceAll("\r\n", "\n");
    expect(text.split(change[0])).toHaveLength(2);
    writeFileSync(join(port, "port.rs"), text.replace(...change));
  }
  const r = spawnSync(process.execPath, ["--import", TSX, join(ROOT, "src", "rewa-cli.ts"), "gate", "--pair", pair, "--repo", join(FIXTURES, name), "--port-dir", port, "--approve", "--json"], { cwd: work, encoding: "utf8" });
  if (r.stdout === "") throw new Error(`the gate printed nothing: ${r.stderr.slice(-1_000)}`);
  const answer = JSON.parse(r.stdout) as Gated;
  return [r.status, Object.fromEntries(answer.units.map((u) => [u.api, u.verdict])), answer];
}
export const first = (r: Gated, api: string) => r.units.find((u) => u.api === api)!.examples![0]!;
