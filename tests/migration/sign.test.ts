// signStage, status, the terminal requirement and the signatures of a whole migration.

import { describe, expect, it } from "vitest";
import { checkStage } from "../../src/migration/check.js";
import { readRecord } from "../../src/migration/record.js";
import { signStage, status } from "../../src/migration/sign.js";
import { NOW, VALID_RELEASE, VALID_SPEC, fakeTerminal, project, readyProbe, recordOriginalNow, rewritePlan, sha256, startRecord } from "./helpers.js";

describe("signStage", () => {
  it("refuses without a terminal", async () => {
    const at = project({ "migration/charter.md": "charter\n", "migration/risks.md": "risks\n" });
    startRecord(at.root);
    await expect(signStage(at.root, "assess", { by: "alice", why: "reviewed", now: NOW }, { probe: readyProbe })).rejects.toThrow(/needs a terminal/);
    expect(readRecord(at.root)!.stages.assess).toBeUndefined();
  });

  it("refuses a bad request, a missing record and a stage with unmet criteria", async () => {
    const at = project();
    await expect(signStage(at.root, "deploy" as never, { by: "alice", why: "ok" }, { terminal: fakeTerminal() })).rejects.toThrow(/unknown stage/);
    await expect(signStage(at.root, "assess", { by: " ", why: "ok" }, { terminal: fakeTerminal() })).rejects.toThrow(/non-empty name/);
    await expect(signStage(at.root, "assess", { by: "alice", why: " " }, { terminal: fakeTerminal() })).rejects.toThrow(/non-empty reason/);
    await expect(signStage(at.root, "assess", { by: "alice", why: "ok" }, { terminal: fakeTerminal() })).rejects.toThrow(/no migration is recorded/);
    startRecord(at.root);
    await expect(signStage(at.root, "assess", { by: "alice", why: "ok", now: NOW }, { probe: readyProbe, terminal: fakeTerminal() })).rejects.toThrow(/cannot sign assess/);
    expect(readRecord(at.root)!.stages.assess).toBeUndefined();
  });

  it("writes nothing when the person says no", async () => {
    const at = project({ "migration/charter.md": "charter\n", "migration/risks.md": "risks\n" });
    startRecord(at.root);
    await expect(signStage(at.root, "assess", { by: "alice", why: "reviewed", now: NOW }, { probe: readyProbe, terminal: fakeTerminal(false) })).rejects.toThrow(/cancelled/);
    expect(readRecord(at.root)!.stages.assess).toBeUndefined();
  });

  it("records a signature with the SHA-256 of every file the check covered", async () => {
    const at = project({ "migration/charter.md": "charter\n", "migration/risks.md": "risks\n" });
    startRecord(at.root);
    const signed = await signStage(at.root, "assess", { by: "alice", why: "reviewed", now: NOW }, { probe: readyProbe, terminal: fakeTerminal() });
    expect(signed.signature).toEqual({
      by: "alice",
      why: "reviewed",
      at: NOW,
      files: { "migration/charter.md": sha256("charter\n"), "migration/risks.md": sha256("risks\n") },
    });
    expect(readRecord(at.root)!.stages.assess!.signatures).toEqual([signed.signature]);
  });

  it("replaces the earlier signature of the same person when that person signs again", async () => {
    const at = project({ "migration/charter.md": "charter\n", "migration/risks.md": "risks\n" });
    startRecord(at.root);
    const options = { probe: readyProbe, terminal: fakeTerminal() };
    await signStage(at.root, "assess", { by: "alice", why: "first", now: NOW }, options);
    at.write("migration/charter.md", "charter, edited\n");
    await signStage(at.root, "assess", { by: "alice", why: "second", now: NOW }, options);
    const signatures = readRecord(at.root)!.stages.assess!.signatures;
    expect(signatures).toHaveLength(1);
    expect(signatures[0]).toMatchObject({ by: "alice", why: "second", files: { "migration/charter.md": sha256("charter, edited\n") } });
  });

  it("marks evidence of a signed stage as changed when the rewrite state changes", async () => {
    const at = project({ "src/a.ts": "export const a = 1;\n" });
    startRecord(at.root);
    at.write(".rewa/rewrite/plan.json", rewritePlan("go", ["a"]));
    at.write(".rewa/rewrite/state.json", JSON.stringify({ a: { status: "passed" } }));
    at.write(".rewa/rewrite/original.json", recordOriginalNow(at.root));
    await signStage(at.root, "build", { by: "alice", why: "ok", now: NOW }, { terminal: fakeTerminal() });
    at.write(".rewa/rewrite/state.json", JSON.stringify({ a: { status: "passed", at: "later" } }));
    const check = await checkStage(at.root, readRecord(at.root)!, "build");
    expect(check.unmet).toEqual([]);
    expect(check.changed.map((c) => c.id)).toEqual(["packages"]);
    expect(check.exitCode).toBe(3);
  });
});

describe("status", () => {
  it("names the first stage without a valid signature, the criteria met and every signature", async () => {
    const at = project();
    startRecord(at.root);
    const options = { probe: readyProbe };
    let current = await status(at.root, readRecord(at.root)!, options);
    expect(current).toMatchObject({ stage: "assess", met: 1, total: 3, done: false, signatures: [] });
    expect(current.unmet.map((c) => c.id)).toEqual(["charter", "risks"]);

    at.write("migration/charter.md", "charter\n");
    at.write("migration/risks.md", "risks\n");
    await signStage(at.root, "assess", { by: "alice", why: "reviewed", now: NOW }, { ...options, terminal: fakeTerminal() });
    current = await status(at.root, readRecord(at.root)!, options);
    expect(current).toMatchObject({ stage: "specify", met: 0, total: 2, done: false });
    expect(current.signatures).toEqual([{ stage: "assess", by: "alice", why: "reviewed", at: NOW, intact: true, changedFiles: [] }]);

    at.write("migration/charter.md", "charter, edited\n");
    current = await status(at.root, readRecord(at.root)!, options);
    expect(current.stage).toBe("assess");
    expect(current.signatures[0]).toMatchObject({ intact: false, changedFiles: ["migration/charter.md"] });
  });

  it("walks all eight stages and shows every signature when the migration is signed", async () => {
    const at = project({ "src/a.ts": "export const a = 1;\n" });
    startRecord(at.root, "typescript", "go");
    const options = { probe: readyProbe, approve: true, run: async () => 0 };
    const sign = async (stage: Parameters<typeof signStage>[1], by = "alice"): Promise<void> => {
      await signStage(at.root, stage, { by, why: "reviewed", now: NOW }, { ...options, terminal: fakeTerminal() });
    };

    at.write("migration/charter.md", "charter\n");
    at.write("migration/risks.md", "risks\n");
    await sign("assess");

    at.write("migration/spec.json", VALID_SPEC);
    at.write("migration/oracle-proof.md", "proof\n");
    await sign("specify");

    at.write("migration/design.md", "design\n");
    at.write("migration/translation.md", "translation\n");
    at.write(".rewa/rewrite/plan.json", rewritePlan("go", ["a"]));
    await sign("design");

    at.write("migration/pilot.md", "pilot\n");
    await sign("pilot");

    at.write(".rewa/rewrite/state.json", JSON.stringify({ a: { status: "passed" } }));
    at.write(".rewa/rewrite/original.json", recordOriginalNow(at.root));
    await sign("build");

    at.write("migration/native-tests.md", "tests\n");
    at.write("migration/performance.md", "perf\n");
    at.write("migration/security.md", "sec\n");
    await sign("verify", "alice");
    await sign("verify", "bob");

    at.write("migration/release.json", VALID_RELEASE);
    at.write("migration/rollback.md", "rollback\n");
    at.write("migration/cutover.md", "cutover\n");
    at.write("migration/go-no-go.md", "go\n");
    await sign("release");

    at.write("migration/decommission.md", "decommission\n");
    at.write("migration/retrospective.md", "retrospective\n");
    at.write("migration/evidence-index.md", "index\n");
    await sign("retire");

    const final = await status(at.root, readRecord(at.root)!, options);
    expect(final.done).toBe(true);
    expect(final.stage).toBeUndefined();
    expect(final.met).toBe(3);
    expect(final.total).toBe(3);
    expect(final.unmet).toEqual([]);
    expect(final.signatures.map((signature) => `${signature.stage}:${signature.by}`)).toEqual([
      "assess:alice",
      "specify:alice",
      "design:alice",
      "pilot:alice",
      "build:alice",
      "verify:alice",
      "verify:bob",
      "release:alice",
      "retire:alice",
    ]);
    expect(final.signatures.every((signature) => signature.intact)).toBe(true);
  });
});
