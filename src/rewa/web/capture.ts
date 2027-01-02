// What one checkpoint of a page holds, and how REWA waits for the page to
// settle before taking it.
//
// A checkpoint is the URL (path and sorted query), the title, the
// accessibility tree as Playwright's aria snapshot YAML, the canonical DOM,
// the API exchanges finished since the previous checkpoint and the count of
// uncaught page errors. Anything REWA cannot compare from that (a canvas, a
// video, an iframe, a shadow root, a WebSocket, an unreadable body, sizes over
// the limits) is listed as uncomparable, which makes the flow incomplete
// rather than passed.

import { isUtf8 } from "node:buffer";
import type { BrowserContext, Page, Request } from "playwright-core";
import { canonicalJson, sha256Hex } from "../canonical.js";
import { normalizeBytes } from "../app/normalize.js";
import type { WebConfig, WebLimits, WebNormalizer } from "./config.js";
import { canonicalDom } from "./dom.js";
import { type PerfMetrics, type PerfRequestStats, capturePerformance, installPerfObservers } from "./perf.js";

export type Body = { type: "json"; value: string } | { type: "text"; value: string } | { type: "bytes"; sha256: string; size: number };

export interface Exchange {
  method: string;
  /** `<prefix name>:<path after the prefix>` with sorted query, for example `api:/items?a=1&b=2`. */
  url: string;
  request: Body | null;
  /** HTTP status, or `failed: <error text>`. */
  status: number | string;
  response: Body | null;
}

export interface Checkpoint {
  name: string;
  /** Path and sorted query. */
  url: string;
  title: string;
  aria: string;
  dom?: string;
  network?: Exchange[];
  /** Timing and size of the page; absent in records made before it was captured. */
  perf?: PerfMetrics;
  pageErrors: number;
  uncomparable: string[];
}

export interface FlowRun {
  flow: string;
  checkpoints: Checkpoint[];
  /** The step that failed; index -1 is the app server of the side. */
  stepFailure?: { index: number; step: string; message: string };
  uncomparable: string[];
  ms: number;
}

/** Path plus the query with its keys sorted. */
export function pathAndQuery(u: URL): string {
  const q = new URLSearchParams(u.search);
  q.sort();
  const s = q.toString();
  return u.pathname + (s === "" ? "" : "?" + s);
}

function exchangeUrl(name: string, rest: string): string {
  const at = rest.indexOf("?");
  const path = at === -1 ? rest : rest.slice(0, at);
  const q = new URLSearchParams(at === -1 ? "" : rest.slice(at + 1));
  q.sort();
  const s = q.toString();
  return `${name}:${path.startsWith("/") ? "" : "/"}${path}${s === "" ? "" : "?" + s}`;
}

function typedBody(buf: Buffer | null, contentType: string | undefined): Body | null {
  if (buf === null || buf.length === 0) return null;
  if (isUtf8(buf)) {
    const text = buf.toString("utf8");
    if (contentType !== undefined && contentType.toLowerCase().includes("json")) {
      try {
        return { type: "json", value: canonicalJson(JSON.parse(text)) };
      } catch {
        // not JSON after all: compared as text
      }
    }
    return { type: "text", value: text };
  }
  return { type: "bytes", sha256: sha256Hex(buf), size: buf.length };
}

/** Collects in-flight requests, API exchanges, page errors and uncomparable events of one flow run. */
export interface Collector {
  inflight(): number;
  /** Exchanges finished since the previous call. */
  takeExchanges(): Exchange[];
  takePageErrors(): number;
  takeUncomparable(): string[];
  /** Requests seen so far in this run and the bytes of the finished ones. */
  requestStats(): PerfRequestStats;
  close(): void;
}

export function attachCollector(context: BrowserContext, page: Page, config: Pick<WebConfig, "capture" | "limits">): Collector {
  const include = config.capture.network === false ? [] : Object.entries(config.capture.network.include).sort((a, b) => b[1].length - a[1].length);
  const inflight = new Set<Request>();
  let exchanges: Exchange[] = [];
  let errors = 0;
  let uncomparable: string[] = [];
  let requests = 0;
  let transferredBytes = 0;
  let scriptBytes = 0;
  let closed = false;
  const flag = (why: string) => {
    if (!closed && !uncomparable.includes(why)) uncomparable.push(why);
  };
  const api = (req: Request): { name: string; rest: string } | undefined => {
    const url = req.url();
    const hit = include.find(([, prefix]) => url.startsWith(prefix));
    return hit === undefined ? undefined : { name: hit[0], rest: url.slice(hit[1].length) };
  };
  const sized = (b: Body | null, what: string): Body | null => {
    if (b === null) return null;
    const size = b.type === "bytes" ? b.size : Buffer.byteLength(b.value);
    if (size > config.limits.bodyBytes) flag(`${what} is larger than ${config.limits.bodyBytes} bytes`);
    return b;
  };
  const record = async (req: Request, failure: string | undefined): Promise<void> => {
    const target = api(req);
    if (target === undefined) return;
    const method = req.method();
    const url = exchangeUrl(target.name, target.rest);
    const request = sized(typedBody(req.postDataBuffer(), req.headers()["content-type"]), `request body of ${method} ${url}`);
    if (failure !== undefined) {
      exchanges.push({ method, url, request, status: `failed: ${failure}`, response: null });
      return;
    }
    const res = await req.response();
    if (res === null) {
      exchanges.push({ method, url, request, status: "failed: no response", response: null });
      return;
    }
    const status = res.status();
    let response: Body | null = null;
    if (status < 300 || status >= 400) {
      try {
        response = sized(typedBody(await res.body(), res.headers()["content-type"]), `response body of ${method} ${url}`);
      } catch {
        flag(`response body of ${method} ${url} unavailable`);
      }
    }
    exchanges.push({ method, url, request, status, response });
  };
  const addSizes = (req: Request): Promise<void> =>
    req
      .sizes()
      .then((s) => {
        const bytes = s.responseHeadersSize + s.responseBodySize;
        transferredBytes += bytes;
        if (req.resourceType() === "script") scriptBytes += bytes;
      })
      .catch(() => undefined);
  const done = (req: Request, failure: string | undefined) => {
    if (!inflight.has(req)) return;
    const recordExchange = record(req, failure).catch((e: unknown) =>
      flag(`exchange ${req.method()} ${req.url()} could not be read: ${(e instanceof Error ? e.message : String(e)).split("\n")[0]}`),
    );
    const sizes = failure === undefined ? addSizes(req) : Promise.resolve();
    Promise.all([recordExchange, sizes]).finally(() => inflight.delete(req));
  };
  const onRequest = (req: Request) => {
    requests++;
    if (req.resourceType() === "eventsource") {
      flag(`an EventSource to ${req.url()} was opened`);
      return;
    }
    inflight.add(req);
  };
  const onFinished = (req: Request) => done(req, undefined);
  const onFailed = (req: Request) => done(req, req.failure()?.errorText ?? "unknown error");
  const onSocket = (ws: { url(): string }) => flag(`a WebSocket to ${ws.url()} was opened`);
  const onError = () => {
    errors++;
  };
  context.on("request", onRequest);
  context.on("requestfinished", onFinished);
  context.on("requestfailed", onFailed);
  page.on("websocket", onSocket);
  page.on("pageerror", onError);
  void installPerfObservers(page);
  return {
    inflight: () => inflight.size,
    takeExchanges: () => {
      const out = exchanges;
      exchanges = [];
      return out;
    },
    takePageErrors: () => {
      const n = errors;
      errors = 0;
      return n;
    },
    takeUncomparable: () => {
      const out = uncomparable;
      uncomparable = [];
      return out;
    },
    requestStats: () => ({ requests, transferredBytes, scriptBytes }),
    close: () => {
      closed = true;
      context.off("request", onRequest);
      context.off("requestfinished", onFinished);
      context.off("requestfailed", onFailed);
      page.off("websocket", onSocket);
      page.off("pageerror", onError);
    },
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Waits until no request is in flight and the page's mutation counter stays
 * the same for `settleMs`. False after `stepTimeoutMs`.
 */
export async function settle(page: Page, collector: Collector, limits: Pick<WebLimits, "settleMs" | "stepTimeoutMs">): Promise<boolean> {
  const deadline = Date.now() + limits.stepTimeoutMs;
  let last = -2;
  let since = Date.now();
  for (;;) {
    let mutations: number;
    try {
      mutations = await page.evaluate<number>("typeof window.__rewaMutations === 'number' ? window.__rewaMutations : -1");
    } catch {
      mutations = -3; // navigation in progress
    }
    const now = Date.now();
    if (collector.inflight() > 0 || mutations !== last || mutations === -3) {
      last = mutations;
      since = now;
    } else if (now - since >= limits.settleMs) return true;
    if (now >= deadline) return false;
    await sleep(50);
  }
}

const SCAN = `(() => {
  const out = [];
  for (const el of document.querySelectorAll("canvas, video, audio, iframe, object, embed")) out.push(el.localName);
  for (const el of document.querySelectorAll("*")) if (el.shadowRoot) out.push(el.localName + " with an open shadow root");
  return [...new Set(out)];
})()`;

/** Takes checkpoint `name` as the page shows it now. Values are raw; `normalizeCheckpoint` applies the normalizers. */
export async function captureCheckpoint(page: Page, name: string, collector: Collector, config: Pick<WebConfig, "capture" | "limits">): Promise<Checkpoint> {
  const uncomparable: string[] = [];
  const url = pathAndQuery(new URL(page.url()));
  const title = config.capture.title ? await page.title() : "";
  const aria = config.capture.aria ? await page.locator("body").ariaSnapshot() : "";
  let dom: string | undefined;
  if (config.capture.dom !== false) {
    const html = await page.evaluate<string>("document.body ? document.body.outerHTML : ''");
    if (Buffer.byteLength(html) > config.limits.domBytes) uncomparable.push(`the DOM at checkpoint ${name} is larger than ${config.limits.domBytes} bytes`);
    else dom = canonicalDom(html, config.capture.dom);
  }
  for (const tag of await page.evaluate<string[]>(SCAN)) uncomparable.push(`${tag} at checkpoint ${name} cannot be compared`);
  let network: Exchange[] | undefined;
  const taken = collector.takeExchanges();
  if (config.capture.network !== false) {
    network = taken;
    if (network.length > config.limits.exchanges) uncomparable.push(`checkpoint ${name} has ${network.length} exchanges, more than the limit ${config.limits.exchanges}`);
  }
  uncomparable.push(...collector.takeUncomparable());
  const perf = await capturePerformance(page, collector);
  return { name, url, title, aria, ...(dom === undefined ? {} : { dom }), ...(network === undefined ? {} : { network }), perf, pageErrors: collector.takePageErrors(), uncomparable };
}

const NO_REDACTION = { cwd: [], root: [] };
const norm = (s: string, n: readonly WebNormalizer[]): string => (n.length === 0 || s === "" ? s : normalizeBytes(Buffer.from(s, "utf8"), NO_REDACTION, n).toString("utf8"));
const normBody = (b: Body | null, n: readonly WebNormalizer[]): Body | null => (b === null || b.type === "bytes" ? b : { type: b.type, value: norm(b.value, n) });

/** The checkpoint as the comparison sees it: normalizers applied to every text, exchanges sorted. */
export function normalizeCheckpoint(c: Checkpoint, n: readonly WebNormalizer[]): Checkpoint {
  const network = c.network?.map((e) => ({ method: e.method, url: norm(e.url, n), request: normBody(e.request, n), status: e.status, response: normBody(e.response, n) }));
  network?.sort((a, b) => {
    const x = canonicalJson(a);
    const y = canonicalJson(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  return {
    name: c.name,
    url: norm(c.url, n),
    title: norm(c.title, n),
    aria: norm(c.aria, n),
    ...(c.dom === undefined ? {} : { dom: norm(c.dom, n) }),
    ...(network === undefined ? {} : { network }),
    ...(c.perf === undefined ? {} : { perf: { ...c.perf, notMeasured: [...c.perf.notMeasured] } }),
    pageErrors: c.pageErrors,
    uncomparable: c.uncomparable,
  };
}

export function normalizeRun(r: FlowRun, n: readonly WebNormalizer[]): FlowRun {
  return { ...r, checkpoints: r.checkpoints.map((c) => normalizeCheckpoint(c, n)) };
}
