/**
 * Toolkit_CLI `init` (task 20.3; Requirements 18.3, 18.7).
 *
 * In an empty directory `init` writes exactly one file, the run configuration
 * file, holding the Pinned_Environment defaults (instant
 * 2026-01-15T12:00:00.000Z, zone UTC, locale en-US, seed 1), and creates no
 * other file or directory (no runs directory either). Where the file already
 * exists, `init` without `--approve` leaves it byte-identical, prints its path
 * and exits non-zero; with `--approve` it overwrites it. Runs `run()`
 * in-process; every run gets a fresh temporary directory.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadAppConfig, loadCases } from "../../src/rewa/app/config.js";
import { loadHttpConfig, loadRequests } from "../../src/rewa/http/config.js";
import { loadFlows, loadWebConfig } from "../../src/rewa/web/config.js";
import { REWA } from "../../src/product.js";
import { run } from "../../src/toolkit-cli.js";

let root: string;
let runsDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "twinport-cli-init-"));
  runsDir = join(root, "runs");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function cli(argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, undefined, () => "0.0.0", {
    context: { cwd: root, runsDir, newRunId: () => "cli-init" },
  });
  return { code, out, err };
}

/** Every file and directory under `dir`, relative, with `/` separators, sorted. */
function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      out.push(relative(dir, p).split("\\").join("/") + (statSync(p).isDirectory() ? "/" : ""));
      if (statSync(p).isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out.sort();
}

const DEFAULT_FILE = "twinport.config.json";

function expectDefaults(path: string): void {
  const config = JSON.parse(readFileSync(path, "utf8")) as { pinned: Record<string, unknown> };
  expect(config.pinned).toMatchObject({ instant: "2026-01-15T12:00:00.000Z", zones: ["UTC"], locales: ["en-US"], seed: 1 });
}

describe("init in a directory without a run configuration file", () => {
  it("writes exactly the run configuration file with the Pinned_Environment defaults", async () => {
    const r = await cli(["init"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const path = join(root, DEFAULT_FILE);
    expect(r.out).toBe(`wrote ${path}\n`);
    expect(tree(root)).toEqual([DEFAULT_FILE]);
    expectDefaults(path);
  });

  it("--path writes only the named file", async () => {
    mkdirSync(join(root, "cfg"));
    const r = await cli(["init", "--path", "cfg/my.config.json"]);
    expect(r.code).toBe(0);
    expect(tree(root)).toEqual(["cfg/", "cfg/my.config.json"]);
    expectDefaults(join(root, "cfg", "my.config.json"));
  });

  it("writes the same bytes on every run", async () => {
    await cli(["init"]);
    const first = readFileSync(join(root, DEFAULT_FILE));
    rmSync(join(root, DEFAULT_FILE));
    await cli(["init"]);
    expect(readFileSync(join(root, DEFAULT_FILE)).equals(first)).toBe(true);
  });
});

describe("init where the run configuration file exists", () => {
  const EXISTING = Buffer.from('{\r\n  "pinned": { "seed": 42 },\r\n  "caseBudget": 7\r\n}\r\n\u00ff', "latin1");

  beforeEach(() => {
    writeFileSync(join(root, DEFAULT_FILE), EXISTING);
  });

  it("without --approve leaves the file byte-identical, prints its path and exits non-zero", async () => {
    const before = statSync(join(root, DEFAULT_FILE)).mtimeMs;
    const r = await cli(["init"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
    expect(r.err).toContain(join(root, DEFAULT_FILE));
    expect(r.err).toContain("--approve");
    expect(readFileSync(join(root, DEFAULT_FILE)).equals(EXISTING)).toBe(true);
    expect(statSync(join(root, DEFAULT_FILE)).mtimeMs).toBe(before);
    expect(tree(root)).toEqual([DEFAULT_FILE]);
  });

  it("with --approve overwrites it with the defaults and writes nothing else", async () => {
    const r = await cli(["init", "--approve"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).toBe(`wrote ${join(root, DEFAULT_FILE)}\n`);
    expect(readFileSync(join(root, DEFAULT_FILE)).equals(EXISTING)).toBe(false);
    expectDefaults(join(root, DEFAULT_FILE));
    expect(tree(root)).toEqual([DEFAULT_FILE]);
  });

  it("--path naming a directory exits non-zero and changes nothing", async () => {
    mkdirSync(join(root, "adir"));
    const r = await cli(["init", "--path", "adir", "--approve"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("not a file");
    expect(tree(root)).toEqual(["adir/", DEFAULT_FILE]);
    expect(readFileSync(join(root, DEFAULT_FILE)).equals(EXISTING)).toBe(true);
  });
});

describe("init --app, --http and --web", () => {
  async function rewaCli(argv: string[], cwd = root) {
    let out = "";
    let err = "";
    const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, REWA, () => "0.0.0", {
      context: { cwd, runsDir: join(root, "runs"), newRunId: () => "cli-init" },
    });
    return { code, out, err };
  }

  it("--app writes rewa.app.json and cases.jsonl that the real loader accepts", async () => {
    const r = await rewaCli(["init", "--app"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const configPath = join(root, "rewa.app.json");
    expect(r.out).toContain(`wrote ${configPath}`);
    expect(r.out).toContain(`wrote ${join(root, "cases.jsonl")}`);
    expect(r.out).toContain("next: rewa app record --config rewa.app.json");
    const config = loadAppConfig(configPath);
    expect(loadCases(config).length).toBe(1);
    expect(tree(root)).toEqual(["cases.jsonl", "rewa.app.json"]);
  });

  it("--http writes rewa.http.json, requests.jsonl and the data folder that the real loader accepts", async () => {
    const r = await rewaCli(["init", "--http"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const configPath = join(root, "rewa.http.json");
    expect(r.out).toContain(`wrote ${configPath}`);
    expect(r.out).toContain(`wrote ${join(root, "requests.jsonl")}`);
    expect(r.out).toContain("next: rewa http record --config rewa.http.json");
    const config = loadHttpConfig(configPath);
    expect(loadRequests(config).length).toBe(1);
    expect(existsSync(join(root, "data"))).toBe(true);
  });

  it("--web writes rewa.web.json and flows.json that the real loader accepts", async () => {
    const r = await rewaCli(["init", "--web"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const configPath = join(root, "rewa.web.json");
    expect(r.out).toContain(`wrote ${configPath}`);
    expect(r.out).toContain(`wrote ${join(root, "flows.json")}`);
    expect(r.out).toContain("next: rewa web record --config rewa.web.json");
    const config = loadWebConfig(configPath);
    expect(loadFlows(config).length).toBe(1);
  });

  it("--path writes the starter there and names it in the next command", async () => {
    mkdirSync(join(root, "cfg"));
    const r = await rewaCli(["init", "--app", "--path", "cfg/start.json"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`wrote ${join(root, "cfg", "start.json")}`);
    expect(r.out).toContain("next: rewa app record --config cfg/start.json");
    expect(existsSync(join(root, "cfg", "cases.jsonl"))).toBe(true);
    loadCases(loadAppConfig(join(root, "cfg", "start.json")));
  });

  it("refuses to replace an existing starter file without --approve and leaves it byte-identical", async () => {
    const configPath = join(root, "rewa.app.json");
    const casesPath = join(root, "cases.jsonl");
    writeFileSync(configPath, "old");
    writeFileSync(casesPath, "old cases");
    const r = await rewaCli(["init", "--app"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe("");
    expect(r.err).toContain(configPath);
    expect(r.err).toContain("--approve");
    expect(readFileSync(configPath, "utf8")).toBe("old");
    expect(readFileSync(casesPath, "utf8")).toBe("old cases");

    const again = await rewaCli(["init", "--app", "--approve"]);
    expect(again.code).toBe(0);
    loadCases(loadAppConfig(configPath));
  });

  it("refuses an existing companion file too", async () => {
    writeFileSync(join(root, "cases.jsonl"), "old cases");
    const r = await rewaCli(["init", "--app"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(join(root, "cases.jsonl"));
    expect(existsSync(join(root, "rewa.app.json"))).toBe(false);
    expect(readFileSync(join(root, "cases.jsonl"), "utf8")).toBe("old cases");
  });

  it("exits 2 when more than one of --app, --http and --web is given", async () => {
    const r = await rewaCli(["init", "--app", "--http"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("choose one of --app, --http or --web");
    expect(tree(root)).toEqual([]);
  });

  it("--path in a missing folder exits 2 and writes nothing", async () => {
    const r = await rewaCli(["init", "--web", "--path", join("no-such-dir", "rewa.web.json")]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--path: directory does not exist");
    expect(tree(root)).toEqual([]);
  });
});
