/** The one summary of a gate run: what it says, how long it may get, and the files it leaves. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AdapterPair } from "../../src/adapters/types.js";
import { float, int, str, undef, type Canonical } from "../../src/engine/canonical.js";
import type { EngineRunResult } from "../../src/engine/engine-run.js";
import type { Divergence, ParityReport } from "../../src/engine/types.js";
import { type GateRow, type NotChecked, type PackageGateResult, type UnitRun, gateResult } from "../../src/port-project/package-gate.js";
import { planText } from "../../src/toolkit-cli/commands/plan.js";
import { compilerLines, gateText, nothingToCall, saveGateResult } from "../../src/toolkit-cli/gate-summary.js";
import { notCompared } from "../../src/rewrite/check.js";

const PAIR = { pair: "typescript->rust", sourceLang: "typescript", targetLang: "rust" } as AdapterPair;
const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "gate-summary-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const facts = (cwd = temp()) => ({ pair: PAIR.pair, ms: 8300, cwd, portDir: join(cwd, "port"), again: "run the same command again" });
const plain = (_: string, s: string): string => s;
const text = (r: PackageGateResult, saved = true): string => gateText(r, facts(), plain, saved);

const returns = (value: Canonical, more: object = {}) => ({ kind: "return" as const, value, stdout: "", mutated: [], ...more });
const differs = (args: Canonical[], source: Divergence["source"], target: Divergence["target"], fields = ["value"], more: Partial<Divergence> = {}): Divergence =>
  ({ case: args, origin: "generated", zone: "UTC", locale: "en-US", kind: "value", fields, source, target, ...more });

function run(api: string, verdict: string, report: Partial<ParityReport> = {}, failingCheck?: string, build?: string): UnitRun {
  const divergences = report.divergences ?? [];
  return {
    api,
    unit: { file: "src/a.ts", symbol: api },
    ...(build === undefined ? {} : { build }),
    run: {
      status: "verdict", unit: `src/a.ts#${api}`, verdict, failingCheck, exitCode: verdict === "parity" ? 0 : 1, message: "",
      report: { reason: "", counts: { replayed: 220 }, divergenceCount: divergences.length, byCombo: [{}], skippedRealInputs: 0, ...report, divergences },
      files: { reportJson: `/runs/${api}.json`, reportMarkdown: `/runs/${api}.md`, costLedger: "" },
    } as unknown as EngineRunResult,
  };
}

describe("a reason that holds for many functions", () => {
  const WHY = "REWA cannot make an object of Builder: nothing declares what font is";
  const methods = Array.from({ length: 23 }, (_, i) => `Builder.step${i + 1}`);
  const rows: NotChecked[] = [...methods.map((api) => ({ api, reason: WHY })), { api: "main", reason: "it takes nothing and returns nothing that REWA could compare" }];
  const once = (said: string): void => {
    expect(said.split(WHY)).toHaveLength(2);
    for (const name of [...methods, "main"]) expect(said).toMatch(new RegExp(`${name}\\b`));
  };

  it("is written once with all names, in the text, in report.md and in the plan", () => {
    const r = gateResult(PAIR, [run("double", "parity")], rows);
    const f = facts();
    once(gateText(r, f, plain));
    expect(saveGateResult(r, f, [])).toBe(true);
    once(readFileSync(join(f.cwd, ".rewa", "last", "report.md"), "utf8"));
    const units = [{ unit: "a.py#double", original: "double(n: int) -> int" }, ...rows.map((n) => ({ unit: `a.py#${n.api}`, error: n.reason }))];
    const said = planText({ pair: PAIR.pair, repoRoot: f.cwd, units, notChecked: [{ api: "LIMIT", reason: "not a function" }], rules: [], next: "" }, "go on", plain);
    once(said);
    expect(said).toContain("a.py#double\n  original  double(n: int) -> int\n");
    expect(said).toContain("! not checked: LIMIT: not a function\n");
  });

  it("has all names in the report of a rewrite, and the first ones in its text", () => {
    const unchecked = rows.map(({ api, reason }) => ({ name: api, reason }));
    once(notCompared(unchecked, Infinity).join("\n"));
    expect(notCompared(unchecked)[0]).toContain("Builder.step8 and 15 more: ");
  });

  it("is said in a sentence with the names when nothing can be compared", () => {
    const said = nothingToCall([{ api: "Basket", reason: "its methods are not compared: add. REWA cannot make such an object: items has no declared type" }, { api: "cli:shop", reason: "a command; check it with `rewa app`" }]);
    expect(said).toBe("REWA can call no public function of the original, so nothing was compared:\n    Basket: its methods are not compared: add. REWA cannot make such an object: items has no declared type\n    cli:shop: a command; check it with `rewa app`\nTo compare what they do, write a small program that uses them, once in each language: rewa app replay --help");
    once(nothingToCall(rows));
    expect(nothingToCall([])).toBe("the original has no public function, so there is nothing to compare. To compare two programs: rewa app replay --help");
  });
});

describe("gate summary", () => {
  it("shows one example per failing function, names the rest and stays under 6,000 characters with 40 of 60 failing", () => {
    const runs = Array.from({ length: 60 }, (_, i) => {
      const api = `calculateMonthlyValue${i + 1}`;
      if (i >= 40) return run(api, "parity");
      return run(api, "failed", { divergences: Array.from({ length: 30 }, (_, n) => differs([int(n), str("a".repeat(300))], returns(str("low".repeat(200) + n)), returns(str("low".repeat(200) + n + "x")))) }, "divergence");
    });
    const said = text(gateResult(PAIR, runs));
    expect(said.length).toBeLessThan(6_000);
    expect(said).toMatch(/^✗ 40 of 60 functions differ   typescript -> rust   13,200 cases   8\.3 s\n/);
    for (const r of runs.slice(0, 40)) expect(said).toMatch(new RegExp(`\\b${r.api}\\b`));
    expect(said.match(/ of 220 cases differ/g)).toHaveLength(5);
    expect(said).toContain("  and 35 more, not shown:");
    expect(said).toContain("✓ 20 match\n");
    expect(said).not.toContain("calculateMonthlyValue41");
    expect(said).toContain("Every differing call: .rewa/last/report.md   Data: .rewa/last/report.json");
    // The two outcomes are 600 characters long and differ only at the end.
    expect(said).toMatch(/original returns \.\.\.\S+"\n\s+port returns \.\.\.\S+x"\n/);
  });

  it("writes each call as code, once, with only what differs", () => {
    const said = (d: Divergence): string => text(gateResult(PAIR, [run("f", "failed", { divergences: [d, d] }, "divergence"), run("g", "parity")]));
    expect(said(differs([str("1.3.0"), undef], returns({ t: "bool", v: false }), returns({ t: "bool", v: true })))).toContain('    f("1.3.0", undefined)   original returns false, port returns true\n');
    expect(said(differs([float(NaN), int(5)], { kind: "throw", error: { kind: "RangeError", message: "bad" }, stdout: "", mutated: [] }, returns(float(0)), ["outcome"]))).toContain('    f(NaN, 5n)   original throws RangeError: "bad", port returns 0\n');
    expect(said(differs([float(1)], returns(undef, { stdout: "a\n" }), returns(undef), ["stdout"]))).toContain('original prints "a\\n", port prints ""\n');
    const items = (v: number) => [{ position: 0, name: "items", value: { t: "list" as const, v: [float(v)] } }];
    expect(said(differs([{ t: "list", v: [] }], returns(undef, { mutated: items(1) }), returns(undef, { mutated: items(2) }), ["mutated[0]"]))).toContain("f([])   original leaves items as [1], port leaves items as [2]\n");
    expect(said(differs([float(1)], returns(float(1)), returns(int(1)), ["value"], { detail: { value: { path: "value", sourceType: "float", targetType: "int", sourceText: "1", targetText: "1" } } }))).toContain("original returns 1 (float), port returns 1n (int)");
    const r = gateResult(PAIR, [run("f", "failed", { divergences: [differs([int(1)], returns(int(1)), returns(int(2))), differs([int(1)], returns(int(1)), returns(int(3)))] }, "divergence")]);
    expect(r.units[0]).toMatchObject({ differences: 2, examples: [{ call: "f(1n)" }] });
  });

  it("prefers a call from the original's own tests as the example", () => {
    const real = differs([str("a longer input of a test")], returns(int(1)), returns(int(2)), ["value"], { origin: "real" });
    const r = gateResult(PAIR, [run("f", "failed", { divergences: [differs([str("")], returns(int(1)), returns(int(2))), real] }, "divergence")]);
    expect(r.units[0].examples!.map((e) => e.call)).toEqual(['f("a longer input of a test")', 'f("")']);
  });

  it("prints the output of a port that does not build once and says that nothing was compared", () => {
    const output = (id: string) => `warning: unused\n  --> x\nerror[E0277]: cannot add\n --> C:/Temp/rewa-rust-${id}/src/lib.rs:68:10\n`;
    const r = gateResult(PAIR, ["a", "b", "c"].map((api) => run(api, "failed", { counts: { replayed: 0 } as never, buildTail: "tail" }, "build", output(api))));
    expect(r).toMatchObject({ decision: "failed", exitCode: 1, build: output("a") });
    expect(r.units.every((u) => u.build === undefined)).toBe(true);
    const said = text(r);
    expect(said).toMatch(/^✗ The port does not build, so nothing was compared   typescript -> rust   8\.3 s\n\n    error\[E0277\]/);
    expect(said.match(/E0277/g)).toHaveLength(1);
    expect(said).toContain("Next: fix these errors in port, then run the same command again.\nFull compiler output: .rewa/last/build.txt\n");
    expect(compilerLines(Array.from({ length: 50 }, (_, i) => `error ${i}`).join("\n"), 3)).toEqual(["error 0", "error 1", "error 2", "... 47 more lines"]);
  });

  it("names a function that alone does not build next to the ones that were compared", () => {
    const r = gateResult(PAIR, [run("a", "failed", {}, "build", "no public Rust function for a"), run("b", "parity")]);
    expect(r.build).toBeUndefined();
    expect(text(r)).toContain("✗ a   does not build\n    no public Rust function for a\n");
  });

  const threw: Partial<ParityReport> = { counts: { replayed: 206 } as never, reason: "every recorded Case threw in the source (206), so no returned value was compared: add a fixture" };
  it("calls a function whose every call fails in the original incomplete, exit 3, and asks for a literal call in a test", () => {
    const r = gateResult(PAIR, [run("parseVersion", "failed", threw, "no cases")]);
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, units: [], notChecked: [{ api: "parseVersion", cases: 206, allFailed: true }] });
    const said = text(r);
    expect(said).toMatch(/^! INCOMPLETE   parseVersion was not checked   typescript -> rust   206 cases   8\.3 s\n\nEvery generated call fails in the original, and no test there calls parseVersion with a valid value\.\n/);
    expect(said).toContain("Next: add one test to the original that calls parseVersion with a valid value written as a literal, then run the same command again.");
    expect(said).not.toContain("--input");
    expect(text(gateResult(PAIR, [run("p", "failed", { ...threw, skippedRealInputs: 2 }, "no cases")]))).toContain("its tests call p with values that are not written as literals");
  });

  it("is incomplete for refused functions, stopped runs and names it cannot call, and failed only for a difference", () => {
    const stopped: UnitRun = { api: "s", unit: { file: "a.ts", symbol: "s" }, run: { status: "error", unit: "a.ts#s", exitCode: 1, message: "a.ts#s: unsupported type" } };
    const LIMIT: NotChecked = { api: "LIMIT", reason: "not a function declaration" };
    const r = gateResult(PAIR, [run("a", "parity"), run("clock", "refused", { reason: "reads the clock" }), stopped], [LIMIT]);
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3 });
    const said = text(r);
    expect(said).toMatch(/^! INCOMPLETE   a matches, 3 not checked   /);
    expect(said).toContain("! not checked: clock   reads the clock\n! not checked: s   unsupported type\n! not checked: LIMIT   not a function declaration\n");
    expect(said).toContain("✓ 1 matches: a\n");
    const bad = gateResult(PAIR, [run("a", "failed", { divergences: [differs([int(1)], returns(int(1)), returns(int(2)))] }, "divergence")], [LIMIT]);
    expect(bad).toMatchObject({ decision: "failed", exitCode: 1 });
    expect(text(bad)).toMatch(/^✗ a differs, 1 not checked   /);
    expect(gateResult(PAIR, []).exitCode).toBe(3);
  });

  it("says PASSED only when nothing was left unchecked", () => {
    const said = text(gateResult(PAIR, [run("a", "parity"), run("b", "parity")]));
    expect(said).toBe("✓ PASSED   2 of 2 functions match   typescript -> rust   440 cases   8.3 s\n\nNothing was left unchecked. Generated and test inputs only: this is strong evidence, not a proof.\n");
  });

  it("says what no case reached, also when every compared call matches", () => {
    const passed = gateResult(PAIR, [run("a", "parity"), run("b", "parity")]);
    const said = text({ ...passed, notes: ["no case ran slug.go:12-14 of the port"] });
    expect(said).toMatch(/^✓ PASSED {3}2 of 2 functions match /);
    expect(said).toContain("\n! no case ran slug.go:12-14 of the port\n\nTest these places yourself or report them as unchecked. ");
    expect(said).not.toContain("Nothing was left unchecked");
  });

  it("names the only file of the port that has the function", () => {
    const f = facts();
    mkdirSync(join(f.portDir, "src"), { recursive: true });
    writeFileSync(join(f.portDir, "src", "lib.rs"), "pub fn max_version() {}");
    const r = gateResult(PAIR, [run("maxVersion", "failed", { divergences: [differs([int(1)], returns(int(1)), returns(int(2)))] }, "divergence")]);
    expect(gateText(r, f, plain)).toContain("Next: fix maxVersion in port/src/lib.rs, then");
    writeFileSync(join(f.portDir, "src", "other.rs"), "use crate::max_version;");
    expect(gateText(r, f, plain)).toContain("Next: fix maxVersion in port, then");
  });
});

describe(".rewa/last", () => {
  const failed = gateResult(PAIR, [run("f", "failed", { divergences: Array.from({ length: 9 }, (_, n) => differs([int(n)], returns(str("k-secret-1")), returns(int(2)))) }, "divergence")]);

  it("keeps every differing call, ignores itself in git and hides key values", () => {
    const f = facts();
    expect(saveGateResult(failed, f, ["k-secret-1"])).toBe(true);
    expect(readFileSync(join(f.cwd, ".rewa", ".gitignore"), "utf8")).toBe("*\n");
    const json = JSON.parse(readFileSync(join(f.cwd, ".rewa", "last", "report.json"), "utf8")) as { units: GateRow[] };
    expect(json).toMatchObject({ schema: "rewa.gate/1", decision: "failed" });
    expect(json.units[0].examples).toHaveLength(9);
    const md = readFileSync(join(f.cwd, ".rewa", "last", "report.md"), "utf8");
    expect(md).toContain("- `f(8n)`: original");
    expect(md + JSON.stringify(json)).not.toContain("k-secret-1");
    expect(saveGateResult(failed, f, [])).toBe(true);
  });

  it("never fails the gate when the folder cannot be written, and writes through no link", () => {
    const f = facts();
    writeFileSync(join(f.cwd, ".rewa"), "a file");
    expect(saveGateResult(failed, f, [])).toBe(false);
    expect(gateText(failed, f, plain, false)).not.toContain(".rewa");
    const g = facts();
    const outside = temp();
    try {
      symlinkSync(outside, join(g.cwd, ".rewa"), "junction");
    } catch {
      return;
    }
    expect(saveGateResult(failed, g, [])).toBe(false);
    expect(existsSync(join(outside, "last", "report.json"))).toBe(false);
  });
});
