// `rewa web record | check | verify` on tests/fixtures/web/todo: a to-do app
// served by a static Node server and an in-memory API, a correct port, three
// deliberately wrong ports (count, POST body, class), a source that draws on a
// canvas and a source that prints a random UUID. The browser is the cached
// Chromium of playwright-core.
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLAYWRIGHT_VERSION, type Playwright, openBrowser } from "../../src/rewa/web/browser.js";
import { checkWeb } from "../../src/rewa/web/check.js";
import { WebUsageError, loadWebConfig } from "../../src/rewa/web/config.js";
import { canonicalDom } from "../../src/rewa/web/dom.js";
import { verifyWebReceipt } from "../../src/rewa/web/receipt.js";
import { recordWeb } from "../../src/rewa/web/record.js";
import { webProject } from "../helpers/web-fixture.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const CLI = join(ROOT, "src", "rewa-cli.ts");
const BROWSER = { timeout: 180_000 };

let work: string;
let runs: string;
let n = 0;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-web-test-"));
  runs = join(work, "runs");
});
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

/** A fresh copy of the fixture with a rewa.web.json for `source` and `candidate`. */
const project = (source: string, candidate: string, extra: Record<string, unknown> = {}, candidateServe?: (appPort: number) => Record<string, unknown>) =>
  webProject(join(work, "p" + ++n), source, candidate, extra, candidateServe);

const check = (configPath: string, more: Partial<Parameters<typeof checkWeb>[0]> = {}) => checkWeb({ configPath, runsDir: runs, runId: "r" + ++n, ...more });
const show = (x: unknown) => JSON.stringify(x, null, 2);

describe.sequential("web record and check (to-do app)", () => {
  it("passes a correct port, verifies its receipt by checking it again, and calls a flipped byte invalid", async () => {
    const p = await project("source", "good");
    const rec = await recordWeb({ configPath: p.config });
    expect(rec, show(rec)).toMatchObject({ status: "complete", exitCode: 0, recorded: 2, total: 2 });
    const r = await check(p.config);
    expect(r.decision, show(r)).toBe("passed");
    expect(r.exitCode).toBe(0);
    expect(r.totals).toEqual({ flows: 2, passed: 2, failed: 0, incomplete: 0, checkpoints: 2, checkpointsMatched: 2 });
    const v = await verifyWebReceipt(r.receiptFile!);
    expect(v, show(v)).toMatchObject({ decision: "passed", exitCode: 0, rerun: { decision: "passed", passed: 2, total: 2 } });

    const text = readFileSync(r.receiptFile!, "utf8");
    const at = text.indexOf('"sha256": "') + '"sha256": "'.length;
    writeFileSync(r.receiptFile!, text.slice(0, at) + (text[at] === "0" ? "1" : "0") + text.slice(at + 1));
    const bad = await verifyWebReceipt(r.receiptFile!);
    expect(bad.decision).toBe("invalid");
    expect(bad.exitCode).toBe(4);
    expect(bad.invalid.map((f) => f.field)).toContain("seal");
  }, BROWSER);

  it("fails a deliberately wrong port whose count is one too high, with an aria witness at list/list", async () => {
    const p = await project("source", "wrong-count");
    expect((await recordWeb({ configPath: p.config })).exitCode).toBe(0);
    const r = await check(p.config);
    expect(r.decision, show(r)).toBe("failed");
    expect(r.exitCode).toBe(1);
    const list = r.flows.find((f) => f.name === "list")!;
    expect(list.status).toBe("failed");
    const aria = list.differences.find((d) => d.field === "aria")!;
    expect(aria.checkpoint).toBe("list");
    expect(aria.witness).toMatch(/^list\/list aria line \d+: ".*2 việc" \(source\) vs ".*3 việc" \(candidate\)$/);
    expect(existsSync(join(r.runDir, "flows", "list", "list.candidate.aria.yml"))).toBe(true);
    expect(r.receiptFile).toBeDefined();
    expect((await verifyWebReceipt(r.receiptFile!)).decision).toBe("failed");
  }, BROWSER);

  it("fails a port that posts the wrong body, with a network witness for POST api:/items", async () => {
    const p = await project("source", "wrong-post");
    expect((await recordWeb({ configPath: p.config })).exitCode).toBe(0);
    const r = await check(p.config);
    expect(r.decision, show(r)).toBe("failed");
    expect(r.flows.find((f) => f.name === "list")!.status).toBe("passed");
    const add = r.flows.find((f) => f.name === "add")!;
    expect(add.differences.map((d) => d.field)).toEqual(["network"]);
    expect(add.differences[0].witness).toContain("POST api:/items request");
    expect(add.differences[0].witness).toContain('{"text":"Học Solid"} (source) vs {"title":"Học Solid"} (candidate)');
  }, BROWSER);

  it("fails a port with other classes through the DOM while the accessibility tree matches", async () => {
    const p = await project("source", "wrong-class");
    expect((await recordWeb({ configPath: p.config })).exitCode).toBe(0);
    const r = await check(p.config);
    expect(r.decision, show(r)).toBe("failed");
    const fields = r.flows.find((f) => f.name === "list")!.differences.map((d) => d.field);
    expect(fields).toEqual(["dom"]);
    expect(r.flows.find((f) => f.name === "list")!.differences[0].witness).toMatch(/^list\/list dom line \d+: ".*class=\\"item\\".*" \(source\) vs ".*class=\\"item row\\".*" \(candidate\)$/);
  }, BROWSER);

  it("returns incomplete, never passed, when the source renders a canvas", async () => {
    const p = await project("canvas", "canvas");
    const rec = await recordWeb({ configPath: p.config });
    expect(rec.status).toBe("incomplete");
    expect(rec.exitCode).toBe(3);
    expect(rec.refused.length).toBe(2);
    expect(rec.refused[0].reason).toContain("canvas");
    const r = await check(p.config);
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3 });
    expect(r.reason).toMatch(/^the record is incomplete/);
    expect(r.receiptFile).toBeUndefined();
    expect(existsSync(join(r.runDir, "receipt.json"))).toBe(false);
  }, BROWSER);

  it("uses the Chrome or Edge of the computer when Chromium was never downloaded, and says so when there is none", async () => {
    const asked: (string | undefined)[] = [];
    const loader = (has?: string) => async () => ({
      chromium: {
        launch: async ({ channel }: { channel?: string }) => {
          asked.push(channel);
          if (channel !== has || has === undefined) throw new Error(`no ${channel ?? "chromium"}`);
          return { version: () => "1.2.3" };
        },
      },
    }) as unknown as Playwright;
    expect((await openBrowser(loader("msedge"))).version).toBe("1.2.3");
    expect(asked).toEqual([undefined, "chrome", "msedge"]);
    await expect(openBrowser(loader())).rejects.toThrow(/cannot launch Chromium, Chrome or Edge: no chromium\. Run npx playwright-core install/);
  });

  it("names the version of playwright-core that package.json asks for", () => {
    const { optionalDependencies } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { optionalDependencies: Record<string, string> };
    expect(optionalDependencies["playwright-core"]).toBe(PLAYWRIGHT_VERSION);
  });

  it("returns incomplete when playwright-core cannot be loaded", async () => {
    const loader = async (): Promise<never> => {
      throw new Error("Cannot find package 'playwright-core'");
    };
    const p = await project("source", "good");
    const rec = await recordWeb({ configPath: p.config, loader });
    expect(rec).toMatchObject({ status: "incomplete", exitCode: 3, recorded: 0 });
    expect(rec.refused).toHaveLength(1);
    expect(rec.refused[0].flow).toBe("*");
    expect(rec.refused[0].reason).toContain(`npm i playwright-core@${PLAYWRIGHT_VERSION}`);
    expect((await recordWeb({ configPath: p.config })).exitCode).toBe(0);
    const r = await check(p.config, { loader });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3 });
    expect(r.reason).toContain(`npm i playwright-core@${PLAYWRIGHT_VERSION}`);
    expect(r.receiptFile).toBeUndefined();
  }, BROWSER);

  it("calls a source that prints a random UUID unstable and records it with the uuids normalizer", async () => {
    const p = await project("uuid", "uuid");
    const rec = await recordWeb({ configPath: p.config });
    expect(rec).toMatchObject({ status: "incomplete", exitCode: 3 });
    expect(rec.unstable.length).toBeGreaterThan(0);
    expect(rec.unstable[0].hint).toBe('add "uuids" to "normalize" in the configuration');
    const stable = await project("uuid", "uuid", { normalize: ["uuids"] });
    expect(await recordWeb({ configPath: stable.config })).toMatchObject({ status: "complete", exitCode: 0, recorded: 2 });
  }, BROWSER);

  it("calls a record stale when a file of the source app changes after recording", async () => {
    const p = await project("source", "good");
    expect((await recordWeb({ configPath: p.config })).exitCode).toBe(0);
    appendFileSync(join(p.dir, "source", "app.js"), "\n// changed\n");
    const r = await check(p.config);
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3 });
    expect(r.reason).toMatch(/^the record is stale/);
  }, BROWSER);

  it("refuses to record when the app port is already in use before the run", async () => {
    const p = await project("source", "good");
    const holder = createServer();
    await new Promise<void>((r) => holder.listen(p.appPort, "127.0.0.1", () => r()));
    try {
      const rec = await recordWeb({ configPath: p.config });
      expect(rec).toMatchObject({ status: "incomplete", exitCode: 3, recorded: 0 });
      expect(rec.refused[0].reason).toBe(`port ${p.appPort} for app is already in use before the run`);
    } finally {
      await new Promise<void>((r) => holder.close(() => r()));
    }
  }, BROWSER);

  it("fails a candidate whose server never listens, with field server", async () => {
    const p = await project("source", "good", { limits: { readyTimeoutMs: 2000 } }, (appPort) => ({
      name: "app",
      run: ["node", "-e", "setInterval(()=>{},1000)"],
      ready: `http://127.0.0.1:${appPort}/`,
    }));
    expect((await recordWeb({ configPath: p.config })).exitCode).toBe(0);
    const r = await check(p.config);
    expect(r.decision, show(r)).toBe("failed");
    for (const f of r.flows) {
      expect(f.status).toBe("failed");
      expect(f.differences[0].field).toBe("server");
      expect(f.differences[0].witness).toContain("serve app");
    }
  }, BROWSER);

  it("prints the canonical DOM with sorted attributes and classes, ignore lists, and no comments, scripts or blank text", () => {
    const opts = { ignoreAttributes: [], dropElementsWithAttribute: [] };
    expect(canonicalDom('<div b="2" a="1" class="z y  y x">  hi \n  there </div>', opts)).toBe('<div a="1" b="2" class="x y z">\n  " hi there "\n</div>\n');
    expect(canonicalDom('<p data-id="7" data-x="1" id="k">t</p>', { ignoreAttributes: ["data-*"], dropElementsWithAttribute: [] })).toBe('<p id="k">\n  "t"\n</p>\n');
    expect(canonicalDom('<ul><li>a</li><li data-focus-guard="">x</li></ul>', { ignoreAttributes: [], dropElementsWithAttribute: ["data-focus-guard"] })).toBe("<ul>\n  <li>\n    \"a\"\n  </li>\n</ul>\n");
    expect(canonicalDom("<!-- c --><script>x()</script><style>p{}</style><span>s</span>\n  <br>", opts)).toBe('<span>\n  "s"\n</span>\n<br>\n');
    expect(canonicalDom('<body class="b a"><main>m</main></body>', opts)).toBe('<body class="a b">\n  <main>\n    "m"\n  </main>\n</body>\n');
    expect(canonicalDom("<p>a\u00a0b</p>", opts)).toBe('<p>\n  "a\u00a0b"\n</p>\n');
  });

  it("rejects configurations with paths outside the folder, nothing to compare, a remote ready URL or an unknown pair", async () => {
    const p = await project("source", "good");
    const cfg = JSON.parse(readFileSync(p.config, "utf8"));
    const write = (patch: Record<string, unknown>, name: string) => {
      const file = join(p.dir, name);
      writeFileSync(file, JSON.stringify({ ...cfg, ...patch }));
      return file;
    };
    const cases: [string, RegExp][] = [
      [write({ flows: "../flows.json" }, "outside.json"), /outside the configuration folder/],
      [write({ capture: { aria: false, dom: false } }, "nothing.json"), /aria and dom cannot both be off/],
      [write({ source: { serve: { ...cfg.source.serve, ready: "http://example.com/" } } }, "remote.json"), /must be an http: URL on localhost/],
      [write({ pair: "vue->svelte" }, "pair.json"), /unknown web pair vue->svelte; known pairs: react->solid/],
    ];
    for (const [file, message] of cases) {
      let caught: unknown;
      try {
        loadWebConfig(file);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(WebUsageError);
      expect((caught as WebUsageError).exitCode).toBe(2);
      expect((caught as Error).message).toMatch(message);
    }
  });

  it("exits 1 for a wrong port through the CLI and lists the react->solid pair", async () => {
    const p = await project("source", "wrong-count");
    expect((await recordWeb({ configPath: p.config })).exitCode).toBe(0);
    const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", TSX, CLI, ...args], { cwd: work, encoding: "utf8", timeout: 170_000 });
    const r = cli("web", "check", "--config", p.config, "--runs-dir", runs, "--json");
    expect(r.status, r.stderr).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out).toMatchObject({ schema: "rewa.web-check/1", decision: "failed", exitCode: 1 });
    const pairs = cli("web", "pairs");
    expect(pairs.status, pairs.stderr).toBe(0);
    expect(pairs.stdout).toBe("react->solid  React with react-dom -> SolidJS 2  experimental: checked in a browser by rewa web; one application ported so far\n");
  }, BROWSER);
});
