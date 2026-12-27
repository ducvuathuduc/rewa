// Ruby and C++ give values to parameters with a default from the left: no input leaves one out and gives a later one.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { createKitSource } from "../../src/adapters/lang/kit.js";
import { kitOf } from "../../src/adapters/lang/kits.js";
import type { Canonical } from "../../src/engine/canonical.js";
import { planCases } from "../../src/engine/fuzzer.js";
import type { UnitSignature } from "../../src/engine/types.js";

const work = mkdtempSync(join(tmpdir(), "rewa-order-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const installed = (id: string): boolean => {
  const { command, args } = kitOf(id)!.toolchain().versionQuery;
  return spawnSync(command, args).status === 0;
};
const signature = (id: string, file: string, symbol: string, code: string): Promise<UnitSignature> => {
  writeFileSync(join(work, file), code);
  return createKitSource(kitOf(id)!).readSignature(work, { file, symbol }, undefined, true);
};
const left = (c: Canonical | undefined): boolean => c?.t === "undefined";
/** How many inputs pass so many of the parameters 1 and 2, the one with a gap last. */
const passed = (sig: UnitSignature): number[] => {
  const calls = planCases(sig, { seed: 1 }).cases.map((c) => c.args);
  return [calls.filter((a) => left(a[1]) && left(a[2])), calls.filter((a) => !left(a[1]) && left(a[2])), calls.filter((a) => !left(a[1]) && !left(a[2])), calls.filter((a) => left(a[1]) && !left(a[2]))].map((c) => c.length);
};
const free = (sig: UnitSignature): UnitSignature => ({ ...sig, params: sig.params.map(({ leavesOutTo: _, ...p }) => p) });

it.runIf(installed("ruby"))("makes no call that Ruby cannot make, and keeps those with a keyword", async () => {
  const doc = "# @param a [String]\n# @param b [String]\n# @param c [Integer]\n# @return [String]\n";
  const label = await signature("ruby", "label.rb", "label", `${doc}def label(a, b = "-", c = 2)\n  a + b + c.to_s\nend\n`);
  const [none, one, both, gap] = passed(label);
  expect(gap).toBe(0);
  expect(Math.min(none!, one!, both!)).toBeGreaterThan(20);
  expect(passed(free(label))[3]).toBeGreaterThan(40);
  const named = await signature("ruby", "named.rb", "named", `${doc}def named(a, b = "-", c: 2)\n  a + b + c.to_s\nend\n`);
  expect(passed(named)[3]).toBeGreaterThan(20);
}, 60_000);

it.runIf(installed("cpp"))("makes no call that C++ cannot make", async () => {
  const label = await signature("cpp", "label.hpp", "label", '#pragma once\n#include <string>\ninline std::string label(const std::string& a, const std::string& b = "-", int c = 2) { return a + b + std::to_string(c); }\n');
  const [none, one, both, gap] = passed(label);
  expect(gap).toBe(0);
  expect(Math.min(none!, one!, both!)).toBeGreaterThan(20);
}, 120_000);
