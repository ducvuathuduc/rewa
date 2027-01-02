// Timing and size of a page at a checkpoint, for a later speed comparison.
//
// The numbers are raw lab values of one run. A metric the browser does not
// offer or has no entry for is null and named in `notMeasured`; REWA never
// stores 0 for something it did not measure. Nothing here judges a page.

import type { Page } from "playwright-core";

/** Version of the capture method, part of the web inputs digest. */
export const PERF_VERSION = 1;

export interface PerfRequestStats {
  requests: number;
  transferredBytes: number;
  scriptBytes: number;
}

/** The performance numbers of one checkpoint. */
export interface PerfMetrics {
  ttfbMs: number | null;
  fcpMs: number | null;
  lcpMs: number | null;
  cls: number | null;
  /** Worst interaction delay, or total blocking time when no interaction was timed. */
  interactionMs: number | null;
  interactionSource: "event" | "longtask" | null;
  domNodes: number | null;
  requests: number | null;
  transferredBytes: number | null;
  scriptBytes: number | null;
  /** Names of the metrics that could not be read. */
  notMeasured: string[];
}

/** What `capturePerformance` needs from the collector. */
export interface PerfCollector {
  requestStats(): PerfRequestStats;
}

/**
 * Page-side observer state, installed before any page script runs. It keeps
 * the last paint, LCP and layout-shift entries, event delays with an
 * interaction id, long tasks, and reads the navigation timing on demand.
 */
const PERF_INIT = `(() => {
  if (window.__rewaPerf) return;
  const state = {
    supported: { paint: false, lcp: false, layoutShift: false, event: false, longtask: false },
    fcp: null,
    lcp: null,
    cls: 0,
    ttfb: null,
    interaction: null,
    tbt: 0,
    observers: [],
  };
  const add = (type, key, handle) => {
    if (typeof PerformanceObserver === "undefined") return;
    const types = PerformanceObserver.supportedEntryTypes;
    if (Array.isArray(types) && types.indexOf(type) === -1) return;
    try {
      const observer = new PerformanceObserver((list) => handle(list.getEntries()));
      try {
        observer.observe({ type, buffered: true });
      } catch {
        observer.observe({ type });
      }
      state.observers.push({ observer, handle });
      state.supported[key] = true;
    } catch {
      state.supported[key] = false;
    }
  };
  add("navigation", "navigation", (entries) => {
    for (const e of entries) if (typeof e.responseStart === "number" && e.responseStart > 0) state.ttfb = e.responseStart;
  });
  add("paint", "paint", (entries) => {
    for (const e of entries) if (e.name === "first-contentful-paint") state.fcp = e.startTime;
  });
  add("largest-contentful-paint", "lcp", (entries) => {
    for (const e of entries) state.lcp = e.startTime;
  });
  add("layout-shift", "layoutShift", (entries) => {
    for (const e of entries) if (!e.hadRecentInput) state.cls += e.value;
  });
  add("event", "event", (entries) => {
    for (const e of entries) {
      if (e.interactionId && typeof e.duration === "number") {
        if (state.interaction === null || e.duration > state.interaction) state.interaction = e.duration;
      }
    }
  });
  add("longtask", "longtask", (entries) => {
    for (const e of entries) state.tbt += Math.max(0, e.duration - 50);
  });
  const flush = () => {
    for (const o of state.observers) {
      try {
        o.handle(o.observer.takeRecords());
      } catch {
        // observer closed
      }
    }
  };
  window.__rewaPerf = {
    read: async () => {
      flush();
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (!done) {
            done = true;
            resolve();
          }
        };
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(finish);
        setTimeout(finish, 50);
      });
      flush();
      // The observer sees the navigation entry even when a fixed clock hides it from getEntriesByType.
      let ttfb = state.ttfb;
      if (ttfb === null) {
        try {
          const nav = performance.getEntriesByType("navigation")[0];
          if (nav && typeof nav.responseStart === "number" && nav.responseStart > 0) ttfb = nav.responseStart;
        } catch {
          // navigation timing unavailable
        }
      }
      const s = state.supported;
      let interactionMs = null;
      let interactionSource = null;
      if (state.interaction !== null) {
        interactionMs = state.interaction;
        interactionSource = "event";
      } else if (s.longtask) {
        interactionMs = state.tbt;
        interactionSource = "longtask";
      }
      let domNodes = null;
      try {
        domNodes = document.getElementsByTagName("*").length;
      } catch {
        // document unavailable
      }
      return {
        ttfbMs: ttfb,
        fcpMs: s.paint && state.fcp !== null ? state.fcp : null,
        lcpMs: s.lcp && state.lcp !== null ? state.lcp : null,
        cls: s.layoutShift ? state.cls : null,
        interactionMs,
        interactionSource,
        domNodes,
      };
    },
  };
})();`;

/** Adds the performance observers to every document the page loads. */
export function installPerfObservers(page: Page): Promise<void> {
  return page
    .addInitScript({ content: PERF_INIT })
    .then(() => undefined)
    .catch(() => undefined);
}

/** Installs the observers now if they are missing, then reads the page's numbers. */
const READ_PERF = `(async () => {
  ${PERF_INIT}
  if (!window.__rewaPerf) return null;
  return await window.__rewaPerf.read();
})()`;

type RawPerf = Pick<PerfMetrics, "ttfbMs" | "fcpMs" | "lcpMs" | "cls" | "interactionMs" | "interactionSource" | "domNodes">;

/** Reads the current page's timing and size numbers. A value that cannot be read is null. */
export async function capturePerformance(page: Page, collector: PerfCollector): Promise<PerfMetrics> {
  let raw: RawPerf | null = null;
  try {
    raw = await page.evaluate<RawPerf | null>(READ_PERF);
  } catch {
    raw = null;
  }
  const stats = collector.requestStats();
  const perf: PerfMetrics = {
    ttfbMs: raw?.ttfbMs ?? null,
    fcpMs: raw?.fcpMs ?? null,
    lcpMs: raw?.lcpMs ?? null,
    cls: raw?.cls ?? null,
    interactionMs: raw?.interactionMs ?? null,
    interactionSource: raw?.interactionSource ?? null,
    domNodes: raw?.domNodes ?? null,
    requests: stats.requests,
    transferredBytes: stats.transferredBytes,
    scriptBytes: stats.scriptBytes,
    notMeasured: [],
  };
  const names: [string, number | null][] = [
    ["ttfb", perf.ttfbMs],
    ["fcp", perf.fcpMs],
    ["lcp", perf.lcpMs],
    ["cls", perf.cls],
    ["interaction", perf.interactionMs],
    ["domNodes", perf.domNodes],
    ["requests", perf.requests],
    ["transferredBytes", perf.transferredBytes],
    ["scriptBytes", perf.scriptBytes],
  ];
  perf.notMeasured = names.filter(([, value]) => value === null).map(([name]) => name);
  return perf;
}
