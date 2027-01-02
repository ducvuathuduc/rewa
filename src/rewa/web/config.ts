// `rewa.web/1` and `rewa.web-flows/1`: the configuration of a web record /
// check run and the declarative flows it drives in a browser.
//
// A file, not flags, for the same reason as `rewa.app/1`: Windows PowerShell
// 5.1 drops embedded double quotes from native arguments. Every path is
// relative to the folder of the configuration file and must stay inside it.
// Flows are data (no code), so they are safe to accept from an agent and can
// be bound by digest.

import { lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { insideRel } from "../app/config.js";
import { findWebPair } from "./pairs.js";

export const WEB_SCHEMA = "rewa.web/1";
export const FLOWS_SCHEMA = "rewa.web-flows/1";
export const EXAMPLE_FLOWS = `{"schema":"${FLOWS_SCHEMA}","flows":[{"name":"login","steps":[{"goto":"/"},{"click":{"role":"button","name":"Sign in"}},{"snapshot":"signed-in"}]}]}`;
export const EXAMPLE_WEB_CONFIG = `{"schema":"${WEB_SCHEMA}","source":{"serve":{"name":"original","run":["npm","start"],"ready":"http://localhost:3000/"}},"candidate":{"serve":{"name":"port","run":["npm","start","--prefix","port"],"ready":"http://localhost:3001/"}},"flows":"flows.json"}, with the steps in flows.json: ${EXAMPLE_FLOWS}`;
/** The app normalizers that apply to page text; `crlf` has no meaning in a page. */
export const WEB_NORMALIZERS = ["timestamps", "uuids"] as const;
export type WebNormalizer = (typeof WEB_NORMALIZERS)[number];

/** A usage error in the configuration or its flows: exit 2. */
export class WebUsageError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = "WebUsageError";
  }
}

export const DEFAULT_WEB_LIMITS = {
  readyTimeoutMs: 30_000,
  stepTimeoutMs: 10_000,
  settleMs: 300,
  flowTimeoutMs: 120_000,
  domBytes: 2_097_152,
  exchanges: 500,
  bodyBytes: 1_048_576,
} as const;
export type WebLimits = { -readonly [K in keyof typeof DEFAULT_WEB_LIMITS]: number };

export const DEFAULT_BROWSER = {
  viewport: { width: 1280, height: 720 },
  locale: "en-US",
  timezone: "UTC",
  clock: "2026-01-15T12:00:00.000Z",
  seed: 20261225,
} as const;

/** Hard limits of `rewa web measure`. A value set in the configuration only loosens a limit when it is larger. */
export const DEFAULT_WEB_PERFORMANCE = {
  lcpMs: 2_500,
  inpMs: 200,
  cls: 0.1,
  ttfbMs: 800,
  fcpMs: 1_800,
  scriptBytes: 170_000,
} as const;
export type WebPerformanceLimits = { -readonly [K in keyof typeof DEFAULT_WEB_PERFORMANCE]: number };

/** The limits in force: the defaults, loosened by any larger value in the configuration. */
export function effectivePerformance(given?: Partial<WebPerformanceLimits>): WebPerformanceLimits {
  const out: WebPerformanceLimits = { ...DEFAULT_WEB_PERFORMANCE };
  if (given !== undefined) {
    for (const key of Object.keys(DEFAULT_WEB_PERFORMANCE) as (keyof WebPerformanceLimits)[]) {
      const v = given[key];
      if (v !== undefined && v > out[key]) out[key] = v;
    }
  }
  return out;
}

const FLOWS_FILE_MAX = 1_048_576;
const CASE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CASE_NAME_RULE = "letters, digits, '.', '_' or '-', at most 64, starting with a letter or digit";
const SERVER_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const READY_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const argv = z.array(z.string().min(1)).min(1).max(64);
const env = z
  .record(z.string().regex(ENV_NAME, "upper-case letters, digits and '_'"), z.string().max(4096))
  .refine((e) => Object.keys(e).length <= 32, "at most 32 variables");
const folders = z.array(z.string().min(1)).max(32);

const commandShape = z.object({ run: argv, cwd: z.string().min(1).optional(), env: env.optional() }).strict();
const serverShape = z
  .object({
    name: z.string().regex(SERVER_NAME, "lower-case letters, digits and '-', at most 32, starting with a letter"),
    run: argv,
    env: env.optional(),
    ready: z.string().min(1),
    fresh: folders.optional(),
    bind: folders.optional(),
  })
  .strict();
const sideShape = z.object({ serve: serverShape, build: commandShape.optional() }).strict();
const names = z.array(z.string().min(1).max(128)).max(64);

const configShape = z
  .object({
    $schema: z.string().optional(),
    schema: z.literal(WEB_SCHEMA),
    pair: z.string().min(1).optional(),
    source: sideShape,
    candidate: sideShape,
    services: z.array(serverShape).max(8).optional(),
    flows: z.string().min(1),
    browser: z
      .object({
        viewport: z.object({ width: z.number().int().min(100).max(7680), height: z.number().int().min(100).max(4320) }).strict().optional(),
        locale: z.string().min(1).max(35).optional(),
        timezone: z.string().min(1).max(64).optional(),
        clock: z.string().refine((s) => !Number.isNaN(Date.parse(s)), "an ISO date-time").nullable().optional(),
        seed: z.number().int().min(0).max(4_294_967_295).optional(),
      })
      .strict()
      .optional(),
    capture: z
      .object({
        aria: z.boolean().optional(),
        title: z.boolean().optional(),
        dom: z.union([z.literal(false), z.object({ ignoreAttributes: names.optional(), dropElementsWithAttribute: names.optional() }).strict()]).optional(),
        network: z
          .union([
            z.literal(false),
            z.object({ include: z.record(z.string().regex(SERVER_NAME, "lower-case letters, digits and '-'"), z.string().url()).refine((r) => Object.keys(r).length >= 1 && Object.keys(r).length <= 16, "1 to 16 prefixes") }).strict(),
          ])
          .optional(),
      })
      .strict()
      .optional(),
    normalize: z.array(z.enum(WEB_NORMALIZERS)).max(WEB_NORMALIZERS.length).optional(),
    limits: z
      .object({
        readyTimeoutMs: z.number().int().min(100).max(600_000).optional(),
        stepTimeoutMs: z.number().int().min(100).max(600_000).optional(),
        settleMs: z.number().int().min(0).max(10_000).optional(),
        flowTimeoutMs: z.number().int().min(1000).max(3_600_000).optional(),
        domBytes: z.number().int().min(1).max(64 * 1_048_576).optional(),
        exchanges: z.number().int().min(1).max(100_000).optional(),
        bodyBytes: z.number().int().min(1).max(64 * 1_048_576).optional(),
      })
      .strict()
      .optional(),
    performance: z
      .object({
        lcpMs: z.number().min(0).max(600_000).optional(),
        inpMs: z.number().min(0).max(600_000).optional(),
        cls: z.number().min(0).max(100).optional(),
        ttfbMs: z.number().min(0).max(600_000).optional(),
        fcpMs: z.number().min(0).max(600_000).optional(),
        scriptBytes: z.number().int().min(0).max(64 * 1_048_576).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** How a step finds its element: one Playwright `getBy…` query, optionally inside another and picking the nth match. */
export type Locator = (
  | { role: string; name?: string; exact?: boolean }
  | { label: string; exact?: boolean }
  | { text: string; exact?: boolean }
  | { placeholder: string }
  | { testId: string }
) & { within?: Locator; nth?: number };

const text = z.string().min(1).max(1000);
const locatorShape: z.ZodType<Locator> = z.lazy(() => {
  const extra = { within: locatorShape.optional(), nth: z.number().int().min(0).max(10_000).optional() };
  return z.union([
    z.object({ role: z.string().min(1).max(64), name: text.optional(), exact: z.boolean().optional(), ...extra }).strict(),
    z.object({ label: text, exact: z.boolean().optional(), ...extra }).strict(),
    z.object({ text, exact: z.boolean().optional(), ...extra }).strict(),
    z.object({ placeholder: text, ...extra }).strict(),
    z.object({ testId: text, ...extra }).strict(),
  ]);
});

const path = z.string().regex(/^\//, "a path starting with /").max(2048);
const stepShape = z.union([
  z.object({ goto: path }).strict(),
  z.object({ click: locatorShape }).strict(),
  z.object({ fill: locatorShape, value: z.string().max(10_000) }).strict(),
  z.object({ press: locatorShape.optional(), key: z.string().min(1).max(64) }).strict(),
  z.object({ check: locatorShape }).strict(),
  z.object({ uncheck: locatorShape }).strict(),
  z.object({ select: locatorShape, value: z.string().max(1000) }).strict(),
  z.object({ waitForURL: path }).strict(),
  z.object({ expectVisible: locatorShape }).strict(),
  z.object({ expectHidden: locatorShape }).strict(),
  z.object({ snapshot: z.string().regex(CASE_NAME, CASE_NAME_RULE) }).strict(),
]);
export type Step = z.infer<typeof stepShape>;

const flowShape = z.object({ name: z.string().regex(CASE_NAME, CASE_NAME_RULE), steps: z.array(stepShape).min(1).max(200) }).strict();
const flowsShape = z.object({ $schema: z.string().optional(), schema: z.literal(FLOWS_SCHEMA), flows: z.array(flowShape).min(1).max(100) }).strict();

export interface Flow {
  name: string;
  steps: Step[];
}

export interface WebCommand {
  run: string[];
  /** Working folder relative to the configuration folder, posix; "" is the folder itself. */
  cwd: string;
  env: Record<string, string>;
}

export interface WebServer {
  name: string;
  run: string[];
  env: Record<string, string>;
  ready: string;
  /** Folders copied into the server's sandbox, posix, relative. */
  fresh: string[];
  /** Folders or files whose digests bind the record and the receipt, posix, relative. */
  bind: string[];
}

export interface WebSide {
  serve: WebServer;
  build?: WebCommand;
}

export interface WebCapture {
  aria: boolean;
  title: boolean;
  dom: false | { ignoreAttributes: string[]; dropElementsWithAttribute: string[] };
  network: false | { include: Record<string, string> };
}

export interface WebBrowser {
  viewport: { width: number; height: number };
  locale: string;
  timezone: string;
  clock: string | null;
  seed: number;
}

export interface WebConfig {
  /** Absolute path of the configuration file. */
  file: string;
  /** Folder of the configuration file; every relative path resolves here. */
  dir: string;
  /** The configuration file's bytes, for digests. */
  bytes: Buffer;
  pair: string | null;
  source: WebSide;
  candidate: WebSide;
  services: WebServer[];
  /** Flows file, absolute. */
  flowsFile: string;
  browser: WebBrowser;
  capture: WebCapture;
  normalize: WebNormalizer[];
  limits: WebLimits;
  performance: WebPerformanceLimits;
}

function insidePath(dir: string, given: string, field: string): string {
  if (isAbsolute(given)) throw new WebUsageError(`${field}: use a path relative to the configuration folder, not ${given}`);
  const rel = insideRel(dir, given);
  if (rel === undefined) throw new WebUsageError(`${field}: ${given} is outside the configuration folder`);
  return rel;
}

/** Throws unless every part of `rel` below `dir` is a real folder (no link on the way). */
function realFolders(dir: string, rel: string, field: string): void {
  let at = dir;
  for (const part of rel.split("/").filter((p) => p !== "")) {
    at = resolve(at, part);
    let st;
    try {
      st = lstatSync(at);
    } catch {
      throw new WebUsageError(`${field}: ${rel} does not exist`);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new WebUsageError(`${field}: ${rel} must be a real folder, not a link or a file`);
  }
}

function server(dir: string, s: z.infer<typeof serverShape>, field: string): WebServer {
  let url: URL;
  try {
    url = new URL(s.ready);
  } catch {
    throw new WebUsageError(`${field}.ready: ${s.ready} is not a URL`);
  }
  if (url.protocol !== "http:" || !READY_HOSTS.has(url.hostname))
    throw new WebUsageError(`${field}.ready: ${s.ready} must be an http: URL on localhost, 127.0.0.1 or [::1]`);
  const fresh: string[] = [];
  for (const [i, f] of (s.fresh ?? []).entries()) {
    const rel = insidePath(dir, f, `${field}.fresh[${i}]`);
    if (rel === "") throw new WebUsageError(`${field}.fresh[${i}]: name a folder below the configuration folder, not the folder itself`);
    realFolders(dir, rel, `${field}.fresh[${i}]`);
    if (fresh.some((x) => x === rel || x.startsWith(rel + "/") || rel.startsWith(x + "/")))
      throw new WebUsageError(`${field}.fresh[${i}]: ${rel} overlaps another fresh folder`);
    fresh.push(rel);
  }
  const bind: string[] = [];
  for (const [i, b] of (s.bind ?? []).entries()) {
    const rel = insidePath(dir, b, `${field}.bind[${i}]`);
    if (rel === "") throw new WebUsageError(`${field}.bind[${i}]: name a folder or file below the configuration folder, not the folder itself`);
    if (!bind.includes(rel)) bind.push(rel);
  }
  return { name: s.name, run: s.run, env: s.env ?? {}, ready: s.ready, fresh, bind };
}

function command(dir: string, c: z.infer<typeof commandShape>, field: string): WebCommand {
  const cwd = c.cwd === undefined ? "" : insidePath(dir, c.cwd, `${field}.cwd`);
  if (cwd !== "") realFolders(dir, cwd, `${field}.cwd`);
  return { run: c.run, cwd, env: c.env ?? {} };
}

function side(dir: string, s: z.infer<typeof sideShape>, field: string): WebSide {
  return { serve: server(dir, s.serve, `${field}.serve`), ...(s.build ? { build: command(dir, s.build, `${field}.build`) } : {}) };
}

/** Reads and checks a `rewa.web/1` file. Throws WebUsageError (exit 2). */
export function loadWebConfig(path: string): WebConfig {
  const file = resolve(path);
  const dir = dirname(file);
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    throw new WebUsageError(`cannot read the configuration ${file}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new WebUsageError(`${file} is not JSON`);
  }
  const parsed = configShape.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `/${i.path.join("/")}: ${i.message}`).join("; ");
    throw new WebUsageError(`${file} is not a ${WEB_SCHEMA} configuration: ${issues}. A complete one: ${EXAMPLE_WEB_CONFIG}`);
  }
  const c = parsed.data;
  if (c.pair !== undefined) findWebPair(c.pair);
  const services = (c.services ?? []).map((s, i) => server(dir, s, `services[${i}]`));
  const seen = new Set<string>();
  for (const s of services) {
    if (seen.has(s.name)) throw new WebUsageError(`services: the name ${s.name} is used twice`);
    seen.add(s.name);
  }
  const source = side(dir, c.source, "source");
  const candidate = side(dir, c.candidate, "candidate");
  for (const s of [source.serve, candidate.serve])
    if (seen.has(s.name)) throw new WebUsageError(`${s === source.serve ? "source" : "candidate"}.serve.name: ${s.name} is also the name of a service`);
  const flowsRel = insidePath(dir, c.flows, "flows");
  const flowsFile = resolve(dir, flowsRel);
  let st;
  try {
    st = lstatSync(flowsFile);
  } catch {
    throw new WebUsageError(`flows: ${c.flows} does not exist`);
  }
  if (!st.isFile() || st.nlink !== 1) throw new WebUsageError(`flows: ${c.flows} must be a regular, unlinked file`);
  if (st.size > FLOWS_FILE_MAX) throw new WebUsageError(`flows: ${c.flows} is larger than 1 MiB`);
  const cap = c.capture ?? {};
  const dom = cap.dom === false ? false : { ignoreAttributes: [...(cap.dom?.ignoreAttributes ?? [])], dropElementsWithAttribute: [...(cap.dom?.dropElementsWithAttribute ?? [])] };
  const aria = cap.aria ?? true;
  if (!aria && dom === false) throw new WebUsageError("capture: aria and dom cannot both be off; nothing of the page would be compared");
  const b = c.browser ?? {};
  return {
    file,
    dir,
    bytes,
    pair: c.pair ?? null,
    source,
    candidate,
    services,
    flowsFile,
    browser: {
      viewport: b.viewport ?? { ...DEFAULT_BROWSER.viewport },
      locale: b.locale ?? DEFAULT_BROWSER.locale,
      timezone: b.timezone ?? DEFAULT_BROWSER.timezone,
      clock: b.clock === undefined ? DEFAULT_BROWSER.clock : b.clock,
      seed: b.seed ?? DEFAULT_BROWSER.seed,
    },
    capture: { aria, title: cap.title ?? true, dom, network: cap.network === undefined || cap.network === false ? false : { include: { ...cap.network.include } } },
    normalize: [...new Set(c.normalize ?? [])].sort(),
    limits: { ...DEFAULT_WEB_LIMITS, ...(c.limits ?? {}) },
    performance: effectivePerformance(c.performance),
  };
}

/** Reads the flows file. Appends a final `{snapshot: "end"}` to a flow whose last step is not a snapshot. */
export function loadFlows(config: Pick<WebConfig, "flowsFile">): Flow[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(config.flowsFile, "utf8"));
  } catch {
    throw new WebUsageError(`flows: ${config.flowsFile} is not JSON`);
  }
  const parsed = flowsShape.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 5).map((i) => `/${i.path.join("/")}: ${i.message}`).join("; ");
    throw new WebUsageError(`flows: ${config.flowsFile} is not a ${FLOWS_SCHEMA} file: ${issues}`);
  }
  const out: Flow[] = [];
  const flowNames = new Set<string>();
  for (const f of parsed.data.flows) {
    const key = f.name.toLowerCase();
    if (flowNames.has(key)) throw new WebUsageError(`flows: flow name ${f.name} is used twice (names are compared without case)`);
    flowNames.add(key);
    const steps: Step[] = [...f.steps];
    if (!("snapshot" in steps[steps.length - 1])) steps.push({ snapshot: "end" });
    const points = new Set<string>();
    for (const s of steps) {
      if (!("snapshot" in s)) continue;
      if (points.has(s.snapshot)) throw new WebUsageError(`flows: flow ${f.name} has two checkpoints named ${s.snapshot}`);
      points.add(s.snapshot);
    }
    out.push({ name: f.name, steps });
  }
  return out;
}
