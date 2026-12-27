/** `rewa evidence show`: five differing calls, one clipped line each; `--json` has the whole values. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { str } from "../../src/engine/canonical.js";
import type { Divergence } from "../../src/engine/types.js";
import { REWA } from "../../src/product.js";
import { REWA_COMMANDS, run } from "../../src/toolkit-cli.js";

const ID = "ev:lib.pad.ts-go:PAD-001:g1";
let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "rewa-evidence-"));
  mkdirSync(join(root, "runs", "check-1"), { recursive: true });
  const returns = (v: string) => ({ kind: "return" as const, value: str(v), stdout: "", mutated: [] });
  const cases = Array.from({ length: 12 }, (_, i): Divergence => {
    const long = `${i}\n${"a".repeat(10_000)}`;
    return { case: [str(long)], origin: "generated", zone: "UTC", locale: "en-US", kind: "value", fields: ["value"], source: returns(`${long}x`), target: returns(`${long}y`) };
  });
  writeFileSync(join(root, "runs", "check-1", "groups.json"), JSON.stringify({ [ID]: { obligation: "PAD-001", class: "value", cases } }));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

async function show(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await run(["evidence", "show", ID, ...argv], { out: (t) => (out += t), err: (t) => (err += t) }, REWA, () => "0.0.0", { commands: REWA_COMMANDS, context: { cwd: root } });
  return { code, out, err };
}

it("prints five short lines and the command for the next page", async () => {
  const { code, out } = await show();
  expect(code).toBe(0);
  const lines = out.split("\n");
  expect(lines[0]).toBe("PAD-001   value   12 cases, 1 to 5");
  const cases = lines.filter((l) => l.startsWith("  ("));
  expect(cases).toHaveLength(5);
  // The two answers differ only in their last letter, which stays visible.
  for (const l of cases) expect(l).toMatch(/^ {2}\("\d\\na+ \.\.\. a+\.\.\. {3}original returns \.\.\.a+ \.\.\. a+x" \(10,003 characters\), port returns \.\.\.a+ \.\.\. a+y" \(10,003 characters\)$/);
  expect(out.length).toBeLessThan(2_000);
  expect(out).toContain(`Next page: rewa evidence show ${ID} --page 2\n`);
  expect(out).toContain("Whole values: add --json, or read runs/check-1/groups.json\n");
});

it("ends at the last page and pages the same cases as JSON", async () => {
  const last = await show("--page", "3");
  expect(last.out).toMatch(/12 cases, 11 to 12\n/);
  expect(last.out).not.toContain("Next page");
  const page = JSON.parse((await show("--page", "3", "--json")).out) as { page: number; pages: number; total: number; cases: { input: { v: string }[] }[] };
  expect(page).toMatchObject({ page: 3, pages: 3, total: 12 });
  expect(page.cases.map((c) => c.input[0]!.v.length)).toEqual([10_003, 10_003]);
  expect(JSON.parse((await show("--page-size", "20", "--json")).out)).toMatchObject({ pages: 1, cases: { length: 12 } });
  expect((await show("--page-size", "10")).out).toContain(`--page 2 --page-size 10\n`);
});

it("refuses a page that does not exist", async () => {
  expect(await show("--page", "4")).toMatchObject({ code: 2, out: "", err: "rewa evidence show: page 4 is past the last page 3\n" });
  expect(await show("--page-size", "51")).toMatchObject({ code: 2, out: "" });
});
