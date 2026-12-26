// npm 0.2.0-beta.2 was built from an untracked tree; its inline package planner
// (dist/toolkit-cli/repo.js packagePlan) is in no git commit. 0.2.0-beta.3 uses
// src/port-project/analyze.ts. These are the documented planner differences
// (docs/upgrade.md, "Source provenance"), pinned so they cannot drift back.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { packagePlan } from "../../src/port-project/analyze.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
function layout(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "rewa-beta2-delta-"));
  dirs.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

it("plans package.json exports instead of src/index.ts (beta.2 planned internalOnly)", () => {
  const plan = packagePlan(layout({
    "package.json": '{"name":"exp","exports":{".":{"types":"./lib/api.d.ts","import":"./lib/api.js"},"./extra":"./lib/extra.js"}}',
    "lib/api.ts": "export function publicA(x: number): number { return x + 1; }\nexport function publicB(s: string): string { return s.trim(); }",
    "lib/extra.ts": "export function extraC(x: number): number { return x * 2; }",
    "src/index.ts": "export function internalOnly(): number { return 42; }",
  }));
  expect(plan.exports).toEqual(["publicA", "publicB", "./extra#extraC"]);
});

it("counts only runtime exports (beta.2 listed 9 names for 5 runtime exports)", () => {
  const plan = packagePlan(layout({
    "package.json": '{"name":"decl","exports":"./src/index.ts"}',
    "src/index.ts": [
      "export function a(x: number): number { return x; }",
      "export function b(x: number): number { return x + 1; }",
      "export const c = (x: number): number => x * 2;",
      "export class D { v = 1; }",
      "export enum E { One = 1 }",
      "export declare function ghostFn(x: number): number;",
      "export declare const ghostConst: number;",
      "export declare class GhostClass {}",
      "export declare enum GhostEnum { A }",
    ].join("\n"),
  }));
  // An enum is a type of its own in the port, so it is named apart from what a call can reach.
  expect(plan.exports).toEqual(["a", "b", "c", "D"]);
  expect(plan.enums?.map((e) => e.api)).toEqual(["E"]);
  expect(plan.unresolved).toEqual([]);
});

it("keeps alias and default exports as beta.2 did", () => {
  const plan = packagePlan(layout({
    "package.json": '{"name":"alias","exports":"./src/index.ts"}',
    "src/impl.ts": "export function inc(x: number): number { return x + 1; }",
    "src/index.ts": 'import { inc } from "./impl.js";\nfunction twice(x: number): number { return x * 2; }\nexport { twice as double };\nexport { inc as plusOne } from "./impl.js";\nexport default twice;',
  }));
  expect(plan.exports).toEqual(["double", "plusOne", "default"]);
});