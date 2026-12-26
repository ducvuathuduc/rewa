// The browser for `rewa web`: Chromium driven by playwright-core, an optional
// dependency loaded on demand, or the Chrome or Edge of the computer when that
// Chromium was never downloaded. When there is no browser at all the run is
// incomplete (exit 3), never passed.
//
// Each flow run gets a new browser context with a pinned viewport, locale,
// time zone and clock, a seeded Math.random and an in-page mutation counter
// that the settle check reads.

import { createRequire } from "node:module";
import type { Browser, BrowserContext } from "playwright-core";
import type { WebBrowser } from "./config.js";

/** A run REWA cannot observe (no browser, a busy port, a page it cannot compare). The result is incomplete: exit 3. */
export class WebRefusal extends Error {
  readonly exitCode = 3;
  constructor(message: string) {
    super(message);
    this.name = "WebRefusal";
  }
}

/** The version in package.json, for the line that says how to install it. */
export const PLAYWRIGHT_VERSION = "1.66.1";

export type Playwright = typeof import("playwright-core");
export type PlaywrightLoader = () => Promise<Playwright>;
export const defaultLoader: PlaywrightLoader = () => import("playwright-core");

export interface OpenedBrowser {
  browser: Browser;
  /** Chromium version, for example 147.0.7727.15. */
  version: string;
  /** playwright-core version. */
  playwright: string;
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0].trim();

function playwrightVersion(): string {
  try {
    return (createRequire(import.meta.url)("playwright-core/package.json") as { version: string }).version;
  } catch {
    return "unknown";
  }
}

/** Launches headless Chromium. Throws WebRefusal when playwright-core or the browser is missing. */
export async function openBrowser(loader: PlaywrightLoader = defaultLoader): Promise<OpenedBrowser> {
  let pw: Playwright;
  try {
    pw = await loader();
  } catch (e) {
    throw new WebRefusal(`cannot load playwright-core: ${firstLine(e)}. Install it with npm i playwright-core@${PLAYWRIGHT_VERSION} and run npx playwright-core install chromium-headless-shell`);
  }
  let missing: unknown;
  for (const channel of [undefined, "chrome", "msedge"]) {
    try {
      const browser = await pw.chromium.launch({ headless: true, ...(channel === undefined ? {} : { channel }) });
      return { browser, version: browser.version(), playwright: playwrightVersion() };
    } catch (e) {
      missing ??= e;
    }
  }
  throw new WebRefusal(`cannot launch Chromium, Chrome or Edge: ${firstLine(missing)}. Run npx playwright-core install chromium-headless-shell`);
}

/** Script run before any page script: seeded Math.random (mulberry32) and `window.__rewaMutations`. */
export function initScript(seed: number): string {
  return `(() => {
  let a = ${seed >>> 0};
  Math.random = function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  window.__rewaMutations = 0;
  new MutationObserver((list) => { window.__rewaMutations += list.length; })
    .observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
})();`;
}

/** A new context for one flow run. The caller closes it. */
export async function newFlowContext(browser: Browser, cfg: WebBrowser): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: cfg.viewport, locale: cfg.locale, timezoneId: cfg.timezone });
  try {
    if (cfg.clock !== null) await context.clock.setFixedTime(new Date(cfg.clock));
    await context.addInitScript({ content: initScript(cfg.seed) });
  } catch (e) {
    await context.close().catch(() => undefined);
    throw e;
  }
  return context;
}
