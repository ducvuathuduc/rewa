// rewa drift (W27): record the source again on a trace's inputs, list the
// changed answers, and name the candidate verdict.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const CLI = join(ROOT, "src", "rewa-cli.ts");
const pair = "javascript->typescript";
const unit = "src/api.js#add";
const jsdoc = "/**\n * @param {number} a\n * @param {number} b\n * @returns {number}\n */\n";

let root: string;
let trace: string;
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const cli = (...args: string[]) => {
  const r = spawnSync(process.execPath, ["--import", TSX, CLI, ...args], { cwd: root, encoding: "utf8", timeout: 600_000 });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const drift = (...extra: string[]) => {
  const r = cli("drift", "--pair", pair, "--unit", unit, "--repo", "js-src", "--trace", trace, "--json", ...extra);
  try {
    return { status: r.status, body: JSON.parse(r.out) as Record<string, any> };
  } catch {
    throw new Error(`drift printed no JSON (exit ${r.status}): ${r.out}${r.err}`);
  }
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "rewa-drift-"));
  put("js-src/package.json", '{"name":"jssrc","version":"1.0.0","type":"module"}');
  put("js-src/src/api.js", `${jsdoc}export function add(a, b) {\n  return a + b;\n}\n`);
  put("ts-old/src/api.ts", "export function add(a: number, b: number): number {\n  return a + b;\n}\n");
  put("ts-new/src/api.ts", "export function add(a: number, b: number): number {\n  return a === 0 ? b + 1 : a + b;\n}\n");
  const git = (...a: string[]) => spawnSync("git", ["-c", "user.name=rewa", "-c", "user.email=rewa@example.test", "-c", "core.autocrlf=false", ...a], { cwd: join(root, "js-src"), encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  const rec = cli("record", "--pair", pair, "--unit", unit, "--repo", "js-src", "--runs-dir", "runs", "--budget", "12", "--approve");
  expect(rec.status, rec.err + rec.out).toBe(0);
  trace = /trace: (.+\.trace)/.exec(rec.out + rec.err)![1].trim();
}, 240_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

describe("rewa drift", () => {
  it("finds no drift while the source is unchanged", () => {
    const r = drift("--candidate", "ts-old");
    expect(r.status, JSON.stringify(r.body).slice(0, 1500)).toBe(0);
    expect(r.body).toMatchObject({ schema: "rewa.drift/1", decision: "passed", changed: [], unrecorded: 0, commit: { changed: false }, candidate: { verdict: "candidate matches both" } });
    expect(r.body.cases).toBeGreaterThan(5);
  }, 600_000);

  it("lists the changed answers and says whether the candidate is still old or follows the source", () => {
    put("js-src/src/api.js", `${jsdoc}export function add(a, b) {\n  return a === 0 ? b + 1 : a + b;\n}\n`);
    const old = drift("--candidate", "ts-old", "--out", "new.trace");
    expect(old.status, JSON.stringify(old.body).slice(0, 1500)).toBe(1);
    expect(old.body.decision).toBe("failed");
    expect(old.body.changed.length).toBeGreaterThan(0);
    for (const c of old.body.changed) {
      expect(c.input).toMatch(/^\{"t":"(int|float)","v":"(0|-0)"\}/);
      expect(c.fields).toContain("value");
    }
    expect(old.body.candidate).toMatchObject({ old: "passed", new: "failed", verdict: "source changed, candidate still old" });
    expect(old.body.newTrace).toBe(join(root, "new.trace"));
    const follows = drift("--candidate", "ts-new");
    expect(follows.body.candidate).toMatchObject({ old: "failed", new: "passed", verdict: "candidate follows the changed source" });
  }, 600_000);
});
