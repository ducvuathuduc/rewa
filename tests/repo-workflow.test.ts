import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createTwinportMcp } from "../src/mcp/server.js";
import { packagePlan, comparePackage } from "../src/toolkit-cli/repo.js";

let root: string;
beforeEach(() => {
  root = join(mkdtempSync(join(tmpdir(), "rewa-repo-")), "source");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "sample", bin: { sample: "./dist/cli.js" } }),
  );
  writeFileSync(
    join(root, "src", "index.ts"),
    [
      'export { default as convert } from "./convert.js";',
      'export type * from "./types.js";',
      "export const ZERO = 0;",
    ].join("\n"),
  );
  writeFileSync(
    join(root, "src", "convert.ts"),
    [
      "function convert(a: string): string;",
      "function convert(a: number): number;",
      "function convert(a: unknown) { return a; }",
      "export default convert;",
    ].join("\n"),
  );
});
afterEach(() => rmSync(dirname(root), { recursive: true, force: true }));

it("uses the public name of an overloaded default, excludes type exports and includes bins via read-only MCP", async () => {
  const mcp = createTwinportMcp({
    approved: false,
    runsDir: join(dirname(root), "runs"),
    cwd: root,
    keyValues: [],
    log: () => {},
  });
  try {
    const args = { repoRoot: ".", pair: "typescript->go" };
    const result = await mcp.handleCall("plan", { ...args, scope: "package" });
    expect(result.structuredContent).toMatchObject({
      status: "ok",
      exports: ["convert", "ZERO"],
      bins: ["sample"],
      unresolved: [],
    });
    writeFileSync(join(root, "config.json"), "{}");
    const record = await mcp.handleCall("record", {
      ...args,
      unit: "src/convert.ts#default",
      configPath: "config.json",
    });
    expect(
      record.structuredContent,
      JSON.stringify(record.structuredContent),
    ).toMatchObject({
      status: "approval required",
      ruleId: "G-GATE-7",
      next: expect.stringContaining("No per-call approval"),
    });
    expect(existsSync(join(root, "go-port"))).toBe(false);
  } finally {
    await mcp.close();
  }
});

it("refuses package scope for pairs other than typescript->go instead of returning the Go plan", async () => {
  const mcp = createTwinportMcp({ approved: false, runsDir: join(dirname(root), "runs"), cwd: root, keyValues: [], log: () => {} });
  try {
    for (const pair of ["typescript->rust", "javascript->typescript"]) {
      const result = await mcp.handleCall("plan", { repoRoot: ".", pair, scope: "package" });
      const body = JSON.stringify(result.structuredContent);
      expect(body).toContain("support typescript->go only");
      expect(body).not.toContain("go-port");
    }
  } finally {
    await mcp.close();
  }
});

it("rejects missing APIs, missing CLI calls, extra rows and changed outputs", () => {
  const plan = packagePlan(root);
  const left = join(root, "left.jsonl"),
    right = join(root, "right.jsonl");
  const rows = ["ZERO", "convert", "cli:sample"].map((api, i) =>
    JSON.stringify({ api, id: "case", value: i }),
  );
  writeFileSync(left, rows.join("\n"));
  expect(() => comparePackage(plan, left, left)).toThrow("separate");
  const compare = (actual: string[]) => {
    writeFileSync(right, actual.join("\n"));
    return comparePackage(plan, left, right);
  };
  expect(compare([...rows].reverse())).toMatchObject({
    matched: true,
    expected: 3,
  });
  const state = JSON.stringify({ api: "sequence", id: "order", value: [1, 2], calls: 2 });
  writeFileSync(left, [...rows, state].join("\n"));
  expect(compare([...rows, state])).toMatchObject({ matched: true, supplementary: ["sequence"] });
  expect(compare([...rows, state.replace('"calls":2', '"calls":3')]).matched).toBe(false);
  expect(compare([...rows.slice(1), state])).toMatchObject({ matched: false, uncovered: ["ZERO"] });
  writeFileSync(left, rows.join("\n"));
  expect(compare(rows.slice(1))).toMatchObject({
    matched: false,
    uncovered: ["ZERO"],
  });
  expect(compare(rows.slice(0, 2))).toMatchObject({
    matched: false,
    uncovered: ["cli:sample"],
  });
  expect(compare([...rows, rows[1].replace("case", "other")]).matched).toBe(
    false,
  );
  expect(compare([rows[0], rows[1], rows[2].replace(":2", ":3")]).matched).toBe(
    false,
  );
  expect(() => compare([...rows, rows[1]])).toThrow("Duplicate");
  expect(() => compare(["{}"])).toThrow("Expected");
  writeFileSync(left, rows[1]);
  expect(compare([rows[1]]).matched).toBe(false);
});

it("never treats unknown star exports, subpaths, or an empty API as covered", () => {
  const left = join(root, "left"),
    right = join(root, "right");
  writeFileSync(left, "");
  writeFileSync(right, "");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ exports: { "./sub": "./dist/sub.js" } }),
  );
  writeFileSync(join(root, "src", "index.ts"), 'export * from "./sub.js";');
  const plan = packagePlan(root);
  expect(plan.unresolved).toHaveLength(2);
  expect(comparePackage(plan, left, right).matched).toBe(false);
  expect(comparePackage({ ...plan, unresolved: [] }, left, right).matched).toBe(
    false,
  );
  writeFileSync(join(root, "src", "index.ts"), "export const incomplete = ;");
  expect(() => packagePlan(root)).toThrow("Cannot parse");
});
