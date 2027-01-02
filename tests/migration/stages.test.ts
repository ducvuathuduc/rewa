// The eight stages, their exit criteria and the two JSON validators.

import { describe, expect, it } from "vitest";
import { STAGES, STAGE_DEFINITIONS, criteriaOf, isStage, validateRelease, validateSpec } from "../../src/migration/stages.js";

describe("the migration stages", () => {
  it("lists the eight stages in order", () => {
    expect([...STAGES]).toEqual(["assess", "specify", "design", "pilot", "build", "verify", "release", "retire"]);
    expect(isStage("verify")).toBe(true);
    expect(isStage("deploy")).toBe(false);
    for (const stage of STAGES) expect(STAGE_DEFINITIONS[stage].name).toBe(stage);
  });

  it("gives every criterion a unique id and a manual line that names who does it", () => {
    const ids = new Set<string>();
    for (const stage of STAGES) {
      expect(criteriaOf(stage).length).toBeGreaterThan(0);
      for (const criterion of criteriaOf(stage)) {
        expect(ids.has(criterion.id), `${stage}:${criterion.id}`).toBe(false);
        ids.add(criterion.id);
        expect(criterion.manual.trim().length).toBeGreaterThan(10);
        expect(["artifact", "rewa", "facts"]).toContain(criterion.kind);
      }
    }
  });

  it("has the criteria the plan names for each stage", () => {
    const ids = (stage: (typeof STAGES)[number]): string[] => criteriaOf(stage).map((criterion) => criterion.id);
    expect(ids("assess")).toEqual(["charter", "risks", "toolchains"]);
    expect(ids("specify")).toEqual(["spec", "oracle-proof"]);
    expect(ids("design")).toEqual(["design", "translation", "rewrite-plan"]);
    expect(ids("pilot")).toEqual(["pilot"]);
    expect(ids("build")).toEqual(["packages", "original"]);
    expect(ids("verify")).toEqual(["rewrite-check", "native-tests", "performance", "security", "two-signatures"]);
    expect(ids("release")).toEqual(["release", "rollback", "cutover", "go-no-go"]);
    expect(ids("retire")).toEqual(["decommission", "retrospective", "evidence-index"]);
    const rewa = criteriaOf("verify").find((criterion) => criterion.id === "rewrite-check");
    expect(rewa).toMatchObject({ kind: "rewa", needsApproval: true, args: ["rewrite", "check", "--all", "--fresh", "--approve"] });
  });
});

describe("validateSpec", () => {
  it("accepts rules with unique ids and non-empty checks", () => {
    expect(validateSpec({ schema: "rewa.spec/1", rules: [{ id: "a", rule: "r", criterion: "c", check: "t" }, { id: "b", rule: "r2", criterion: "c2", check: "t2" }] })).toBeUndefined();
  });

  it("rejects a wrong schema, no rules, duplicate ids and an empty check", () => {
    expect(validateSpec(null)).toMatch(/JSON object/);
    expect(validateSpec({ schema: "rewa.spec/2", rules: [] })).toMatch(/rewa.spec\/1/);
    expect(validateSpec({ schema: "rewa.spec/1", rules: [] })).toMatch(/at least one rule/);
    expect(validateSpec({ schema: "rewa.spec/1", rules: [{ id: "a", rule: "r", criterion: "c", check: " " }] })).toMatch(/check/);
    expect(validateSpec({ schema: "rewa.spec/1", rules: [{ id: "a", rule: "r", criterion: "c", check: "t" }, { id: "a", rule: "r", criterion: "c", check: "t" }] })).toMatch(/more than once/);
    expect(validateSpec({ schema: "rewa.spec/1", rules: [{ id: "", rule: "r", criterion: "c", check: "t" }] })).toMatch(/id/);
  });
});

describe("validateRelease", () => {
  it("accepts an artifact and at least one checksum", () => {
    expect(validateRelease({ schema: "rewa.release/1", artifact: "bin/app", checksums: [{ file: "bin/app", sha256: "a".repeat(64) }] })).toBeUndefined();
  });

  it("rejects a wrong schema, no checksums and a bad digest", () => {
    expect(validateRelease([])).toMatch(/JSON object/);
    expect(validateRelease({ schema: "rewa.release/2", artifact: "a", checksums: [] })).toMatch(/rewa.release\/1/);
    expect(validateRelease({ schema: "rewa.release/1", artifact: "a", checksums: [] })).toMatch(/at least one file/);
    expect(validateRelease({ schema: "rewa.release/1", artifact: "a", checksums: [{ file: "a", sha256: "abc" }] })).toMatch(/64 hex/);
    expect(validateRelease({ schema: "rewa.release/1", artifact: "", checksums: [{ file: "a", sha256: "a".repeat(64) }] })).toMatch(/artifact/);
  });
});
