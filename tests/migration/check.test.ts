// checkStage: artifacts, facts, the REWA check, signatures and tamper marks.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkStage } from "../../src/migration/check.js";
import { readRecord } from "../../src/migration/record.js";
import { signStage } from "../../src/migration/sign.js";
import { NOW, VALID_RELEASE, VALID_SPEC, fakeTerminal, missingGo, project, readyProbe, recordOriginalNow, rewritePlan, startRecord } from "./helpers.js";

const VERIFY_FILES = { "migration/native-tests.md": "tests\n", "migration/performance.md": "perf\n", "migration/security.md": "sec\n" };

describe("checkStage artifacts", () => {
  it("reports missing, empty and malformed artifacts as unmet and never throws", async () => {
    const at = project();
    const record = startRecord(at.root);
    const missing = await checkStage(at.root, record, "assess", { probe: readyProbe });
    expect(missing.exitCode).toBe(3);
    expect(missing.met.map((criterion) => criterion.id)).toEqual(["toolchains"]);
    expect(missing.unmet.map((criterion) => criterion.id)).toEqual(["charter", "risks"]);
    for (const criterion of missing.unmet) {
      expect(criterion.line).toMatch(/is missing/);
      expect(criterion.manual).not.toBe("");
    }
    at.write("migration/charter.md", "  \n");
    expect((await checkStage(at.root, record, "assess", { probe: readyProbe })).unmet.find((c) => c.id === "charter")!.line).toMatch(/is empty/);
    at.write("migration/charter.md", "charter\n");
    at.write("migration/risks.md", "risks\n");
    const met = await checkStage(at.root, record, "assess", { probe: readyProbe });
    expect(met.exitCode).toBe(0);
    expect(met.unmet).toEqual([]);
    expect(met.met.map((criterion) => criterion.id)).toEqual(["charter", "risks", "toolchains"]);
  });

  it("reports an artifact that is a folder as unmet", async () => {
    const at = project({ "migration/oracle-proof.md": "proof\n" });
    mkdirSync(join(at.root, "migration", "spec.json"), { recursive: true });
    const check = await checkStage(at.root, startRecord(at.root), "specify");
    expect(check.unmet.find((c) => c.id === "spec")!.line).toMatch(/is not a file/);
  });

  it("checks the spec file as JSON with at least one rule, unique ids and a non-empty check", async () => {
    const at = project({ "migration/oracle-proof.md": "proof\n" });
    const record = startRecord(at.root);
    expect((await checkStage(at.root, record, "specify")).unmet.map((c) => c.id)).toEqual(["spec"]);
    at.write("migration/spec.json", "{ nope");
    expect((await checkStage(at.root, record, "specify")).unmet[0]!.line).toMatch(/not valid JSON/);
    at.write("migration/spec.json", JSON.stringify({ schema: "rewa.spec/1", rules: [] }));
    expect((await checkStage(at.root, record, "specify")).unmet[0]!.line).toMatch(/at least one rule/);
    at.write(
      "migration/spec.json",
      JSON.stringify({
        schema: "rewa.spec/1",
        rules: [
          { id: "a", rule: "r", criterion: "c", check: "t" },
          { id: "a", rule: "r", criterion: "c", check: "t" },
        ],
      }),
    );
    expect((await checkStage(at.root, record, "specify")).unmet[0]!.line).toMatch(/more than once/);
    at.write("migration/spec.json", JSON.stringify({ schema: "rewa.spec/1", rules: [{ id: "a", rule: "r", criterion: "c", check: " " }] }));
    expect((await checkStage(at.root, record, "specify")).unmet[0]!.line).toMatch(/check/);
    at.write("migration/spec.json", VALID_SPEC);
    expect((await checkStage(at.root, record, "specify")).exitCode).toBe(0);
  });

  it("checks the plan, pilot, release and retire artifacts", async () => {
    const at = project();
    const record = startRecord(at.root);
    expect((await checkStage(at.root, record, "design")).unmet.map((c) => c.id)).toEqual(["design", "translation", "rewrite-plan"]);
    at.write("migration/design.md", "design\n");
    at.write("migration/translation.md", "translation\n");
    at.write(".rewa/rewrite/plan.json", rewritePlan());
    expect((await checkStage(at.root, record, "design")).exitCode).toBe(0);

    expect((await checkStage(at.root, record, "pilot")).unmet[0]!.line).toMatch(/pilot.md is missing/);
    at.write("migration/pilot.md", "pilot\n");
    expect((await checkStage(at.root, record, "pilot")).exitCode).toBe(0);

    at.write("migration/rollback.md", "rollback\n");
    at.write("migration/cutover.md", "cutover\n");
    at.write("migration/go-no-go.md", "go\n");
    expect((await checkStage(at.root, record, "release")).unmet.map((c) => c.id)).toEqual(["release"]);
    at.write("migration/release.json", JSON.stringify({ schema: "rewa.release/1", artifact: "a", checksums: [] }));
    expect((await checkStage(at.root, record, "release")).unmet[0]!.line).toMatch(/at least one file/);
    at.write("migration/release.json", JSON.stringify({ schema: "rewa.release/1", artifact: "a", checksums: [{ file: "a", sha256: "short" }] }));
    expect((await checkStage(at.root, record, "release")).unmet[0]!.line).toMatch(/64 hex/);
    at.write("migration/release.json", VALID_RELEASE);
    expect((await checkStage(at.root, record, "release")).exitCode).toBe(0);

    at.write("migration/decommission.md", "decommission\n");
    at.write("migration/retrospective.md", "retrospective\n");
    expect((await checkStage(at.root, record, "retire")).unmet.map((c) => c.id)).toEqual(["evidence-index"]);
    at.write("migration/evidence-index.md", "index\n");
    expect((await checkStage(at.root, record, "retire")).exitCode).toBe(0);
  });
});

describe("checkStage facts", () => {
  it("checks the toolchains of the source-to-target pair", async () => {
    const at = project({ "migration/charter.md": "charter\n", "migration/risks.md": "risks\n" });
    const record = startRecord(at.root);
    const noGo = await checkStage(at.root, record, "assess", { probe: missingGo });
    expect(noGo.unmet.find((c) => c.id === "toolchains")!.line).toMatch(/not ready: go/);
    const unknown = startRecord(at.root, "cobol", "go");
    expect((await checkStage(at.root, unknown, "assess", { probe: readyProbe })).unmet.find((c) => c.id === "toolchains")!.line).toMatch(/no language pair is registered for cobol->go/);
    const rust = startRecord(at.root, "typescript", "rust");
    const noLink = await checkStage(at.root, rust, "assess", { probe: readyProbe, linkProbe: async () => "linker missing" });
    expect(noLink.unmet.find((c) => c.id === "toolchains")!.line).toMatch(/rustc \(linker missing\)/);
  });

  it("checks that every package of the rewrite is passed or blocked with a reason", async () => {
    const at = project({ "src/a.ts": "export const a = 1;\n" });
    const record = startRecord(at.root);
    const none = await checkStage(at.root, record, "build");
    expect(none.unmet.find((c) => c.id === "packages")!.line).toMatch(/no rewrite is open/);
    expect(none.unmet.find((c) => c.id === "original")!.line).toMatch(/no rewrite is open/);
    at.write(".rewa/rewrite/plan.json", rewritePlan("go", ["a", "b"]));
    at.write(".rewa/rewrite/state.json", JSON.stringify({ a: { status: "passed" }, b: { status: "blocked", reason: "needs a library" } }));
    at.write(".rewa/rewrite/original.json", recordOriginalNow(at.root));
    const ok = await checkStage(at.root, record, "build");
    expect(ok.exitCode).toBe(0);
    expect(ok.met.map((c) => c.id)).toEqual(["packages", "original"]);
    for (const status of ["open", "taken", "differs", "built"]) {
      at.write(".rewa/rewrite/state.json", JSON.stringify({ a: { status: "passed" }, b: { status } }));
      expect((await checkStage(at.root, record, "build")).unmet.find((c) => c.id === "packages")!.line).toContain(`b (${status})`);
    }
    at.write(".rewa/rewrite/state.json", JSON.stringify({ a: { status: "passed" }, b: { status: "blocked" } }));
    expect((await checkStage(at.root, record, "build")).unmet.find((c) => c.id === "packages")!.line).toMatch(/b \(blocked without a reason\)/);
  });

  it("checks the original against the digest recorded at rewrite start", async () => {
    const at = project({ "src/a.ts": "export const a = 1;\n" });
    const record = startRecord(at.root);
    at.write(".rewa/rewrite/plan.json", rewritePlan("go", ["a"]));
    at.write(".rewa/rewrite/state.json", JSON.stringify({ a: { status: "passed" } }));
    expect((await checkStage(at.root, record, "build")).unmet.find((c) => c.id === "original")!.line).toMatch(/no digest of the original was recorded at rewrite start/);
    at.write(".rewa/rewrite/original.json", recordOriginalNow(at.root));
    expect((await checkStage(at.root, record, "build")).exitCode).toBe(0);
    at.write("src/a.ts", "export const a = 2;\n");
    expect((await checkStage(at.root, record, "build")).unmet.find((c) => c.id === "original")!.line).toMatch(/changed: src\/a.ts/);
    at.write("src/a.ts", "export const a = 1;\n");
    at.write("src/b.ts", "new\n");
    expect((await checkStage(at.root, record, "build")).unmet.find((c) => c.id === "original")!.line).toMatch(/new: src\/b.ts/);
    at.remove("src/b.ts");
    at.remove("src/a.ts");
    expect((await checkStage(at.root, record, "build")).unmet.find((c) => c.id === "original")!.line).toMatch(/missing: src\/a.ts/);
  });
});

describe("checkStage REWA check", () => {
  it("needs approval, runs the command in process when approved, and reports a non-zero exit", async () => {
    const at = project(VERIFY_FILES);
    const record = startRecord(at.root);
    const called: string[][] = [];
    const without = await checkStage(at.root, record, "verify", { run: async (argv) => (called.push([...argv]), 0) });
    expect(without.unmet.find((c) => c.id === "rewrite-check")!.line).toMatch(/needs approval/);
    expect(called).toEqual([]);
    expect(without.unmet.find((c) => c.id === "two-signatures")!.line).toMatch(/no one has signed verify/);

    const approved = await checkStage(at.root, record, "verify", {
      approve: true,
      run: async (argv, cwd) => {
        called.push([...argv]);
        expect(cwd).toBe(at.root);
        return 0;
      },
    });
    expect(approved.met.find((c) => c.id === "rewrite-check")!.line).toMatch(/exited 0/);
    expect(called).toEqual([["rewrite", "check", "--all", "--fresh", "--approve"]]);

    const failed = await checkStage(at.root, record, "verify", { approve: true, run: async () => 1 });
    expect(failed.unmet.find((c) => c.id === "rewrite-check")!.line).toMatch(/exited with code 1/);
    const broken = await checkStage(at.root, record, "verify", {
      approve: true,
      run: async () => {
        throw new Error("boom");
      },
    });
    expect(broken.unmet.find((c) => c.id === "rewrite-check")!.line).toMatch(/could not run: boom/);
  });

  it("runs the command through the existing dispatcher by default", async () => {
    const at = project(VERIFY_FILES);
    const record = startRecord(at.root);
    const check = await checkStage(at.root, record, "verify", { approve: true, runsDir: join(at.root, ".runs") });
    const line = check.unmet.find((c) => c.id === "rewrite-check")!.line;
    expect(line).toMatch(/exited with code 3/);
    expect(line).toMatch(/no rewrite is open/);
  });

  it("needs two signatures by different people on verify", async () => {
    const at = project(VERIFY_FILES);
    let record = startRecord(at.root);
    const options = { approve: true, run: async () => 0 };
    record = (await signStage(at.root, "verify", { by: "alice", why: "checked", now: NOW }, { ...options, terminal: fakeTerminal() })).record;
    let check = await checkStage(at.root, record, "verify", options);
    expect(check.unmet.map((c) => c.id)).toEqual(["two-signatures"]);
    expect(check.unmet[0]!.line).toMatch(/only alice/);
    record = (await signStage(at.root, "verify", { by: "alice", why: "again", now: NOW }, { ...options, terminal: fakeTerminal() })).record;
    expect(record.stages.verify!.signatures).toHaveLength(1);
    check = await checkStage(at.root, record, "verify", options);
    expect(check.unmet.map((c) => c.id)).toEqual(["two-signatures"]);
    record = (await signStage(at.root, "verify", { by: "bob", why: "agreed", now: NOW }, { ...options, terminal: fakeTerminal() })).record;
    check = await checkStage(at.root, record, "verify", options);
    expect(check.unmet).toEqual([]);
    expect(check.exitCode).toBe(0);
    expect(check.met.find((c) => c.id === "two-signatures")!.line).toMatch(/alice, bob/);
  });
});

describe("checkStage and signatures", () => {
  it("marks a signed criterion as changed since signing when a covered file differs", async () => {
    const at = project({ "migration/charter.md": "charter\n", "migration/risks.md": "risks\n" });
    let record = startRecord(at.root);
    const options = { probe: readyProbe };
    record = (await signStage(at.root, "assess", { by: "alice", why: "reviewed", now: NOW }, { ...options, terminal: fakeTerminal() })).record;
    let check = await checkStage(at.root, record, "assess", options);
    expect(check.exitCode).toBe(0);
    expect(check.changed).toEqual([]);
    expect(check.signatures[0]).toMatchObject({ by: "alice", intact: true });
    at.write("migration/charter.md", "charter, edited\n");
    check = await checkStage(at.root, record, "assess", options);
    expect(check.exitCode).toBe(3);
    const charter = check.met.find((c) => c.id === "charter")!;
    expect(charter.changedSinceSigning).toBe(true);
    expect(charter.changedFiles).toEqual(["migration/charter.md"]);
    expect(check.changed.map((c) => c.id)).toEqual(["charter"]);
    expect(check.signatures[0]!.intact).toBe(false);
    expect(check.signatures[0]!.changedFiles).toEqual(["migration/charter.md"]);
  });
});
