// Performance numbers recorded at a web checkpoint: timing and size of a page
// with a slow script and an image, null for a metric that cannot be read, and
// a comparison that ignores the numbers so a slower page is not a behaviour
// difference.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalDigest } from "../../src/rewa/canonical.js";
import { openBrowser, type OpenedBrowser } from "../../src/rewa/web/browser.js";
import {
  type Checkpoint,
  type FlowRun,
  attachCollector,
  normalizeCheckpoint,
  normalizeRun,
} from "../../src/rewa/web/capture.js";
import { compareFlowRuns } from "../../src/rewa/web/compare.js";
import { DEFAULT_WEB_LIMITS, type WebConfig } from "../../src/rewa/web/config.js";
import { type PerfMetrics, capturePerformance } from "../../src/rewa/web/perf.js";
import { FLOW_SCHEMA, type StoredFlow, loadStoredFlow, recordWeb } from "../../src/rewa/web/record.js";
import { webProject } from "../helpers/web-fixture.js";

const CAPTURE_CONFIG: Pick<WebConfig, "capture" | "limits"> = {
  capture: { aria: true, title: true, dom: { ignoreAttributes: [], dropElementsWithAttribute: [] }, network: false },
  limits: { ...DEFAULT_WEB_LIMITS },
};

const HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>Performance fixture</title>
    <style>body { margin: 0 } img { display: block; width: 400px; height: 300px }</style>
  </head>
  <body>
    <h1>Performance fixture</h1>
    <p>Text that paints before the slow script runs.</p>
    <img src="/image.svg" width="400" height="300" alt="fixture">
    <script src="/slow.js"></script>
  </body>
</html>`;
const SLOW_JS = `const end = Date.now() + 150;
while (Date.now() < end) {}
const p = document.createElement("p");
p.textContent = "slow script done";
document.body.appendChild(p);`;
const IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#336699"/></svg>`;

let browser: OpenedBrowser | undefined;
let server: Server;
let origin = "";

beforeAll(async () => {
  try {
    browser = await openBrowser();
  } catch {
    browser = undefined;
  }
  server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path === "/slow.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(SLOW_JS);
    } else if (path === "/image.svg") {
      res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store" });
      res.end(IMAGE_SVG);
    } else {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(HTML);
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await browser?.browser.close().catch(() => undefined);
  await new Promise<void>((r) => server.close(() => r()));
});

const checkpoint = (perf?: PerfMetrics): Checkpoint => ({
  name: "list",
  url: "/",
  title: "Performance fixture",
  aria: "- heading \"Performance fixture\"",
  ...(perf === undefined ? {} : { perf }),
  pageErrors: 0,
  uncomparable: [],
});

const flow = (perf?: PerfMetrics): FlowRun => ({ flow: "list", checkpoints: [checkpoint(perf)], uncomparable: [], ms: 10 });

const fast: PerfMetrics = {
  ttfbMs: 10,
  fcpMs: 40,
  lcpMs: 80,
  cls: 0,
  interactionMs: 0,
  interactionSource: "longtask",
  domNodes: 20,
  requests: 3,
  transferredBytes: 1000,
  scriptBytes: 400,
  notMeasured: [],
};
const slow: PerfMetrics = {
  ttfbMs: 500,
  fcpMs: 900,
  lcpMs: 2000,
  cls: 0.2,
  interactionMs: 300,
  interactionSource: "longtask",
  domNodes: 5000,
  requests: 40,
  transferredBytes: 900_000,
  scriptBytes: 700_000,
  notMeasured: [],
};

describe("web performance metrics", () => {
  it("stores null and lists a metric that cannot be read, never 0", async () => {
    const page = { evaluate: async () => null } as unknown as Page;
    const perf = await capturePerformance(page, { requestStats: () => ({ requests: 0, transferredBytes: 0, scriptBytes: 0 }) });
    expect(perf).toMatchObject({
      ttfbMs: null,
      fcpMs: null,
      lcpMs: null,
      cls: null,
      interactionMs: null,
      interactionSource: null,
      domNodes: null,
      requests: 0,
      transferredBytes: 0,
      scriptBytes: 0,
    });
    expect(perf.notMeasured).toEqual(["ttfb", "fcp", "lcp", "cls", "interaction", "domNodes"]);
  });

  it("treats a slower page as equal in behaviour", () => {
    const diffs = compareFlowRuns(normalizeRun(flow(fast), []), normalizeRun(flow(slow), []), ["source", "candidate"]);
    expect(diffs).toEqual([]);
  });

  it("still reports a behaviour difference beside different timing", () => {
    const changed: FlowRun = {
      ...flow(slow),
      checkpoints: [{ ...checkpoint(slow), title: "Other title" }],
    };
    const diffs = compareFlowRuns(normalizeRun(flow(fast), []), normalizeRun(changed, []), ["source", "candidate"]);
    expect(diffs.map((d) => d.field)).toEqual(["title"]);
  });

  it("loads an old record without perf and compares it with a new run", () => {
    const dir = mkdtempSync(join(tmpdir(), "rewa-web-perf-"));
    try {
      mkdirSync(join(dir, "flows"));
      const old: StoredFlow = { schema: FLOW_SCHEMA, flow: "list", checkpoints: [checkpoint()], uncomparable: [], ms: 5 };
      writeFileSync(join(dir, "flows", "list.json"), JSON.stringify(old));
      const loaded = loadStoredFlow(dir, "list", canonicalDigest(old));
      expect(loaded.checkpoints[0].perf).toBeUndefined();
      expect(normalizeCheckpoint(checkpoint(), []).perf).toBeUndefined();
      expect(normalizeCheckpoint(checkpoint(slow), []).perf).toEqual(slow);
      expect(compareFlowRuns(normalizeRun(loaded, []), normalizeRun(flow(slow), []), ["source", "candidate"])).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads non-zero numbers from a page with a slow script and an image", async (ctx) => {
    if (browser === undefined) return ctx.skip();
    const context = await browser.browser.newContext();
    try {
      const page = await context.newPage();
      const collector = attachCollector(context, page, CAPTURE_CONFIG);
      try {
        await page.goto(origin + "/", { waitUntil: "load" });
        await page.waitForTimeout(150);
        const perf = await capturePerformance(page, collector);
        expect(perf.ttfbMs, JSON.stringify(perf)).toBeGreaterThan(0);
        expect(perf.fcpMs, JSON.stringify(perf)).toBeGreaterThan(0);
        expect(perf.lcpMs, JSON.stringify(perf)).toBeGreaterThan(0);
        expect(perf.cls, JSON.stringify(perf)).not.toBeNull();
        expect(perf.interactionMs, JSON.stringify(perf)).not.toBeNull();
        expect(perf.interactionSource, JSON.stringify(perf)).toBe("longtask");
        expect(perf.interactionMs!, JSON.stringify(perf)).toBeGreaterThan(0);
        expect(perf.domNodes, JSON.stringify(perf)).toBeGreaterThan(0);
        expect(perf.requests, JSON.stringify(perf)).toBeGreaterThanOrEqual(3);
        expect(perf.transferredBytes, JSON.stringify(perf)).toBeGreaterThan(0);
        expect(perf.scriptBytes, JSON.stringify(perf)).toBeGreaterThan(0);
        expect(perf.notMeasured).toEqual([]);
      } finally {
        collector.close();
      }
    } finally {
      await context.close();
    }
  }, 60_000);

  it("stores a TTFB above zero in a recorded checkpoint under the fixed clock", async (ctx) => {
    if (browser === undefined) return ctx.skip();
    const dir = mkdtempSync(join(tmpdir(), "rewa-web-perf-ttfb-"));
    try {
      const p = await webProject(join(dir, "project"), "source", "good");
      writeFileSync(
        join(p.dir, "flows.json"),
        JSON.stringify({ schema: "rewa.web-flows/1", flows: [{ name: "list", steps: [{ goto: "/" }, { snapshot: "list" }] }] }),
      );
      const rec = await recordWeb({ configPath: p.config });
      expect(rec, JSON.stringify(rec)).toMatchObject({ status: "complete", exitCode: 0 });
      const record = JSON.parse(readFileSync(rec.recordFile, "utf8")) as { flows: { name: string; sha256: string }[] };
      const stored = loadStoredFlow(rec.dir, record.flows[0]!.name, record.flows[0]!.sha256);
      const perf = stored.checkpoints[0]!.perf!;
      expect(typeof perf.ttfbMs, JSON.stringify(perf)).toBe("number");
      expect(perf.ttfbMs, JSON.stringify(perf)).toBeGreaterThan(0);
      expect(perf.notMeasured).not.toContain("ttfb");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }, 120_000);

  it("reports a metric as null when the browser has no PerformanceObserver", async (ctx) => {
    if (browser === undefined) return ctx.skip();
    const context = await browser.browser.newContext();
    try {
      const page = await context.newPage();
      await page.addInitScript({
        content: `Object.defineProperty(window, "PerformanceObserver", { value: undefined, configurable: true });`,
      });
      const collector = attachCollector(context, page, CAPTURE_CONFIG);
      try {
        await page.goto(origin + "/", { waitUntil: "load" });
        const perf = await capturePerformance(page, collector);
        expect(perf.fcpMs, JSON.stringify(perf)).toBeNull();
        expect(perf.lcpMs, JSON.stringify(perf)).toBeNull();
        expect(perf.cls, JSON.stringify(perf)).toBeNull();
        expect(perf.interactionMs, JSON.stringify(perf)).toBeNull();
        expect(perf.interactionSource).toBeNull();
        expect(perf.notMeasured).toEqual(expect.arrayContaining(["fcp", "lcp", "cls", "interaction"]));
        expect(perf.ttfbMs).not.toBeNull();
        expect(perf.domNodes).not.toBeNull();
      } finally {
        collector.close();
      }
    } finally {
      await context.close();
    }
  }, 60_000);
});
