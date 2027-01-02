// `rewa web measure` on the to-do fixture: the behaviour check gates the
// measurement, the port is measured on both sides in turn, the receipt binds
// the numbers and the limits, and `rewa web verify` catches a changed number.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REWA } from "../../src/product.js";
import type { Calm } from "../../src/rewa/measure/calm.js";
import { openBrowser, type OpenedBrowser } from "../../src/rewa/web/browser.js";
import { DEFAULT_WEB_PERFORMANCE } from "../../src/rewa/web/config.js";
import { DEFAULT_WEB_RUNS, WEB_MEASURE_SCHEMA, type WebMeasureOutcome, measureWeb } from "../../src/rewa/web/measure.js";
import { verifyWebReceipt } from "../../src/rewa/web/receipt.js";
import { webMeasureCommand } from "../../src/toolkit-cli/commands/web.js";
import { run } from "../../src/toolkit-cli.js";
import { webProject } from "../helpers/web-fixture.js";

const BROWSER = { timeout: 240_000 };
const IDS = ["ttfb", "fcp", "lcp", "cls", "interaction", "domNodes", "requests", "transferredBytes", "scriptBytes"];

const quiet: Calm = { before: async () => 0, busy: () => 0 };
const show = (x: unknown) => JSON.stringify(x, null, 2);

let work: string;
let runs: string;
let n = 0;
let browser: OpenedBrowser | undefined;

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "rewa-web-measure-"));
  runs = join(work, "runs");
  try {
    browser = await openBrowser();
  } catch {
    browser = undefined;
  }
});
afterAll(async () => {
  await browser?.browser.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** A copy of the fixture with one flow, so a measurement of five runs stays short. */
async function project(name: string, source: string, candidate: string, extra: Record<string, unknown> = {}) {
  const p = await webProject(join(work, `${name}-${++n}`), source, candidate, extra);
  writeFileSync(
    join(p.dir, "flows.json"),
    JSON.stringify({
      schema: "rewa.web-flows/1",
      flows: [{ name: "list", steps: [{ goto: "/" }, { expectVisible: { role: "heading", name: "Việc cần làm" } }, { snapshot: "list" }] }],
    }),
  );
  return p;
}

const measure = (configPath: string, runId: string, more: Partial<Parameters<typeof measureWeb>[0]> = {}) =>
  measureWeb({ configPath, runsDir: runs, runId, runs: 5, quiet, ...more });

describe("web measure without a browser", () => {
  it("uses ten runs by default", () => {
    expect(DEFAULT_WEB_RUNS).toBe(10);
  });

  it("exits 3 for fewer runs than the minimum", async () => {
    const p = await project("short", "source", "good");
    const r = await measure(p.config, "short", { runs: 4 });
    expect(r).toMatchObject({ schema: WEB_MEASURE_SCHEMA, decision: "incomplete", exitCode: 3, metrics: [] });
    expect(r.reason).toMatch(/runs must be a whole number from 5 to 200/);
    expect(existsSync(r.reportFile)).toBe(true);
    expect(r.receiptFile).toBeUndefined();
  });

  it("exits 3 when there is no browser", async () => {
    const p = await project("nobrowser", "source", "good");
    const loader = async (): Promise<never> => {
      throw new Error("no browser here");
    };
    const r = await measure(p.config, "nobrowser", { loader });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, metrics: [] });
    expect(r.reason).toMatch(/incomplete|cannot load playwright-core/);
  });

  it("prints JSON and text through the command with exit 3 for too few runs", async () => {
    const p = await project("cli", "source", "good");
    const call = async (args: string[]): Promise<[number, string, string]> => {
      const io = { out: "", err: "" };
      const code = await run(["web", "measure", ...args], { out: (t) => (io.out += t), err: (t) => (io.err += t) }, REWA, () => "0", {
        commands: [webMeasureCommand],
        context: { cwd: p.dir },
      });
      return [code, io.out, io.err];
    };
    const [jsonCode, jsonOut] = await call(["--config", p.config, "--runs", "4", "--runs-dir", runs, "--json"]);
    expect(jsonCode).toBe(3);
    expect(JSON.parse(jsonOut)).toMatchObject({ schema: WEB_MEASURE_SCHEMA, decision: "incomplete", exitCode: 3 });

    const [textCode, textOut] = await call(["--config", p.config, "--runs", "4", "--runs-dir", runs]);
    expect(textCode).toBe(3);
    expect(textOut).toContain("REWA web measure   INCOMPLETE");
    expect(textOut).toMatch(/runs must be a whole number from 5 to 200/);
  });
});

describe.sequential("web measure in Chromium", () => {
  it("measures both sides in turn, prints lab values and writes a sealed receipt that verify accepts", async (ctx) => {
    if (browser === undefined) return ctx.skip();
    const p = await project("good", "source", "good");
    const r = await measure(p.config, "good");
    expect(r.decision, show(r)).toBe("passed");
    expect(r.exitCode).toBe(0);
    expect(r.lab).toBe(true);
    expect(r.runs).toBe(5);
    expect(r.metrics.map((m) => m.id)).toEqual(IDS);
    expect(r.metrics.filter((m) => !m.measured).map((m) => m.id), show(r.metrics)).toEqual([]);
    expect(r.thresholds).toEqual(DEFAULT_WEB_PERFORMANCE);
    expect(r.check).toMatchObject({ decision: "passed", exitCode: 0 });
    expect(r.receiptFile).toBeDefined();

    const report = JSON.parse(readFileSync(r.reportFile, "utf8")) as WebMeasureOutcome;
    expect(report.metrics).toHaveLength(9);
    expect(report.metrics[0]).toMatchObject({ id: "ttfb", measured: true, judged: true });
    expect(report.metrics[0]!.original).toMatchObject({ runs: 5 });

    const receipt = JSON.parse(readFileSync(r.receiptFile!, "utf8")) as {
      schema: string;
      decision: string;
      performance: { runs: number; lab: boolean; thresholds: unknown; metrics: unknown[] };
    };
    expect(receipt.schema).toBe("rewa.web-receipt/1");
    expect(receipt.decision).toBe("passed");
    expect(receipt.performance.runs).toBe(5);
    expect(receipt.performance.lab).toBe(true);
    expect(receipt.performance.thresholds).toEqual(DEFAULT_WEB_PERFORMANCE);
    expect(receipt.performance.metrics).toHaveLength(9);

    const v = await verifyWebReceipt(r.receiptFile!);
    expect(v, show(v)).toMatchObject({ decision: "passed", exitCode: 0 });

    const originalReceipt = readFileSync(r.receiptFile!, "utf8");
    const changed = JSON.parse(originalReceipt) as { performance: { metrics: { original: { median: number } }[] } };
    changed.performance.metrics[0]!.original!.median += 1;
    writeFileSync(r.receiptFile!, JSON.stringify(changed, null, 2) + "\n");
    const badReceipt = await verifyWebReceipt(r.receiptFile!);
    expect(badReceipt.decision).toBe("invalid");
    expect(badReceipt.exitCode).toBe(4);
    expect(badReceipt.invalid.map((f) => f.field)).toContain("seal");
    writeFileSync(r.receiptFile!, originalReceipt);

    const originalReport = readFileSync(r.reportFile, "utf8");
    const changedReport = JSON.parse(originalReport) as { metrics: { candidate: { median: number } }[] };
    changedReport.metrics[0]!.candidate!.median += 1;
    writeFileSync(r.reportFile, JSON.stringify(changedReport, null, 2) + "\n");
    const badReport = await verifyWebReceipt(r.receiptFile!);
    expect(badReport.decision).toBe("invalid");
    expect(badReport.exitCode).toBe(4);
    expect(badReport.invalid.map((f) => f.field)).toContain("report.sha256");
    writeFileSync(r.reportFile, originalReport);
  }, BROWSER);

  it("ends with the behaviour check's exit code before measuring when behaviour differs", async (ctx) => {
    if (browser === undefined) return ctx.skip();
    const p = await project("wrong", "source", "wrong-count");
    const r = await measure(p.config, "wrong");
    expect(r.decision, show(r)).toBe("failed");
    expect(r.exitCode).toBe(1);
    expect(r.metrics).toEqual([]);
    expect(r.receiptFile).toBeUndefined();
    expect(r.check).toMatchObject({ decision: "failed", exitCode: 1 });
    expect(r.flows[0]).toMatchObject({ name: "list", status: "failed" });
  }, BROWSER);

  it("fails a candidate with too many script bytes and names the threshold", async (ctx) => {
    if (browser === undefined) return ctx.skip();
    const p = await project("heavy", "source", "good");
    const html = readFileSync(join(p.dir, "good", "index.html"), "utf8").replace("</body>", '<script src="/big.js"></script>\n  </body>');
    writeFileSync(join(p.dir, "good", "index.html"), html);
    writeFileSync(join(p.dir, "good", "big.js"), "//" + "x".repeat(200_000));
    const r = await measure(p.config, "heavy");
    expect(r.decision, show(r)).toBe("failed");
    expect(r.exitCode).toBe(1);
    expect(r.reason).toMatch(/Script bytes/);
    const script = r.metrics.find((m) => m.id === "scriptBytes")!;
    expect(script.thresholds.some((t) => t.exceeded)).toBe(true);
    expect(script.thresholds.find((t) => t.name === "Script bytes")).toMatchObject({ limit: 170_000, exceeded: true });
    expect(r.receiptFile).toBeDefined();
    const receipt = JSON.parse(readFileSync(r.receiptFile!, "utf8")) as { decision: string; performance: { decision: string } };
    expect(receipt).toMatchObject({ decision: "failed", performance: { decision: "failed" } });
    const v = await verifyWebReceipt(r.receiptFile!);
    expect(v).toMatchObject({ decision: "failed", exitCode: 1 });
  }, BROWSER);
});
