// `graph next` reads the committed Flat_Index of the date-fns example and ranks what to check next.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Facts } from "../../src/rewa/graph/facts.js";
import type { NextItem } from "../../src/rewa/graph/next.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = join(ROOT, "dist", "rewa-cli.js");
const FLAT = "examples/date-fns-isvalid/rewa.flat.json";
const TIMEOUT = 120_000;

const pre = { ok: existsSync(CLI) && existsSync(join(ROOT, FLAT)), reason: "dist/rewa-cli.js or the Flat_Index is missing; run npm run build first" };
if (!pre.ok) console.warn(`graph-next.test: skipping: ${pre.reason}`);

interface Answer {
  items: NextItem[];
  passed: string[];
  callerGap?: unknown;
}

function run(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8", timeout: TIMEOUT });
  if (r.error !== undefined) throw r.error;
  return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

function next(caller: string, extra: string[] = []): Answer {
  const r = run(["graph", "next", "--caller", caller, "--json", ...extra]);
  expect(r.status, r.out).toBe(0);
  return JSON.parse(r.out) as Answer;
}

describe("graph next answers from the Flat_Index", () => {
  it.skipIf(!pre.ok)(
    "format ranks ISVALID-YEAR1-001 before FORMAT-THROW-001",
    () => {
      const answer = next("format");
      expect(answer.items[0]?.obligation).toBe("ISVALID-YEAR1-001");
      expect(answer.items[1]?.obligation).toBe("FORMAT-THROW-001");
    },
    TIMEOUT,
  );

  it.skipIf(!pre.ok)("lightFormat has no Obligation of its own", () => expect(next("lightFormat").callerGap).toBeDefined(), TIMEOUT);

  it.skipIf(!pre.ok)(
    "intlFormat answers through an inferred edge, so its items are unverified",
    () => {
      const answer = next("intlFormat");
      expect(answer.items.length).toBeGreaterThan(0);
      for (const item of answer.items) expect(item.verified).toBe(false);
    },
    TIMEOUT,
  );

  it.skipIf(!pre.ok)(
    "formatISO answers only with --history",
    () => {
      expect(next("formatISO").items).toHaveLength(0);
      expect(next("formatISO", ["--history"]).items.length).toBeGreaterThan(0);
    },
    TIMEOUT,
  );

  it.skipIf(!pre.ok)(
    "--port legacy lists all three obligations",
    () => {
      expect(next("format", ["--port", "legacy"]).items.map((i) => i.obligation)).toEqual(["ISVALID-RANGE-001", "ISVALID-YEAR1-001", "FORMAT-THROW-001"]);
    },
    TIMEOUT,
  );

  it.skipIf(!pre.ok)("the CALLS edge format -> isValid is static at line 370", () => {
    const facts = JSON.parse(readFileSync(join(ROOT, FLAT), "utf8")) as Facts;
    const edges = facts.edges.filter((e) => e.type === "CALLS" && e.from === "unit:pkgs/core/src/format/index.ts#format" && e.to === "unit:pkgs/core/src/isValid/index.ts#isValid");
    expect(edges.map((e) => ({ kind: e.props.kind, line: e.props.line, current: e.props.current, seeded: e.props.seeded }))).toEqual([
      { kind: "static", line: 370, current: true, seeded: false },
    ]);
  });

  it.skipIf(!pre.ok)(
    "an unknown caller is a usage error",
    () => {
      const r = run(["graph", "next", "--caller", "nope", "--json"]);
      expect(r.status).toBe(2);
      expect(r.out).toMatch(/no SourceUnit "nope"/);
    },
    TIMEOUT,
  );
});
