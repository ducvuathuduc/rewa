// One run of one flow on one side: start the servers, open a pinned browser
// context, run the steps, settle after each, take the checkpoints, and stop
// everything again.

import type { Browser, Locator as PwLocator, Page } from "playwright-core";
import { WebRefusal, newFlowContext } from "./browser.js";
import { type Checkpoint, type Collector, type FlowRun, attachCollector, captureCheckpoint, settle } from "./capture.js";
import type { Flow, Locator, Step, WebConfig } from "./config.js";
import { ServerNotReady, startRun } from "./servers.js";

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0].trim();

/** Short text of a locator, for witnesses: `role=button name="Submit"`. */
export function describeLocator(l: Locator): string {
  let s: string;
  if ("role" in l) s = `role=${l.role}${l.name === undefined ? "" : ` name=${JSON.stringify(l.name)}`}`;
  else if ("label" in l) s = `label=${JSON.stringify(l.label)}`;
  else if ("text" in l) s = `text=${JSON.stringify(l.text)}`;
  else if ("placeholder" in l) s = `placeholder=${JSON.stringify(l.placeholder)}`;
  else s = `testId=${JSON.stringify(l.testId)}`;
  if ("exact" in l && l.exact === true) s += " exact";
  if (l.nth !== undefined) s += ` nth=${l.nth}`;
  if (l.within !== undefined) s += ` within ${describeLocator(l.within)}`;
  return s;
}

/** Short text of a step: `click role=button name="Submit"`. */
export function describeStep(s: Step): string {
  if ("goto" in s) return `goto ${s.goto}`;
  if ("click" in s) return `click ${describeLocator(s.click)}`;
  if ("fill" in s) return `fill ${describeLocator(s.fill)}`;
  if ("key" in s) return `press ${s.key}${s.press === undefined ? "" : ` on ${describeLocator(s.press)}`}`;
  if ("check" in s) return `check ${describeLocator(s.check)}`;
  if ("uncheck" in s) return `uncheck ${describeLocator(s.uncheck)}`;
  if ("select" in s) return `select ${JSON.stringify(s.value)} in ${describeLocator(s.select)}`;
  if ("waitForURL" in s) return `waitForURL ${s.waitForURL}`;
  if ("expectVisible" in s) return `expectVisible ${describeLocator(s.expectVisible)}`;
  if ("expectHidden" in s) return `expectHidden ${describeLocator(s.expectHidden)}`;
  return `snapshot ${s.snapshot}`;
}

type Root = Pick<Page, "getByRole" | "getByLabel" | "getByText" | "getByPlaceholder" | "getByTestId">;

function locate(page: Page, l: Locator): PwLocator {
  const base: Root = l.within === undefined ? page : locate(page, l.within);
  let loc: PwLocator;
  if ("role" in l) loc = base.getByRole(l.role as Parameters<Page["getByRole"]>[0], { ...(l.name === undefined ? {} : { name: l.name }), ...(l.exact === undefined ? {} : { exact: l.exact }) });
  else if ("label" in l) loc = base.getByLabel(l.label, l.exact === undefined ? {} : { exact: l.exact });
  else if ("text" in l) loc = base.getByText(l.text, l.exact === undefined ? {} : { exact: l.exact });
  else if ("placeholder" in l) loc = base.getByPlaceholder(l.placeholder);
  else loc = base.getByTestId(l.testId);
  return l.nth === undefined ? loc : loc.nth(l.nth);
}

async function act(page: Page, origin: string, s: Step, timeout: number): Promise<void> {
  if ("goto" in s) await page.goto(origin + s.goto, { timeout, waitUntil: "load" });
  else if ("click" in s) await locate(page, s.click).click({ timeout });
  else if ("fill" in s) await locate(page, s.fill).fill(s.value, { timeout });
  else if ("key" in s) {
    if (s.press === undefined) await page.keyboard.press(s.key);
    else await locate(page, s.press).press(s.key, { timeout });
  } else if ("check" in s) await locate(page, s.check).check({ timeout });
  else if ("uncheck" in s) await locate(page, s.uncheck).uncheck({ timeout });
  else if ("select" in s) await locate(page, s.select).selectOption(s.value, { timeout });
  else if ("waitForURL" in s) {
    const want = s.waitForURL;
    await page.waitForURL((u) => u.pathname + u.search === want, { timeout });
  } else if ("expectVisible" in s) await locate(page, s.expectVisible).waitFor({ state: "visible", timeout });
  else if ("expectHidden" in s) await locate(page, s.expectHidden).waitFor({ state: "hidden", timeout });
}

/**
 * Runs `flow` on `side`. A service that is not ready, a busy port or a
 * missing browser throws (ServerNotReady, WebRefusal); the candidate's own app
 * server not becoming ready is a step failure at index -1.
 */
export async function runFlow(browser: Browser, config: WebConfig, flow: Flow, side: "source" | "candidate"): Promise<FlowRun> {
  const started = Date.now();
  const run: FlowRun = { flow: flow.name, checkpoints: [], uncomparable: [], ms: 0 };
  let servers;
  try {
    servers = await startRun(config, side);
  } catch (e) {
    if (e instanceof ServerNotReady && e.role === "serve" && side === "candidate") {
      return { ...run, stepFailure: { index: -1, step: `serve ${e.server}`, message: e.message }, ms: Date.now() - started };
    }
    throw e;
  }
  let failure: unknown;
  try {
    const context = await newFlowContext(browser, config.browser);
    let collector: Collector | undefined;
    try {
      context.setDefaultTimeout(config.limits.stepTimeoutMs);
      const page = await context.newPage();
      collector = attachCollector(context, page, config);
      const origin = new URL(config[side].serve.ready).origin;
      let current = 0;
      let over = false;
      const points: Checkpoint[] = [];
      let stepFailure: FlowRun["stepFailure"];
      const fail = (i: number, s: Step, message: string) => {
        if (!over) stepFailure = { index: i, step: describeStep(s), message };
      };
      const steps = (async () => {
        for (const [i, s] of flow.steps.entries()) {
          if (over) return;
          current = i;
          try {
            if ("snapshot" in s) {
              const point = await captureCheckpoint(page, s.snapshot, collector!, config);
              if (!over) points.push(point);
              continue;
            }
            await act(page, origin, s, config.limits.stepTimeoutMs);
          } catch (e) {
            if (e instanceof WebRefusal) throw e;
            fail(i, s, firstLine(e));
            return;
          }
          if (!(await settle(page, collector!, config.limits))) {
            fail(i, s, `page did not settle within ${config.limits.stepTimeoutMs} ms (${collector!.inflight()} requests in flight)`);
            return;
          }
        }
      })();
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<"timeout">((r) => {
        timer = setTimeout(() => r("timeout"), config.limits.flowTimeoutMs);
      });
      try {
        const r = await Promise.race([steps, timedOut]);
        if (r === "timeout") {
          steps.catch(() => undefined);
          fail(current, flow.steps[current], `the flow did not finish within ${config.limits.flowTimeoutMs} ms`);
          over = true;
        }
      } finally {
        clearTimeout(timer);
      }
      run.checkpoints = points.slice();
      if (stepFailure !== undefined) run.stepFailure = stepFailure;
      run.uncomparable = [...new Set([...run.checkpoints.flatMap((c) => c.uncomparable), ...collector.takeUncomparable()])];
    } finally {
      collector?.close();
      await context.close().catch(() => undefined);
    }
  } catch (e) {
    failure = e;
  }
  try {
    await servers.stop();
  } catch (e) {
    failure ??= e;
  }
  if (failure !== undefined) throw failure;
  run.ms = Date.now() - started;
  return run;
}
