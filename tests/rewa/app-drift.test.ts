// rewa app drift (W27): which recorded answers changed in the source or the
// candidate, and app verify names a receipt whose source moved on as stale.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VERDICTS, driftApp } from "../../src/rewa/app/drift.js";
import { verifyAppReceipt } from "../../src/rewa/app/receipt.js";
import { recordApp } from "../../src/rewa/app/record.js";
import { replayApp } from "../../src/rewa/app/replay.js";

const FIXTURE = join(__dirname, "..", "fixtures", "app", "mv");
let work: string;
let n = 0;

function project(candidate: string): { dir: string; config: string } {
  const dir = join(work, "p" + ++n);
  cpSync(FIXTURE, dir, { recursive: true });
  const config = join(dir, "rewa.app.json");
  writeFileSync(config, JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.mjs"] }, candidate: { run: ["node", candidate] }, fresh: ["data"], cases: "cases.jsonl" }));
  return { dir, config };
}

const changeSource = (dir: string) => {
  const file = join(dir, "cli.mjs");
  writeFileSync(file, readFileSync(file, "utf8").replace('console.log("moved "', 'console.log("Moved "'));
};

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-app-drift-"));
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 });
});

describe("app drift", () => {
  it("reports no drift when the source and the candidate still give the recorded answers", async () => {
    const { config } = project("good-move.mjs");
    expect((await recordApp({ configPath: config })).exitCode).toBe(0);
    const d = await driftApp({ configPath: config });
    expect(d).toMatchObject({ schema: "rewa.app-drift/1", decision: "passed", exitCode: 0, stale: false, cases: 1, changed: [], failing: [], candidateChecked: true });
  });

  it("names a changed source, says the candidate is still old, and marks the old receipt stale in app verify", async () => {
    const { dir, config } = project("good-move.mjs");
    await recordApp({ configPath: config });
    const passed = await replayApp({ configPath: config, runsDir: join(work, "runs"), runId: "r" + n });
    expect(passed.decision).toBe("passed");
    changeSource(dir);
    const d = await driftApp({ configPath: config });
    expect(d).toMatchObject({ decision: "failed", exitCode: 1, stale: true, failing: [] });
    expect(d.changed).toEqual([expect.objectContaining({ case: "move", fields: ["stdout"], verdict: VERDICTS.candidateStillOld })]);
    expect(d.changed[0].witness).toContain("Moved");
    const sourceOnly = await driftApp({ configPath: config, sourceOnly: true });
    expect(sourceOnly.changed[0].verdict).toBe(VERDICTS.sourceChanged);
    expect(sourceOnly.candidateChecked).toBe(false);
    const v = await verifyAppReceipt(passed.receiptFile!);
    expect(v).toMatchObject({ decision: "invalid", exitCode: 4 });
    expect(v.reason).toContain("stale");
    expect(v.reason).toContain("rewa app drift");
    expect((await replayApp({ configPath: config, runsDir: join(work, "runs"), runId: "stale" + n })).decision).toBe("incomplete");
  });

  it("names a candidate regression when only the candidate differs from the record", async () => {
    const { config } = project("bad-copy.mjs");
    await recordApp({ configPath: config });
    const d = await driftApp({ configPath: config });
    expect(d).toMatchObject({ decision: "failed", exitCode: 1, stale: false, changed: [] });
    expect(d.failing).toEqual([expect.objectContaining({ case: "move", verdict: VERDICTS.candidateRegression })]);
  });

  it("is incomplete without a record", async () => {
    const { config } = project("good-move.mjs");
    expect(await driftApp({ configPath: config })).toMatchObject({ decision: "incomplete", exitCode: 3 });
  });
});
