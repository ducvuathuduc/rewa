/**
 * Fuzzer example suite (task 9.2): the exact Edge_Set values as each reaches
 * its parameter, the integer tuples on the first two `int` parameters, the
 * seed and case-budget bounds with their rejection messages, the Fuzzer counts
 * in the Parity_Report, the shrunk Case recorded into the Trace_File with the
 * digest recomputed, the unrepresentable listing per Type_Map, and golden
 * Cases for seed 1 compared byte for byte (cross-machine determinism).
 * Requirements 7.2-7.10. Core paths already covered by fuzzer.core.test.ts and
 * shrinker.core.test.ts are not repeated here.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TypeMapRow } from "../../src/adapters/types.js";
import { AuditLog } from "../../src/audit.js";
import { type Canonical, compareArgsSize, datetime, float, int } from "../../src/engine/canonical.js";
import { type EngineRunOptions, runEngine } from "../../src/engine/engine-run.js";
import { Fuzzer, SIGNS, planCases, validateFuzzOptions } from "../../src/engine/fuzzer.js";
import { argsText } from "../../src/engine/parity-report.js";
import { ConfigError } from "../../src/engine/pinned-env.js";
import type { RunConfig } from "../../src/engine/run-config.js";
import { Sandbox } from "../../src/engine/sandbox.js";
import { parseTrace, traceDigest } from "../../src/engine/trace-codec.js";
import type { CanonicalType, PinnedEnv, UnitSignature } from "../../src/engine/types.js";
import {
  type FixtureProject,
  FixtureLog,
  addUnit,
  createFixtureSource,
  createFixtureTarget,
  fixtureErrorMap,
  fixtureTypeMap,
} from "../helpers/fixture-adapters.js";

const INT: CanonicalType = { t: "int" };
const FLOAT: CanonicalType = { t: "float" };
const STR: CanonicalType = { t: "str" };
const DATETIME: CanonicalType = { t: "datetime" };
const BOOL: CanonicalType = { t: "bool" };

const sig = (...types: CanonicalType[]): UnitSignature => ({
  unit: { file: "src/u.fx", symbol: "f" },
  params: types.map((type, i) => ({ name: `p${i}`, type })),
  returns: { t: "null" },
});

const at = (plan: ReturnType<typeof planCases>, from: number, to: number, pos: number): Canonical[] =>
  plan.planned.slice(from, to).map((p) => p.case.args[pos]);

// ---------------------------------------------------------------------------
// Edge_Set values (Requirements 7.2-7.5), as they reach the parameter

describe("Edge_Set values in the plan", () => {
  it("puts every integer edge, in order, into an int parameter (7.2)", () => {
    const plan = planCases(sig(BOOL, INT), { seed: 1, caseBudget: 0 });
    expect(plan.summary).toEqual({ seed: 1, edgeCases: 10, tupleCases: 0, randomCases: 0, unrepresentable: 0 });
    const expected = [
      0n, 1n, -1n, -2147483648n, 2147483647n, -9223372036854775808n, 9223372036854775807n,
      2n ** 53n - 1n, 2n ** 53n, 2n ** 53n + 1n,
    ].map((v) => int(v));
    expect(at(plan, 0, 10, 1)).toEqual(expected);
    expect(plan.planned.every((p) => p.kind === "edge" && p.param === 1 && p.case.args[0].t === "bool")).toBe(true);
  });

  it("puts every float edge, in order, into a float parameter, keeping -0 and NaN (7.3)", () => {
    const plan = planCases(sig(FLOAT), { seed: 1, caseBudget: 0 });
    const expected = [0, -0, NaN, Infinity, -Infinity, 5e-324, 1.7976931348623157e308, 0.1, 0.5, 1.5, 2.5, -0.5, 2.675, 1e21,
    1, -1, 2, 10, 100, -2.5, 1.005, 1e-7, 123456789.125, 2147483648, 4294967295, 9007199254740991, 1e16];
    expect(plan.planned).toHaveLength(27);
    expect(at(plan, 0, 27, 0)).toEqual(expected.map((n) => float(n)));
    // 5e-324 is the smallest subnormal and 1.7976931348623157e308 the largest finite value.
    expect(at(plan, 5, 7, 0)).toEqual([float(Number.MIN_VALUE), float(Number.MAX_VALUE)]);
    expect(at(plan, 0, 2, 0).map((c) => (c as { v: string }).v)).toEqual(["0", "-0"]);
  });

  it("puts every string edge, in order, into a str parameter (7.4)", () => {
    const plan = planCases(sig(STR), { seed: 1, caseBudget: 0 });
    const strs = at(plan, 0, 6, 0).map((c) => (c as { v: string }).v);
    // The 45 of the Edge_Set, and the text with all signs.
    expect(plan.planned).toHaveLength(46);
    expect(strs[0]).toBe("");
    expect(strs[1]).toBe("\u0020");
    // Decomposed "Việt": "e", U+0323, U+0302; not the precomposed U+1EC7.
    expect(strs[2]).toBe("Vi" + "e\u0323\u0302" + "t");
    expect(strs[2]).not.toBe(strs[2].normalize("NFC"));
    expect(strs[3]).toBe(String.fromCodePoint(0x1f600));
    expect([...strs[4]].map((ch) => ch.codePointAt(0))).toEqual([0x5e9, 0x5dc, 0x5d5, 0x5dd]);
    expect(strs[5]).toBe("a".repeat(10_000));
    // Notations of numbers that languages read differently.
    const rest = at(plan, 6, 45, 0).map((c) => (c as { v: string }).v);
    for (const s of ["0x10", "1e3", "1_000", " 12 ", "12px", "Infinity", ".5"]) expect(rest).toContain(s);
  });

  it("puts every date-time edge, in order, into a datetime parameter with its zone (7.5)", () => {
    const plan = planCases(sig(DATETIME), { seed: 1, caseBudget: 0 });
    expect(at(plan, 0, 8, 0)).toEqual([
      datetime(0),
      datetime(Date.UTC(2024, 1, 29)),
      datetime(-1),
      datetime(Date.UTC(2026, 2, 8, 7), "America/New_York"),
      datetime(Date.UTC(2026, 10, 1, 6), "America/New_York"),
      datetime(Date.UTC(2026, 2, 29, 1), "Europe/Berlin"),
      datetime(Date.UTC(2026, 9, 25, 1), "Europe/Berlin"),
      datetime(253402300800000),
    ]);
    expect(new Date(-1).toISOString()).toBe("1969-12-31T23:59:59.999Z");
    expect(new Date(253402300800000).toISOString()).toBe("+010000-01-01T00:00:00.000Z");
  });

  it("runs the Edge_Sets parameter by parameter and gives the other types random values only (7.6)", () => {
    const others: CanonicalType[] = [
      BOOL, { t: "null" }, { t: "undefined" }, { t: "bytes" }, { t: "decimal" },
      { t: "list", of: INT }, { t: "map", key: STR, value: FLOAT }, { t: "set", of: STR },
    ];
    const plan = planCases(sig(STR, ...others, FLOAT), { seed: 2, caseBudget: 3 });
    expect(plan.summary).toMatchObject({ edgeCases: 45 + 2 + 27, tupleCases: 0, randomCases: 3 });
    expect(plan.planned.filter((p) => p.kind === "edge").map((p) => p.param)).toEqual([
      ...Array(45).fill(0),
      // A list has no Edge_Set; it gets a short and a long list with repeated elements.
      ...Array(2).fill(6),
      ...Array(27).fill(others.length + 1),
    ]);
  });
});

describe("lists", () => {
  const NAMED: CanonicalType = { t: "map", key: STR, value: { t: "union", of: [STR, INT] }, object: true, fields: [{ name: "name", type: STR }, { name: "age", type: INT }] } as CanonicalType;

  it("come short and long, with a repeat that is no neighbour", () => {
    for (const of of [INT, STR, NAMED]) {
      const plan = planCases(sig({ t: "list", of }), { seed: 3, caseBudget: 0 });
      const lists = plan.planned.filter((p) => p.kind === "edge").map((p) => (p.case.args[0] as { v: Canonical[] }).v);
      expect(lists.map((l) => l.length)).toEqual([3, 24]);
      for (const l of lists) expect(l.at(-1)).toEqual(l[0]);
      // An unstable sort by one property only shows when two elements share it and differ elsewhere.
      expect(new Set(lists[1].map((v) => JSON.stringify(v))).size).toBeLessThan(24);
    }
  });

  it("hold an edge value beside plain ones, NaN as the last", () => {
    const plan = planCases(sig({ t: "list", of: FLOAT }), { seed: 3, caseBudget: 0 });
    const lists = plan.planned.filter((p) => p.kind === "related").map((p) => (p.case.args[0] as { v: { v: string }[] }).v);
    expect(lists.map((l) => l.length)).toEqual([3, 3, 2, 3, 3]);
    expect(lists.map((l) => l[1].v)).toEqual(["0", "-0", "nan", "inf", "-inf"]);
  });

  it("keep the declared shape of an object when one property of a repeat changes", () => {
    const plan = planCases(sig({ t: "list", of: NAMED }), { seed: 4, caseBudget: 40 });
    const people = plan.planned.flatMap((p) => (p.case.args[0] as { v: Canonical[] }).v);
    expect(people.length).toBeGreaterThan(60);
    for (const p of people) expect((p as { v: [Canonical, Canonical][] }).v.map(([k, v]) => [(k as { v: string }).v, v.t])).toEqual([["name", "str"], ["age", "int"]]);
  });
});

describe("literal types", () => {
  it("are the only values passed", () => {
    const only = (type: CanonicalType): string[] => [...new Set(planCases(sig(type), { seed: 5, caseBudget: 60 }).cases.map((c) => String((c.args[0] as { v: unknown }).v)))].sort();
    expect(only({ t: "str", values: ["asc", "desc"] })).toEqual(["asc", "desc"]);
    expect(only({ t: "bool", values: ["true"] })).toEqual(["true"]);
    expect(only({ t: "float", values: ["4", "8"] }).map(Number)).toEqual([4, 8]);
    expect(only({ t: "int", values: ["-1", "1"] })).toEqual(["-1", "1"]);
  });
});

describe("a second seed", () => {
  it("adds a quarter as many random Cases and changes nothing else", () => {
    const one = planCases(sig(STR, INT), { seed: 1, caseBudget: 40 });
    const two = planCases(sig(STR, INT), { seed: 1, caseBudget: 40, secondSeed: 99 });
    expect(two.planned.slice(0, one.planned.length)).toEqual(one.planned);
    expect(two.summary.randomCases).toBe(50);
    const added = two.planned.slice(one.planned.length);
    expect(added.map((p) => p.case.seed)).toEqual(Array(10).fill(99));
    expect(planCases(sig(STR, INT), { seed: 1, caseBudget: 40, secondSeed: 100 }).planned.slice(one.planned.length)).not.toEqual(added);
  });
});

describe("strings a program needs", () => {
  it("reach every text parameter once", () => {
    const plan = planCases(sig(STR, INT, STR), { seed: 1, caseBudget: 0, dictionary: { params: [], strings: [], edges: ["\u0130", "abc"] } });
    for (const i of [0, 2]) expect(plan.planned.filter((p) => p.kind === "edge" && p.param === i && (p.case.args[i] as { v: string }).v === "\u0130")).toHaveLength(1);
    // "abc" is in the Edge_Set already.
    expect(plan.planned.filter((p) => p.param === 0 && p.kind === "edge")).toHaveLength(46);
  });
});

// ---------------------------------------------------------------------------
// Integer tuples (Requirement 7.2)

describe("integer tuples", () => {
  const TUPLES = [[int(-5), int(3)], [int(5), int(-3)], [int(-5), int(-3)], [int(5), int(0)]];

  it("apply to the first two int parameters only, even with a third", () => {
    const plan = planCases(sig(FLOAT, INT, STR, INT, INT), { seed: 1, caseBudget: 0 });
    expect(plan.summary).toMatchObject({ edgeCases: 27 + 10 + 45 + 10 + 10 + 4, tupleCases: 4 });
    const tuples = plan.planned.filter((p) => p.kind === "tuple");
    expect(tuples.map((p) => [p.case.args[1], p.case.args[3]])).toEqual(TUPLES);
    // The third int parameter keeps its seeded random value.
    expect(tuples.every((p) => p.case.args[4].t === "int")).toBe(true);
    expect(tuples.map((p) => p.param)).toEqual([undefined, undefined, undefined, undefined]);
    // Tuples follow every edge Case and come before the random Cases.
    expect(plan.planned.findIndex((p) => p.kind === "tuple")).toBe(27 + 10 + 45 + 10 + 10);
  });

  it("are absent with fewer than two parameters declared exactly int", () => {
    for (const s of [
      sig(INT),
      sig(INT, FLOAT),
      sig(INT, { t: "union", of: [INT, { t: "null" }] }),
      sig(INT, { t: "list", of: INT }),
    ]) {
      const plan = planCases(s, { seed: 1, caseBudget: 1 });
      expect(plan.summary.tupleCases).toBe(0);
      expect(plan.planned.some((p) => p.kind === "tuple")).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Seed and case budget bounds (Requirements 7.6, 7.10)

describe("seed and case budget bounds", () => {
  it("accepts the bounds and defaults the budget to 200", () => {
    expect(planCases(sig(BOOL), { seed: 0 }).summary).toMatchObject({ seed: 0, randomCases: 200 });
    expect(planCases(sig(BOOL), { seed: 4_294_967_295, caseBudget: 0 }).planned).toEqual([]);
    const max = planCases(sig(BOOL), { seed: 1, caseBudget: 100_000 });
    expect(max.summary.randomCases).toBe(100_000);
    expect(max.cases).toHaveLength(100_000);
    expect(new Fuzzer({ seed: 1 }).opts.caseBudget).toBe(200);
  });

  it("rejects each out-of-range or non-integer value with the value and the allowed range", () => {
    for (const caseBudget of [-1, 100_001, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "200"]) {
      const issues = validateFuzzOptions({ seed: 1, caseBudget });
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ field: "caseBudget", rule: "must be an integer from 0 to 100,000" });
      expect(issues[0].value).toBe(typeof caseBudget === "string" ? JSON.stringify(caseBudget) : String(caseBudget));
    }
    for (const seed of [-1, 4_294_967_296, 0.5, Number.NaN, "1", undefined]) {
      const issues = validateFuzzOptions({ seed, caseBudget: 10 });
      expect(issues).toHaveLength(1);
      expect(issues[0]).toMatchObject({ field: "fuzzSeed", rule: "must be an integer from 0 to 4294967295" });
    }
    expect(validateFuzzOptions({ seed: 0, caseBudget: 0 })).toEqual([]);
  });

  it("throws one ConfigError naming both rejected values, exit code 1, before any Case exists", () => {
    let err: unknown;
    try {
      planCases(sig(INT), { seed: -7, caseBudget: 100_001 });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const ce = err as ConfigError;
    expect(ce.exitCode).toBe(1);
    expect(ce.message).toBe(
      "invalid run configuration:\n" +
        "  caseBudget: must be an integer from 0 to 100,000; rejected value: 100001\n" +
        "  fuzzSeed: must be an integer from 0 to 4294967295; rejected value: -7",
    );
    expect(() => new Fuzzer({ seed: 4_294_967_296 })).toThrow("fuzzSeed: must be an integer from 0 to 4294967295; rejected value: 4294967296");
  });
});

// ---------------------------------------------------------------------------
// Engine runs with the fixture Adapter_Pair

const ENV: PinnedEnv = {
  instant: "2026-01-15T12:00:00.000Z",
  zones: ["UTC", "Asia/Ho_Chi_Minh"],
  locales: ["vi-VN"],
  seed: 1,
  vars: {},
  defaults: ["instant", "seed", "vars"],
};

const INT32: TypeMapRow[] = fixtureTypeMap().map((row) =>
  row.canonical === "int" ? { ...row, target: "int32", targetIntRange: { min: "-2147483648", max: "2147483647" } } : row,
);

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "twinport-fuzzer-"));
  mkdirSync(join(root, "source"));
  mkdirSync(join(root, "harness"));
  mkdirSync(join(root, "port"));
  writeFileSync(join(root, "port", "math.fx"), "fn add(a, b) = a + b\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function options(
  project: FixtureProject,
  symbol: string,
  o: { runId?: string; config?: Partial<RunConfig>; typeMap?: TypeMapRow[]; log?: FixtureLog } & Omit<Partial<EngineRunOptions>, "config"> = {},
): EngineRunOptions {
  const { runId = "run-1", config = {}, typeMap = fixtureTypeMap(), log = new FixtureLog(), ...over } = o;
  const audit = new AuditLog(join(root, "runs", runId, "audit.jsonl"), runId, []);
  const sandbox = Sandbox.open({
    runId,
    runsDir: join(root, "runs"),
    sourceDir: join(root, "source"),
    allowedHosts: [],
    approved: true,
    dryRun: false,
    harnessDir: join(root, "harness"),
    audit,
  });
  return {
    unit: { file: "src/math.fx", symbol },
    repoRoot: join(root, "source"),
    source: createFixtureSource(project, log),
    target: createFixtureTarget(project, {}, log),
    portDir: join(root, "port"),
    pair: { pair: "fixsrc->fixtgt", typeMap, errorMap: fixtureErrorMap() },
    config: { pinned: ENV, caseBudget: 3, fuzzSeed: 7, floatTolerance: {}, messageMatching: [], ...config },
    sandbox,
    commit: "0".repeat(40),
    toolchain: { name: "fixsrc", version: "1.0.0" },
    sieConfigured: false,
    keyValues: [],
    ...over,
  };
}

const tracesDir = (runId = "run-1") => join(root, "runs", runId, "output", "traces");

describe("Fuzzer in the engine run", () => {
  it("stops on an invalid seed or budget before any adapter runs a Case and writes no Trace_File (7.10)", async () => {
    const project = { units: [addUnit("add")] };
    for (const [runId, config] of [
      ["run-seed", { fuzzSeed: 4_294_967_296 }],
      ["run-budget", { caseBudget: -1 }],
    ] as const) {
      const log = new FixtureLog();
      await expect(runEngine(options(project, "add", { runId, config, log }))).rejects.toThrow(ConfigError);
      expect(log.calls).toEqual([]);
      expect(log.builds).toEqual([]);
      expect(existsSync(tracesDir(runId))).toBe(false);
    }
  });

  it("states the seed, the Edge_Set Case count and the random Case count in the Parity_Report (7.6)", async () => {
    const project = { units: [addUnit("add")] };
    const r = await runEngine(options(project, "add", { config: { fuzzSeed: 4_294_967_295, caseBudget: 0 } }));
    if (r.status !== "verdict") throw new Error(r.message);
    const json = JSON.parse(readFileSync(r.files.reportJson, "utf8"));
    expect(json.seed).toBe(4_294_967_295);
    expect(json.fuzz).toEqual({ seed: 4_294_967_295, edgeCases: 24, tupleCases: 4, relatedCases: 1, randomCases: 0, unrepresentable: 0 });
    // 24 Edge_Set Cases, 1 with equal arguments and 2 Real_Inputs, under 2 zones.
    expect(json.counts).toMatchObject({ real: 4, generated: 50 });
    const md = readFileSync(r.files.reportMarkdown, "utf8");
    expect(md).toContain("- Fuzzer seed: 4294967295\n");
    expect(md).toContain("## Fuzzer\n\nSeed 4294967295: 24 Edge_Set Cases (4 integer tuples), 0 random Cases, 0 unrepresentable.\n");
  });

  it("records the shrunk Case into the Trace_File, recomputes the digest and lists both Cases (7.7)", async () => {
    const project = { units: [addUnit("mutant", { target: { kind: "mutant" } })] };
    const plain = await runEngine(options(project, "mutant", { runId: "run-plain", shrink: false }));
    const shrunkRun = await runEngine(options(project, "mutant", { runId: "run-shrink", shrink: { maxCases: 1 } }));
    if (plain.status !== "verdict" || shrunkRun.status !== "verdict") throw new Error("engine run did not give a verdict");
    expect(plain.report.divergences.some((d) => d.shrunkFrom !== undefined)).toBe(false);

    const rep = shrunkRun.report;
    const shrunk = rep.divergences.filter((d) => d.shrunkFrom !== undefined);
    expect(shrunk).toHaveLength(1);
    const s = shrunk[0];
    // The original Case is listed too, unshrunk, and the shrunk Case is smaller.
    const original = rep.divergences.find((d) => d.shrunkFrom === undefined && JSON.stringify(d.case) === JSON.stringify(s.shrunkFrom));
    expect(original).toBeDefined();
    expect(compareArgsSize(s.case, s.shrunkFrom!)).toBeLessThan(0);
    expect(s.fields).toContain(original!.fields[0]);

    // The Trace_File holds the plain run's entries plus the shrunk Case once per zone.
    const plainText = readFileSync(plain.tracePath!, "utf8");
    const text = readFileSync(shrunkRun.tracePath!, "utf8");
    const plainLines = plainText.split("\n").slice(1, -1);
    const lines = text.split("\n").slice(1, -1);
    expect(lines).toHaveLength(plainLines.length + 2);
    expect(lines.slice(0, plainLines.length)).toEqual(plainLines);
    const parsed = parseTrace(text);
    if (!parsed.ok) throw new Error(parsed.error.message);
    const added = parsed.entries.slice(-2);
    expect(added.map((e) => [e.origin, e.zone, JSON.stringify(e.args)])).toEqual([
      ["generated", "UTC", JSON.stringify(s.case)],
      ["generated", "Asia/Ho_Chi_Minh", JSON.stringify(s.case)],
    ]);
    // Digest recomputed over every entry line, the new ones included.
    expect(traceDigest(plainLines)).toBe(plain.report.traceDigest);
    expect(traceDigest(lines)).toBe(rep.traceDigest);
    expect(parsed.meta.digest).toBe(rep.traceDigest);
    expect(rep.traceDigest).not.toBe(plain.report.traceDigest);
    expect(rep.counts.generated).toBe(plain.report.counts.generated + 2);

    const md = readFileSync(shrunkRun.files.reportMarkdown, "utf8");
    expect(md).toContain(`- Input: \`${argsText(s.case)}\``);
    expect(md).toContain(`- Shrunk from: \`${argsText(s.shrunkFrom!)}\``);
    expect(md).toContain(`- Input: \`${argsText(s.shrunkFrom!)}\``);
  });

  it("lists each unrepresentable value with its target type and never sends it to the target (7.8)", async () => {
    const project = { units: [addUnit("add")] };
    const log = new FixtureLog();
    const r = await runEngine(options(project, "add", { typeMap: INT32, log, config: { caseBudget: 5 } }));
    if (r.status !== "verdict") throw new Error(r.message);
    expect(r).toMatchObject({ verdict: "failed", failingCheck: "divergence" });
    expect(r.report.fuzz).toMatchObject({ edgeCases: 24, randomCases: 5 + 2, unrepresentable: 10 });

    const tooWide = ["-9223372036854775808", "9223372036854775807", "9007199254740991", "9007199254740992", "9007199254740993"];
    const listed = r.report.divergences
      .filter((d) => d.kind === "unrepresentable" && d.zone === "UTC")
      .map((d) => d.detail!.unrepresentable!);
    expect(listed.map((u) => [u.name, u.path, u.valueText])).toEqual([
      ...tooWide.map((v) => ["a", "args[0]", `{"t":"int","v":"${v}"}`]),
      ...tooWide.map((v) => ["b", "args[1]", `{"t":"int","v":"${v}"}`]),
    ]);
    expect(listed.every((u) => u.targetType === "int32" && u.rule === "outside the int32 range -2147483648 to 2147483647")).toBe(true);

    const sent = log.calls.filter((c) => c.side === "target").flatMap((c) => c.args.map((a) => (a as { v: string }).v));
    expect(sent.length).toBeGreaterThan(0);
    for (const v of tooWide) expect(sent).not.toContain(v);

    const md = readFileSync(r.files.reportMarkdown, "utf8");
    expect(md).toContain(
      '- Not sent: `args[1]` (b) = `{"t":"int","v":"9223372036854775807"}` (int) cannot be represented as target type int32: outside the int32 range -2147483648 to 2147483647',
    );
    expect(md).toContain("Seed 7: 24 Edge_Set Cases (4 integer tuples), 7 random Cases, 10 unrepresentable.");
  });
});

describe("unrepresentable per Type_Map", () => {
  it("names nested members and types the Type_Map maps to unsupported or has no row for", () => {
    const nested = planCases(sig({ t: "list", of: { t: "undefined" } }), { seed: 1, caseBudget: 40, typeMap: fixtureTypeMap() });
    expect(nested.unrepresentable.length).toBeGreaterThan(0);
    for (const pc of nested.unrepresentable) {
      expect(pc.unrepresentable).toMatchObject({
        position: 0,
        name: "p0",
        path: "args[0][0]",
        canonicalType: "undefined",
        valueText: '{"t":"undefined"}',
        targetType: "unsupported",
        rule: "the Type_Map maps undefined to unsupported",
      });
    }
    // Only empty lists carry no undefined member and are sent.
    expect(nested.cases.every((c) => (c.args[0] as { v: Canonical[] }).v.length === 0)).toBe(true);
    expect(nested.cases.length + nested.unrepresentable.length).toBe(2 + 40);

    const noRow = fixtureTypeMap().filter((r) => r.canonical !== "datetime");
    const dt = planCases(sig(BOOL, DATETIME), { seed: 1, caseBudget: 2, typeMap: noRow });
    expect(dt.cases).toEqual([]);
    expect(dt.summary).toMatchObject({ edgeCases: 8, randomCases: 2, unrepresentable: 10 });
    expect(dt.unrepresentable[0].unrepresentable).toMatchObject({
      position: 1,
      name: "p1",
      targetType: "unsupported",
      rule: "the Type_Map has no row for datetime",
      valueText: '{"t":"datetime","v":{"ms":"0"}}',
    });
  });

  it("cuts a value text longer than 200 characters and marks the cut", () => {
    const noStr = fixtureTypeMap().map((r) => (r.canonical === "str" ? { ...r, target: "unsupported" } : r));
    const plan = planCases(sig(STR), { seed: 1, caseBudget: 0, typeMap: noStr });
    const long = plan.unrepresentable[5].unrepresentable!;
    expect(long.valueText).toBe(`${`{"t":"str","v":"${"a".repeat(10_000)}"}`.slice(0, 200)}...`);
    expect(plan.unrepresentable[0].unrepresentable!.valueText).toBe('{"t":"str","v":""}');
    expect(plan.summary.unrepresentable).toBe(46);
    expect(plan.cases).toEqual([]);
  });
});

describe("related Cases", () => {
  const related = (params: CanonicalType[], strings: string[] = []) =>
    planCases(sig(...params), { seed: 3, caseBudget: 0, dictionary: { strings: [], params: params.map(() => strings), edges: [] } }).planned.filter((p) => p.kind === "related");

  it("give two parameters, and two properties, of one type the same value", () => {
    const pairs = related([FLOAT, BOOL, FLOAT]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].case.args[2]).toEqual(pairs[0].case.args[0]);
    const range: CanonicalType = { t: "map", key: STR, value: INT, fields: [{ name: "start", type: INT }, { name: "end", type: INT }, { name: "name", type: STR }] };
    const [span] = related([range]).map((p) => new Map((p.case.args[0] as { v: [{ v: string }, Canonical][] }).v.map(([k, v]) => [k.v, v])));
    expect(span.get("end")).toEqual(span.get("start"));
    expect([...span.keys()]).toEqual(["start", "end", "name"]);
  });

  it("swap and repeat the parts of a known text, one text per shape", () => {
    const texts = related([STR], ["1-5", "20-30", "x", "ab, cd"]).map((p) => (p.case.args[0] as { v: string }).v);
    expect(texts).toEqual(["20-20", "ab, ab", "30-30", "cd, cd", "30-20", "cd, ab", "020-30", SIGNS]);
  });

  it("show a list of characters joined with a comma instead of nothing, whatever the seed", () => {
    const options: CanonicalType = { t: "map", key: STR, value: STR, fields: [{ name: "all", type: BOOL, optional: true }, { name: "keep", type: { t: "list", of: STR }, optional: true }] };
    type Options = { all?: boolean; keep?: string[] };
    const clean = (separator: string, text: string, o: Options): string => (o.all === true ? text : [...text].filter((c) => /[a-z0-9]/i.test(c) || (o.keep ?? []).join(separator).includes(c)).join(""));
    for (let seed = 0; seed < 20; seed++) {
      const calls = planCases(sig(STR, options), { seed, caseBudget: 0 }).cases.map((c) => decodeArgs(c.args) as [string, Options]);
      expect(calls.some(([text, o]) => clean(",", text, o) !== clean("", text, o))).toBe(true);
    }
  });

  it("make two parts of one object or tuple equal, also inside a list", () => {
    const point: CanonicalType = { t: "map", key: STR, value: INT, fields: [{ name: "x", type: INT }, { name: "y", type: INT }] };
    const pair: CanonicalType = { t: "list", of: STR, items: [STR, STR] };
    const equalParts = (v: unknown): boolean => {
      const [a, b] = Object.values(v as Record<string, unknown>);
      return a !== undefined && a === b;
    };
    for (const part of [point, pair]) {
      expect(related([part]).some((p) => equalParts(decodeArgs(p.case.args)[0]))).toBe(true);
      const lists = related([{ t: "list", of: part }]).map((p) => decodeArgs(p.case.args)[0] as unknown[]);
      expect(lists.some((l) => l.length === 3 && equalParts(l[1]))).toBe(true);
    }
  });

  it("try the text with all signs once with every option of the same object, and inside a list", () => {
    const one: CanonicalType = { t: "map", key: STR, value: STR, fields: [{ name: "text", type: STR }, { name: "mode", type: { t: "str", values: ["html", "url"] } }, { name: "strict", type: BOOL, optional: true }] };
    const calls = planCases(sig(one), { seed: 1, caseBudget: 0 }).planned.filter((p) => p.kind === "related").map((p) => decodeArgs(p.case.args)[0] as Record<string, unknown>);
    const signs = calls.filter((c) => c.text === SIGNS);
    expect(signs.map((c) => c.mode)).toEqual(expect.arrayContaining(["html", "url"]));
    expect(signs.map((c) => c.strict)).toEqual(expect.arrayContaining([true, false]));
    const lists = planCases(sig({ t: "list", of: STR }), { seed: 1, caseBudget: 0 }).planned.map((p) => JSON.stringify(decodeArgs(p.case.args)[0]));
    expect(lists).toContain(JSON.stringify([SIGNS, "-"]));
  });
});

/** Arguments as plain values. */
function decodeArgs(args: readonly Canonical[]): unknown[] {
  const plain = (c: Canonical): unknown => (c.t === "list" ? c.v.map(plain) : c.t === "map" ? Object.fromEntries(c.v.map(([k, v]) => [(k as { v: string }).v, plain(v)])) : c.t === "null" || c.t === "undefined" ? undefined : c.v);
  return args.map(plain);
}

// ---------------------------------------------------------------------------
// Golden Cases for seed 1 (Requirement 7.9)

const GOLDEN_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "fuzzer", "golden-seed-1.json");

const GOLDEN_SIGNATURE: UnitSignature = {
  unit: { file: "src/golden.fx", symbol: "golden" },
  params: [
    { name: "a", type: INT },
    { name: "b", type: INT },
    { name: "x", type: FLOAT },
    { name: "s", type: STR },
    { name: "d", type: DATETIME },
    { name: "flag", type: BOOL },
    { name: "amounts", type: { t: "list", of: { t: "union", of: [{ t: "decimal" }, { t: "null" }] } } },
    { name: "blobs", type: { t: "map", key: STR, value: { t: "bytes" } } },
    { name: "tags", type: { t: "set", of: INT } },
  ],
  returns: { t: "null" },
};
const GOLDEN_BUDGET = 12;

function goldenText(): string {
  const plan = planCases(GOLDEN_SIGNATURE, { seed: 1, caseBudget: GOLDEN_BUDGET });
  // One Case per line keeps the file small and its diffs readable.
  const head = { seed: 1, caseBudget: GOLDEN_BUDGET, signature: GOLDEN_SIGNATURE, summary: plan.summary };
  const cases = plan.planned.map((p) =>
    JSON.stringify({ index: p.index, kind: p.kind, ...(p.param === undefined ? {} : { param: p.param }), args: p.case.args }),
  );
  return `${JSON.stringify(head).slice(0, -1)},\n"cases":[\n${cases.join(",\n")}\n]}\n`;
}

describe("golden Cases for seed 1", () => {
  it("match tests/fixtures/fuzzer/golden-seed-1.json byte for byte", () => {
    // REWA_UPDATE_GOLDEN=1 rewrites the file after a wanted change of the generator.
    if (process.env.REWA_UPDATE_GOLDEN === "1") writeFileSync(GOLDEN_PATH, goldenText());
    const expected = readFileSync(GOLDEN_PATH);
    const actual = Buffer.from(goldenText(), "utf8");
    expect(expected.includes(0x0d)).toBe(false);
    expect(actual.toString("utf8")).toBe(expected.toString("utf8"));
    expect(actual.equals(expected)).toBe(true);
  });

  it("cover every Case kind of the fixed signature", () => {
    const doc = JSON.parse(readFileSync(GOLDEN_PATH, "utf8"));
    expect(doc.summary).toEqual({ seed: 1, edgeCases: 10 + 10 + 27 + 45 + 8 + 2 + 4, tupleCases: 4, relatedCases: 1 + 3, randomCases: 12, unrepresentable: 0 });
    expect(doc.cases).toHaveLength(122);
    expect(doc.cases.map((c: { kind: string }) => c.kind)).toEqual([...Array(102).fill("edge"), ...Array(4).fill("tuple"), "related", ...Array(12).fill("random"), ...Array(3).fill("related")]);
  });
});
