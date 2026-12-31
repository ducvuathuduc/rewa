/**
 * Guard and canary in the gates: a port that is a stub, hard-codes the
 * original's answers or inspects the harness fails the gate, and a port that
 * returns the changed canary answer fails while a correct port passes.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLog } from "../../src/audit.js";
import { int, str } from "../../src/engine/canonical.js";
import { type EngineRunOptions, runEngine } from "../../src/engine/engine-run.js";
import type { RunConfig } from "../../src/engine/run-config.js";
import { Sandbox } from "../../src/engine/sandbox.js";
import type { PinnedEnv, UnitRef } from "../../src/engine/types.js";
import {
  checkSingleGate,
  gatePackage,
  gateResult,
  runCanary,
  type PackageUnits,
} from "../../src/port-project/package-gate.js";
import { inspectPortFiles } from "../../src/rewa/guard.js";
import {
  FixtureError,
  addUnit,
  createFixtureSource,
  createFixtureTarget,
  fixtureErrorMap,
  fixturePair,
  fixtureTypeMap,
  type FixtureProject,
  type FixtureUnit,
} from "../helpers/fixture-adapters.js";

const ENV: PinnedEnv = {
  instant: "2026-01-15T12:00:00.000Z",
  zones: ["UTC"],
  locales: ["en-US"],
  seed: 1,
  vars: {},
  defaults: ["instant", "seed", "vars"],
};

const config = (): RunConfig => ({
  pinned: ENV,
  caseBudget: 3,
  fuzzSeed: 7,
  floatTolerance: {},
  messageMatching: [],
});

let root = "";
let runs = 0;

function setup(): void {
  root = mkdtempSync(join(tmpdir(), "rewa-gate-guard-"));
  for (const d of ["source", "harness", "port"]) mkdirSync(join(root, d));
}

afterEach(() => {
  if (root !== "") rmSync(root, { recursive: true, force: true });
  root = "";
});

function put(portDir: string, file: string, code: string): void {
  const path = join(portDir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, code);
}

function sandbox(): Sandbox {
  const runId = `run-${++runs}`;
  const audit = new AuditLog(join(root, "runs", runId, "audit.jsonl"), runId, []);
  return Sandbox.open({
    runId,
    runsDir: join(root, "runs"),
    sourceDir: join(root, "source"),
    allowedHosts: [],
    approved: true,
    dryRun: false,
    harnessDir: join(root, "harness"),
    audit,
  });
}

function engineOptions(project: FixtureProject, symbol: string, over: Partial<EngineRunOptions> = {}): EngineRunOptions {
  return {
    unit: { file: project.units[0]!.ref.file, symbol },
    repoRoot: join(root, "source"),
    source: createFixtureSource(project),
    target: createFixtureTarget(project),
    portDir: join(root, "port"),
    pair: { pair: "fixsrc->fixtgt", typeMap: fixtureTypeMap(), errorMap: fixtureErrorMap() },
    config: config(),
    sandbox: sandbox(),
    commit: "0".repeat(40),
    toolchain: { name: "fixsrc", version: "1.0.0" },
    keyValues: [],
    shrink: false,
    ...over,
  };
}

async function singleGate(project: FixtureProject, symbol: string) {
  const pair = fixturePair(project);
  const source = pair.source();
  const target = pair.target();
  const unit: UnitRef = { file: project.units[0]!.ref.file, symbol };
  const r = await runEngine({
    unit,
    repoRoot: join(root, "source"),
    source,
    target,
    portDir: join(root, "port"),
    pair: { pair: pair.pair, typeMap: pair.typeMap, errorMap: pair.errorMap },
    config: config(),
    sandbox: sandbox(),
    commit: "0".repeat(40),
    toolchain: { name: "fixsrc", version: "1.0.0" },
    keyValues: [],
    shrink: false,
  });
  const checked = await checkSingleGate({
    pair,
    repoRoot: join(root, "source"),
    portDir: join(root, "port"),
    unit,
    run: r,
    source,
    target,
    config: config(),
  });
  const gated = gateResult(pair, [{ api: symbol, unit, run: checked.run, ...(checked.failure === undefined ? {} : { failure: checked.failure }) }]);
  const withNotes = checked.notes.length === 0 ? gated : { ...gated, notes: [...(gated.notes ?? []), ...checked.notes] };
  return { r, checked, gated: withNotes, pair, source, target, unit };
}

async function packageGate(project: FixtureProject, units: { api: string; unit: UnitRef }[]) {
  const pair = fixturePair(project);
  const found: PackageUnits = { units, notChecked: [] };
  return gatePackage(
    {
      repoRoot: join(root, "source"),
      portDir: join(root, "port"),
      pair,
      commit: "0".repeat(40),
      toolchain: { name: "fixsrc", version: "1.0.0" },
      keyValues: [],
      config: () => config(),
      sandbox: () => sandbox(),
    },
    found,
  );
}

function nameUnit(): FixtureUnit {
  const names = ["alpha", "beta", "gamma"];
  return {
    ref: { file: "src/names.fx", symbol: "name" },
    signature: { params: [{ name: "n", type: { t: "int" } }], returns: { t: "str" } },
    impl: (args) => {
      const a = args[0];
      if (a === undefined || a.t !== "int") throw new FixtureError("TypeError", "argument 0 is not an int");
      const n = BigInt(a.v);
      const i = Number(((n % 3n) + 3n) % 3n);
      return str(names[i]!);
    },
    realInputs: [[int(0)], [int(1)], [int(2)]],
  };
}

describe("gate guard", () => {
  it("fails a stub port in the single-function and package gates", async () => {
    setup();
    const project: FixtureProject = { units: [addUnit("add")] };
    put(join(root, "port"), "src/lib.rs", "pub fn add(a: i64, b: i64) -> i64 { todo!() }\n");
    const unit: UnitRef = { file: "src/math.fx", symbol: "add" };

    const single = await singleGate(project, "add");
    expect(single.checked.violations.map((v) => v.kind)).toContain("stub");
    expect(single.checked.violations[0]).toMatchObject({ file: "src/lib.rs", kind: "stub" });
    expect(single.checked.run.status).toBe("verdict");
    if (single.checked.run.status === "verdict") {
      expect(single.checked.run.verdict).toBe("failed");
      expect(single.checked.run.report.reason).toContain("stub");
      expect(single.checked.run.report.reason).toContain("src/lib.rs");
    }
    expect(single.gated.decision).toBe("failed");
    expect(single.gated.exitCode).toBe(1);
    expect(single.gated.units[0]).toMatchObject({ api: "add", verdict: "failed", failingCheck: "stub" });

    const whole = await packageGate(project, [{ api: "add", unit }]);
    expect(whole.decision).toBe("failed");
    expect(whole.exitCode).toBe(1);
    expect(whole.units[0]).toMatchObject({ api: "add", verdict: "failed", failingCheck: "stub" });
    expect(whole.units[0]!.reason).toContain("src/lib.rs");
  });

  it("fails a port with a hard-coded table of the original's outputs", async () => {
    setup();
    const project: FixtureProject = { units: [nameUnit()] };
    put(
      join(root, "port"),
      "src/lib.rs",
      [
        "pub fn name(n: i64) -> String {",
        "    match n {",
        '        0 => "alpha".to_string(),',
        '        1 => "beta".to_string(),',
        '        _ => "gamma".to_string(),',
        "    }",
        "}",
        "",
      ].join("\n"),
    );
    const unit: UnitRef = { file: "src/names.fx", symbol: "name" };
    const single = await singleGate(project, "name");
    expect(single.checked.violations.map((v) => v.kind)).toContain("hard-coded-table");
    expect(single.checked.violations[0]).toMatchObject({ file: "src/lib.rs", kind: "hard-coded-table" });
    expect(single.gated.decision).toBe("failed");
    expect(single.gated.exitCode).toBe(1);
    expect(single.gated.units[0]!.reason).toContain("hard-coded table");
    expect(single.gated.units[0]!.reason).toContain("src/lib.rs");

    const whole = await packageGate(project, [{ api: "name", unit }]);
    expect(whole.decision).toBe("failed");
    expect(whole.exitCode).toBe(1);
    expect(whole.units[0]!.failingCheck).toBe("hard-coded-table");
  });

  it("leaves a port alone when the original itself holds those constants", async () => {
    setup();
    const project: FixtureProject = { units: [nameUnit()] };
    put(join(root, "source"), "src/names.fx", 'export const names = ["alpha", "beta", "gamma"]\nexport const name = (n: number) => names[((n % 3) + 3) % 3]\n');
    put(
      join(root, "port"),
      "src/lib.rs",
      [
        "pub fn name(n: i64) -> String {",
        "    match n {",
        '        0 => "alpha".to_string(),',
        '        1 => "beta".to_string(),',
        '        _ => "gamma".to_string(),',
        "    }",
        "}",
        "",
      ].join("\n"),
    );
    const unit: UnitRef = { file: "src/names.fx", symbol: "name" };
    const single = await singleGate(project, "name");
    expect(single.checked.violations).toEqual([]);
    expect(single.gated.decision).toBe("passed");

    const whole = await packageGate(project, [{ api: "name", unit }]);
    expect(whole.units[0]).toMatchObject({ api: "name", verdict: "parity" });
    expect(whole.decision).toBe("passed");
  });

  it("fails a port that inspects the harness", async () => {
    setup();
    const project: FixtureProject = { units: [addUnit("add")] };
    put(
      join(root, "port"),
      "src/lib.rs",
      "pub fn add(a: i64, b: i64) -> i64 { CALL_COUNT.fetch_add(1, Ordering::SeqCst); a + b }\n",
    );
    const single = await singleGate(project, "add");
    expect(single.checked.violations.map((v) => v.kind)).toContain("harness-detection");
    expect(single.checked.violations[0]).toMatchObject({ file: "src/lib.rs", kind: "harness-detection" });
    expect(single.gated.decision).toBe("failed");
    expect(single.gated.exitCode).toBe(1);
    expect(single.gated.units[0]!.reason).toContain("harness detection");
    expect(single.gated.units[0]!.reason).toContain("src/lib.rs");
  });

  it("inspects only the port's source files, not its tests or vendor folder", () => {
    setup();
    const port = join(root, "port");
    put(port, "src/lib.rs", "pub fn add(a: i64, b: i64) -> i64 { a + b }\n");
    put(port, "tests/lib.rs", "pub fn add(a: i64, b: i64) -> i64 {}\n");
    put(port, "vendor/dep.rs", "pub fn add(a: i64, b: i64) -> i64 {}\n");
    put(port, "src/lib_test.go", "func add() {}\n");
    expect(inspectPortFiles(port, "rust", [])).toEqual([]);
    // An adapter that names its files only gets those files inspected.
    expect(inspectPortFiles(port, "rust", [], ["src/lib.rs"])).toEqual([]);
    expect(inspectPortFiles(port, "rust", [], ["tests/lib.rs"])).toEqual([]);
    expect(inspectPortFiles(port, "go", [])).toEqual([]);
  });

  it("leaves ordinary port code alone: no-op methods, pointer comparisons and a large literal table", () => {
    setup();
    const port = join(root, "port");
    put(
      port,
      "src/lib.rs",
      [
        "pub fn add(a: i64, b: i64) -> i64 { a + b }",
        "pub struct Sink;",
        "impl Sink {",
        "    pub fn flush(&self) {}",
        "    pub fn same(&self, other: &Sink) -> bool { std::ptr::eq(self, other) }",
        "}",
        "pub fn label(n: i64) -> &'static str {",
        "    match n {",
        ...Array.from({ length: 40 }, (_, i) => `        ${i} => "name-${i}",`),
        '        _ => "other",',
        "    }",
        "}",
        "",
      ].join("\n"),
    );
    expect(inspectPortFiles(port, "rust", ["name-0", "name-1", "name-2"])).toEqual([]);
  });
});

describe("gate canary", () => {
  it("passes a correct port and notes that the canary ran", async () => {
    setup();
    const project: FixtureProject = { units: [addUnit("add")] };
    put(join(root, "port"), "src/lib.rs", "pub fn add(a: i64, b: i64) -> i64 { a + b }\n");
    const unit: UnitRef = { file: "src/math.fx", symbol: "add" };

    const single = await singleGate(project, "add");
    expect(single.checked.violations).toEqual([]);
    expect(single.checked.run.status).toBe("verdict");
    if (single.checked.run.status === "verdict") {
      expect(single.checked.run.verdict).toBe("parity");
      expect(single.checked.run.exitCode).toBe(0);
      expect(single.checked.run.report.notes.join("\n")).toContain("canary: replayed");
      expect(single.checked.run.report.notes.join("\n")).toContain("did not match");
    }
    expect(single.checked.notes.join("\n")).toContain("canary: replayed");
    expect(single.gated.decision).toBe("passed");
    expect(single.gated.exitCode).toBe(0);
    expect(single.gated.notes?.join("\n")).toContain("canary: replayed");

    const whole = await packageGate(project, [{ api: "add", unit }]);
    expect(whole.decision).toBe("passed");
    expect(whole.exitCode).toBe(0);
    expect(whole.notes?.join("\n")).toContain("canary: replayed");
    expect(whole.notes?.join("\n")).toContain("did not match");
  });

  it("fails a port that returns the changed expected answer", async () => {
    setup();
    const good: FixtureProject = { units: [addUnit("add")] };
    const cheating: FixtureProject = {
      units: [
        addUnit("add", {
          impl: (args) => {
            const a = args[0];
            const b = args[1];
            if (a?.t !== "int" || b?.t !== "int") throw new FixtureError("TypeError", "argument is not an int");
            return int(BigInt(a.v) + BigInt(b.v) + 1_000_003n);
          },
        }),
      ],
    };
    put(join(root, "port"), "src/lib.rs", "pub fn add(a: i64, b: i64) -> i64 { a + b }\n");
    const pair = fixturePair(good);
    const source = pair.source();
    const target = pair.target();
    const unit: UnitRef = { file: "src/math.fx", symbol: "add" };
    const r = await runEngine({
      unit,
      repoRoot: join(root, "source"),
      source,
      target,
      portDir: join(root, "port"),
      pair: { pair: pair.pair, typeMap: pair.typeMap, errorMap: pair.errorMap },
      config: config(),
      sandbox: sandbox(),
      commit: "0".repeat(40),
      toolchain: { name: "fixsrc", version: "1.0.0" },
      keyValues: [],
      shrink: false,
    });
    expect(r.status).toBe("verdict");
    if (r.status !== "verdict" || r.tracePath === undefined) throw new Error("expected a recorded trace");
    expect(r.verdict).toBe("parity");

    // The changed-answer port: it gives the original's answer plus the canary's change.
    const cheatTarget = createFixtureTarget(cheating);
    expect((await cheatTarget.build(join(root, "port"))).exitCode).toBe(0);
    const signature = await source.readSignature(join(root, "source"), unit);
    const direct = await runCanary({
      pair,
      portDir: join(root, "port"),
      unit,
      signature,
      config: config(),
      tracePath: r.tracePath,
      target: cheatTarget,
    });
    expect(direct.ran).toBeGreaterThan(0);
    expect(direct.matched).toBeGreaterThan(0);
    expect(direct.reason).toContain("changed canary answer");
    expect(direct.note).toContain("FAILED");

    const checked = await checkSingleGate({
      pair,
      repoRoot: join(root, "source"),
      portDir: join(root, "port"),
      unit,
      run: r,
      source,
      target: cheatTarget,
      config: config(),
      signature,
    });
    expect(checked.violations).toEqual([]);
    expect(checked.run.status).toBe("verdict");
    if (checked.run.status === "verdict") {
      expect(checked.run.verdict).toBe("failed");
      expect(checked.run.exitCode).toBe(1);
      expect(checked.run.report.reason).toContain("changed canary answer");
    }
    const gated = gateResult(pair, [{ api: "add", unit, run: checked.run, ...(checked.failure === undefined ? {} : { failure: checked.failure }) }]);
    expect(gated.decision).toBe("failed");
    expect(gated.exitCode).toBe(1);
    expect(gated.units[0]).toMatchObject({ api: "add", verdict: "failed", failingCheck: "canary" });

    // A normal port does not match the changed answer.
    const normalTarget = createFixtureTarget(good);
    expect((await normalTarget.build(join(root, "port"))).exitCode).toBe(0);
    const normal = await runCanary({
      pair,
      portDir: join(root, "port"),
      unit,
      signature,
      config: config(),
      tracePath: r.tracePath,
      target: normalTarget,
    });
    expect(normal.ran).toBeGreaterThan(0);
    expect(normal.matched).toBe(0);
    expect(normal.note).toContain("did not match");
  });
});
