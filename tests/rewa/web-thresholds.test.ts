// The rules of `rewa web measure` without a browser: the spread rule, the
// hard limits in the `performance` block, a busy machine, and a metric that
// was not measured.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULT_WEB_PERFORMANCE, WebUsageError, effectivePerformance, loadWebConfig } from "../../src/rewa/web/config.js";
import { type WebMetricId, type WebMetricInput, formatWebSeries, judgeWebMetrics, webMetricFailures } from "../../src/rewa/web/measure.js";

const dir = mkdtempSync(join(tmpdir(), "rewa-web-thresholds-"));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

function configFile(performance?: unknown): string {
  const flows = join(dir, "flows.json");
  writeFileSync(flows, JSON.stringify({ schema: "rewa.web-flows/1", flows: [{ name: "home", steps: [{ goto: "/" }] }] }));
  const file = join(dir, `rewa.web.${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(
    file,
    JSON.stringify({
      schema: "rewa.web/1",
      source: { serve: { name: "app", run: ["node", "source.mjs"], ready: "http://127.0.0.1:3000/" } },
      candidate: { serve: { name: "port", run: ["node", "port.mjs"], ready: "http://127.0.0.1:3001/" } },
      flows: "flows.json",
      ...(performance === undefined ? {} : { performance }),
    }),
  );
  return file;
}

const IDS: readonly WebMetricId[] = ["ttfb", "fcp", "lcp", "cls", "interaction", "domNodes", "requests", "transferredBytes", "scriptBytes"];
const SMALL: Record<WebMetricId, number> = {
  ttfb: 100,
  fcp: 100,
  lcp: 100,
  cls: 0,
  interaction: 0,
  domNodes: 10,
  requests: 2,
  transferredBytes: 1_000,
  scriptBytes: 1_000,
};
const five = (x: number): number[] => [x, x, x, x, x];

function inputs(over: Partial<Record<WebMetricId, Partial<WebMetricInput>>> = {}): WebMetricInput[] {
  return IDS.map((id) => ({
    id,
    original: over[id]?.original ?? five(SMALL[id]),
    candidate: over[id]?.candidate ?? five(SMALL[id]),
    ...(id === "interaction" ? { interactionSources: over[id]?.interactionSources ?? ["event", "event", "event", "event", "event"] } : {}),
  }));
}

const byId = (metrics: ReturnType<typeof judgeWebMetrics>, id: WebMetricId) => metrics.find((m) => m.id === id)!;

describe("performance limits in the configuration", () => {
  it("uses the defaults when the block is absent", () => {
    const c = loadWebConfig(configFile());
    expect(c.performance).toEqual(DEFAULT_WEB_PERFORMANCE);
  });

  it("lets a larger value loosen a limit and ignores a smaller one", () => {
    const c = loadWebConfig(configFile({ lcpMs: 4_000, ttfbMs: 100, cls: 0.05, scriptBytes: 300_000 }));
    expect(c.performance).toEqual({ ...DEFAULT_WEB_PERFORMANCE, lcpMs: 4_000, scriptBytes: 300_000 });
    expect(effectivePerformance({ fcpMs: 2_500, inpMs: 50 })).toEqual({ ...DEFAULT_WEB_PERFORMANCE, fcpMs: 2_500 });
  });

  it("rejects an unknown key or a negative value", () => {
    for (const bad of [{ lcp: 3000 }, { lcpMs: -1 }, { scriptBytes: 1.5 }]) {
      let caught: unknown;
      try {
        loadWebConfig(configFile(bad));
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(WebUsageError);
      expect((caught as WebUsageError).exitCode).toBe(2);
    }
  });
});

describe("relative verdict", () => {
  it("prints the metrics in the fixed order", () => {
    expect(judgeWebMetrics(inputs(), DEFAULT_WEB_PERFORMANCE, 0).map((m) => m.id)).toEqual(IDS);
  });

  it("calls a metric worse only when the spreads do not touch and the candidate is slower", () => {
    const worse = judgeWebMetrics(inputs({ lcp: { original: [100, 101, 102, 103, 104], candidate: [200, 201, 202, 203, 204] } }), DEFAULT_WEB_PERFORMANCE, 0);
    expect(byId(worse, "lcp")).toMatchObject({ port: "worse", judged: true });
    expect(byId(worse, "lcp").said).toMatch(/slower$/);
    expect(webMetricFailures(worse).join(" ")).toContain("LCP");

    const better = judgeWebMetrics(inputs({ lcp: { original: [200, 201, 202, 203, 204], candidate: [100, 101, 102, 103, 104] } }), DEFAULT_WEB_PERFORMANCE, 0);
    expect(byId(better, "lcp").port).toBe("better");
    expect(byId(better, "lcp").said).toMatch(/faster$/);
    expect(webMetricFailures(better)).toEqual([]);
  });

  it("calls overlapping spreads the same", () => {
    const same = judgeWebMetrics(inputs({ lcp: { original: [100, 101, 102, 103, 104], candidate: [102, 103, 104, 105, 106] } }), DEFAULT_WEB_PERFORMANCE, 0);
    expect(byId(same, "lcp")).toMatchObject({ port: "same", factor: 1 });
    expect(byId(same, "lcp").said).toMatch(/no clear difference/);
    expect(webMetricFailures(same)).toEqual([]);
  });

  it("says not clear on a busy machine and does not judge the timing lines", () => {
    const busy = judgeWebMetrics(
      inputs({
        lcp: { original: [100, 101, 102, 103, 104], candidate: [3_000, 3_001, 3_002, 3_003, 3_004] },
        domNodes: { original: [10, 10, 10, 10, 10], candidate: [100, 100, 100, 100, 100] },
      }),
      DEFAULT_WEB_PERFORMANCE,
      0.8,
    );
    expect(byId(busy, "lcp")).toMatchObject({ port: "same", said: "not clear", judged: false, thresholds: [] });
    expect(byId(busy, "ttfb")).toMatchObject({ said: "not clear", judged: false });
    expect(byId(busy, "domNodes")).toMatchObject({ port: "worse", judged: true });
    expect(webMetricFailures(busy).join(" ")).not.toContain("LCP");
  });

  it("prints and records a metric that was not measured as not measured and not judged", () => {
    const missing = judgeWebMetrics(inputs({ lcp: { original: [null, null, null, null, null], candidate: [null, null, null, null, null] } }), DEFAULT_WEB_PERFORMANCE, 0);
    const lcp = byId(missing, "lcp");
    expect(lcp).toMatchObject({ measured: false, judged: false, said: "not measured", original: null, candidate: null, thresholds: [] });
    expect(formatWebSeries(lcp.original, lcp.unit)).toBe("not measured");
    expect(webMetricFailures(missing)).toEqual([]);

    const oneSide = judgeWebMetrics(inputs({ fcp: { candidate: [null, null, null, null, null] } }), DEFAULT_WEB_PERFORMANCE, 0);
    expect(byId(oneSide, "fcp")).toMatchObject({ measured: false, judged: false });
  });
});

describe("hard limits", () => {
  it("fails LCP, FCP, TTFB and CLS above their defaults and names the threshold", () => {
    const metrics = judgeWebMetrics(
      inputs({
        lcp: { candidate: five(3_000) },
        fcp: { candidate: five(2_000) },
        ttfb: { candidate: five(900) },
        cls: { candidate: five(0.2) },
      }),
      DEFAULT_WEB_PERFORMANCE,
      0,
    );
    expect(byId(metrics, "lcp").thresholds[0]).toMatchObject({ name: "LCP", limit: 2_500, exceeded: true });
    expect(byId(metrics, "lcp").thresholds[0]!.detail).toMatch(/^LCP .* is above the .* threshold$/);
    expect(byId(metrics, "fcp").thresholds[0]).toMatchObject({ name: "FCP", exceeded: true });
    expect(byId(metrics, "ttfb").thresholds[0]).toMatchObject({ name: "TTFB", exceeded: true });
    expect(byId(metrics, "cls").thresholds[0]).toMatchObject({ name: "CLS", limit: 0.1, exceeded: true });
    const failures = webMetricFailures(metrics).join("; ");
    for (const name of ["LCP", "FCP", "TTFB", "CLS"]) expect(failures).toContain(name);
  });

  it("does not fail a metric that is inside a loosened limit", () => {
    const limits = effectivePerformance({ lcpMs: 4_000 });
    const metrics = judgeWebMetrics(inputs({ lcp: { original: five(3_000), candidate: five(3_000) } }), limits, 0);
    expect(byId(metrics, "lcp").thresholds[0]).toMatchObject({ name: "LCP", limit: 4_000, exceeded: false });
    expect(webMetricFailures(metrics)).toEqual([]);
  });

  it("applies the INP limit only when the interaction delay came from an interaction event", () => {
    const event = judgeWebMetrics(inputs({ interaction: { candidate: five(300), interactionSources: ["event", "event", "event", "event", "event"] } }), DEFAULT_WEB_PERFORMANCE, 0);
    expect(byId(event, "interaction").thresholds[0]).toMatchObject({ name: "INP", limit: 200, exceeded: true });

    const longtask = judgeWebMetrics(inputs({ interaction: { original: five(300), candidate: five(300), interactionSources: ["longtask", "longtask", "longtask", "longtask", "longtask"] } }), DEFAULT_WEB_PERFORMANCE, 0);
    expect(byId(longtask, "interaction").thresholds).toEqual([]);
    expect(byId(longtask, "interaction").judged).toBe(true);
    expect(byId(longtask, "interaction").note).toMatch(/total blocking time/);
    expect(webMetricFailures(longtask)).toEqual([]);
  });

  it("fails script bytes above the original and above the absolute limit", () => {
    const relative = judgeWebMetrics(inputs({ scriptBytes: { original: five(1_000), candidate: five(1_200) } }), DEFAULT_WEB_PERFORMANCE, 0);
    expect(byId(relative, "scriptBytes").thresholds.find((t) => t.name === "Script bytes <= original")).toMatchObject({ exceeded: true });
    expect(byId(relative, "scriptBytes").thresholds.find((t) => t.name === "Script bytes")).toMatchObject({ exceeded: false });
    expect(webMetricFailures(relative).join(" ")).toContain("Script bytes");

    const both = judgeWebMetrics(inputs({ scriptBytes: { original: five(100_000), candidate: five(200_000) } }), DEFAULT_WEB_PERFORMANCE, 0);
    expect(byId(both, "scriptBytes").thresholds.find((t) => t.name === "Script bytes")).toMatchObject({ limit: 170_000, exceeded: true });

    const loosened = judgeWebMetrics(inputs({ scriptBytes: { original: five(100_000), candidate: five(200_000) } }), effectivePerformance({ scriptBytes: 300_000 }), 0);
    expect(byId(loosened, "scriptBytes").thresholds.find((t) => t.name === "Script bytes")).toMatchObject({ exceeded: false });
    expect(byId(loosened, "scriptBytes").thresholds.find((t) => t.name === "Script bytes <= original")).toMatchObject({ exceeded: true });
  });

  it("keeps the numbers finite when one side is zero", () => {
    const metrics = judgeWebMetrics(inputs({ cls: { original: five(0), candidate: five(0.2) }, domNodes: { original: five(10), candidate: five(0) } }), DEFAULT_WEB_PERFORMANCE, 0);
    const cls = byId(metrics, "cls");
    expect(cls).toMatchObject({ port: "worse", factor: 1, said: "larger" });
    expect(Number.isFinite(cls.factor)).toBe(true);
    expect(() => JSON.stringify(metrics)).not.toThrow();
    const dom = byId(metrics, "domNodes");
    expect(dom).toMatchObject({ port: "better", factor: 1, said: "fewer" });
    expect(Number.isFinite(dom.factor)).toBe(true);
  });

  it("fails a larger count even when it is inside every absolute limit", () => {
    const metrics = judgeWebMetrics(inputs({ domNodes: { original: five(10), candidate: five(100) } }), DEFAULT_WEB_PERFORMANCE, 0);
    expect(byId(metrics, "domNodes")).toMatchObject({ port: "worse", judged: true, thresholds: [] });
    expect(webMetricFailures(metrics).join(" ")).toContain("DOM nodes");
  });
});

describe("formatting", () => {
  it("prints a median with its spread and a unit", () => {
    expect(formatWebSeries({ median: 5_700, low: 5_400, high: 6_000, runs: 5 }, "ms")).toBe("5.70 s (5.40-6.00)");
    expect(formatWebSeries({ median: 1_000, low: 1_000, high: 1_000, runs: 5 }, "bytes")).toBe("1.00 kB");
    expect(formatWebSeries({ median: 0.1, low: 0.08, high: 0.12, runs: 5 }, "cls")).toBe("0.100 (0.080-0.120)");
    expect(formatWebSeries({ median: 20, low: 18, high: 22, runs: 5 }, "count")).toBe("20 (18-22)");
  });
});
