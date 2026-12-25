// `--junit` and `--sarif` on check, review and project: well-formed files
// whose failure counts match the CLI result, and exit codes that do not
// change when the files are requested or cannot be written.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordApp } from "../../src/rewa/app/record.js";
import { fileSha256 } from "../../src/rewa/digest.js";
import { junitXml, projectJUnit, xmlEscape } from "../../src/rewa/junit.js";
import { REWA } from "../../src/product.js";
import { REWA_COMMANDS, run } from "../../src/toolkit-cli.js";
import { findGo, requireToolchain } from "../helpers/toolchains.js";

const root = mkdtempSync(join(tmpdir(), "rewa-ci-output-"));
const source = join(root, "source");
const runsDir = join(root, "runs");
let sequence = 0;
let contract: string;
let candidate: string;

async function cli(...args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run([...args, "--runs-dir", runsDir], { out: (v) => { stdout += v; }, err: (v) => { stderr += v; } }, REWA, undefined, {
    commands: REWA_COMMANDS,
    context: { cwd: root, runsDir, newRunId: () => `ci-${++sequence}` },
  });
  return { code, stdout, stderr };
}

/** A small XML 1.0 well-formedness check: balanced tags, quoted attributes, escaped text. */
function wellFormed(xml: string): boolean {
  const body = xml.replace(/^<\?xml[^?]*\?>\s*/, "");
  const stack: string[] = [];
  const token = /<(\/?)([A-Za-z_][\w.-]*)((?:\s+[A-Za-z_][\w.-]*="[^"<]*")*)\s*(\/?)>|([^<]+)/gy;
  let at = 0;
  for (let m; (m = token.exec(body)) !== null; at = token.lastIndex) {
    if (m[5] !== undefined) {
      if (/&(?!(amp|lt|gt|quot|apos);)/.test(m[5])) return false;
      continue;
    }
    if (/&(?!(amp|lt|gt|quot|apos);)/.test(m[3])) return false;
    if (m[1] === "/") {
      if (stack.pop() !== m[2]) return false;
    } else if (m[4] !== "/") stack.push(m[2]);
  }
  return at === body.length && stack.length === 0;
}

const attr = (xml: string, tag: string, name: string): number => Number(new RegExp(`<${tag}\\b[^>]*\\s${name}="(\\d+)"`).exec(xml)?.[1]);

function sarifShape(log: any): void {
  expect(log.$schema).toMatch(/sarif-2\.1\.0/);
  expect(log.version).toBe("2.1.0");
  expect(log.runs[0].tool.driver.name).toBe("REWA");
  expect(typeof log.runs[0].tool.driver.version).toBe("string");
  for (const r of log.runs[0].results) {
    expect(typeof r.message.text).toBe("string");
    expect(r.level).toBe("error");
  }
}

function git(...args: string[]): string {
  const r = spawnSync("git", args, { cwd: source, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.error?.message ?? r.stderr);
  return r.stdout.trim();
}

beforeAll(async () => {
  mkdirSync(source);
  writeFileSync(join(source, "label.js"), `/** @param {string} value */\nexport function label(value) {\n  if (value === "") throw new RangeError("Label is required");\n  return value.trim();\n}\n`);
  const fixture = join(root, "inputs.jsonl");
  writeFileSync(fixture, '{"origin":"real","args":[{"t":"str","v":""}]}\n{"origin":"real","args":[{"t":"str","v":" Hi <&> "}]}\n');
  git("init", "--quiet");
  git("add", "label.js");
  git("-c", "user.name=REWA Test", "-c", "user.email=rewa@example.invalid", "-c", "core.hooksPath=.git", "commit", "--quiet", "-m", "Source");
  const commit = git("rev-parse", "HEAD");
  const recorded = await cli("record", "--pair", "javascript->typescript", "--unit", "label.js#label", "--repo", source, "--fixture", fixture, "--budget", "0", "--approve");
  expect(recorded.code, recorded.stderr || recorded.stdout).toBe(0);
  const trace = /^trace: (.+)$/m.exec(recorded.stdout)?.[1] ?? "";
  candidate = join(root, "candidate");
  mkdirSync(candidate);
  writeFileSync(join(candidate, "label.ts"), `export function label(value: string): string {\n  if (value === "") throw new RangeError("Label is required");\n  return value.trim().toUpperCase();\n}\n`);
  contract = join(root, "contract.json");
  const obligation = { criticality: "required", surface: "function", entry: "label.js#label", observe: ["outcome", "return.value", "throw.class"], check: "replay" };
  writeFileSync(contract, JSON.stringify({
    schema: "rewa.contract/1", id: "label-ci", version: 1, job: "port", owner: { name: "REWA Test", may: [] },
    source: { repo: source, commit, language: "javascript" },
    target: { language: "typescript", toolchain: { name: "tsc", min: "5" } }, replaceSource: true,
    env: { zones: ["UTC"], locales: ["en-US"], clock: "fixed:2026-12-19T00:00:00Z", seed: 1 },
    policy: { id: "ci", version: 1, setOn: "2026-12-25", numeric: { mode: "exact", nanEqualsNan: true, signedZero: true, typeTagObservable: true }, errorMap: "pair-default", messages: "ignore", rationale: "CI output test." },
    obligations: [
      { id: "LABEL-001", ...obligation, oracle: { kind: "trace", path: trace, sha256: fileSha256(trace) } },
      { id: "LABEL-002", ...obligation, oracle: null },
    ],
    exclude: [], deltas: [],
  }));
}, 120_000);

afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe("check --junit --sarif", () => {
  it("writes well-formed files whose failure counts match the CLI result, without changing the exit code", async () => {
    const plain = await cli("check", "--contract", contract, "--candidate", candidate, "--json");
    expect(plain.code, plain.stderr).toBe(1);
    const junit = join(root, "out", "rewa.junit.xml");
    const sarif = join(root, "out", "rewa.sarif");
    const r = await cli("check", "--contract", contract, "--candidate", candidate, "--json", "--junit", junit, "--sarif", sarif);
    expect(r.code).toBe(plain.code);
    const result = JSON.parse(r.stdout) as { status: string; obligations: { status: string }[]; witnesses: unknown[] };
    expect(result.status).toBe("failed");
    const failed = result.obligations.filter((o) => o.status === "failed").length;
    const incomplete = result.obligations.filter((o) => o.status === "incomplete").length;
    expect([failed, incomplete]).toEqual([1, 1]);

    const xml = readFileSync(junit, "utf8");
    expect(wellFormed(xml), xml).toBe(true);
    expect(attr(xml, "testsuites", "failures")).toBe(failed);
    expect(attr(xml, "testsuites", "errors")).toBe(incomplete);
    expect(attr(xml, "testsuites", "tests")).toBe(result.obligations.length);
    expect(xml).toContain("&lt;&amp;&gt;");

    const log = JSON.parse(readFileSync(sarif, "utf8"));
    sarifShape(log);
    expect(log.runs[0].results).toHaveLength(result.witnesses.length);
    expect(log.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toBe("candidate");
  }, 120_000);

  it("keeps the exit code when a file cannot be written", async () => {
    const blocker = join(root, "blocker");
    writeFileSync(blocker, "a file, not a folder");
    const r = await cli("check", "--contract", contract, "--candidate", candidate, "--quiet", "--junit", join(blocker, "x.xml"));
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/could not write the JUnit file/);
  }, 120_000);
});

describe("check --known-failures", () => {
  it("lists pinned known failures, keeps the Status failed and exit 1, and refuses a list with another digest", async () => {
    // Every failing case of the first run, as the run directory lists them (witnesses show one per group).
    const first = JSON.parse((await cli("check", "--contract", contract, "--candidate", candidate, "--json")).stdout) as { run: { id: string } };
    const groups = JSON.parse(readFileSync(join(runsDir, first.run.id, "groups.json"), "utf8")) as Record<string, { obligation: string; cases: { case: unknown }[] }>;
    const failing = Object.values(groups).flatMap((g) => g.cases.map((c) => JSON.stringify({ obligation: g.obligation, input: c.case, reason: "upper case is intended" })));
    expect(failing.length).toBeGreaterThan(1);
    const list = join(root, "known.jsonl");
    writeFileSync(list, failing.join("\n") + "\n");
    const sha = fileSha256(list);
    const r = await cli("check", "--contract", contract, "--candidate", candidate, "--json", "--known-failures", list, "--known-sha256", sha);
    expect(r.code, r.stderr).toBe(1);
    const json = JSON.parse(r.stdout);
    expect(json.status).toBe("failed");
    expect(json.known).toMatchObject({ sha256: sha, knownOnly: true });
    expect(json.known.matched).toBe(json.known.failing);

    const other = join(root, "other.jsonl");
    writeFileSync(other, failing[0] + "\n");
    const partial = await cli("check", "--contract", contract, "--candidate", candidate, "--json", "--known-failures", other, "--known-sha256", fileSha256(other));
    expect(partial.code).toBe(1);
    expect(JSON.parse(partial.stdout).known).toMatchObject({ matched: 1, knownOnly: false });

    const wrong = await cli("check", "--contract", contract, "--candidate", candidate, "--known-failures", list, "--known-sha256", "0".repeat(64));
    expect(wrong.code).toBe(2);
    expect(wrong.stderr).toMatch(/not the pinned/);
  }, 120_000);
});

describe("project and review CI files", () => {
  it("writes app replay files with one failing testcase per differing case", async () => {
    const dir = join(root, "app");
    cpSync(join(__dirname, "..", "fixtures", "app", "mv"), dir, { recursive: true });
    const config = join(dir, "rewa.app.json");
    expect((await recordApp({ configPath: config })).exitCode).toBe(0);
    const junit = join(root, "app.junit.xml");
    const sarif = join(root, "app.sarif");
    const r = await cli("app", "replay", "--config", config, "--junit", junit, "--sarif", sarif);
    expect(r.code, r.stderr).toBe(1);
    const xml = readFileSync(junit, "utf8");
    expect(wellFormed(xml), xml).toBe(true);
    expect([attr(xml, "testsuites", "tests"), attr(xml, "testsuites", "failures")]).toEqual([1, 1]);
    expect(xml).toContain("removed: data/in.txt (source) vs kept (candidate)");
    const log = JSON.parse(readFileSync(sarif, "utf8"));
    sarifShape(log);
    expect(log.runs[0].results).toHaveLength(1);
    expect(log.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri).toMatch(/(^|\/)app\/bad-copy\.mjs$/);
  }, 120_000);

  it("maps project rows to testcases and escapes text", () => {
    const xml = junitXml(projectJUnit({ contracts: [
      { contract: "a.json", decision: "passed", reason: "ok" },
      { contract: "b.json", decision: "failed", reason: 'Expected "<1>" & got 2' },
      { contract: "c.json", decision: "invalid", reason: "digest" },
    ] }));
    expect(wellFormed(xml), xml).toBe(true);
    expect([attr(xml, "testsuites", "failures"), attr(xml, "testsuites", "errors")]).toEqual([1, 1]);
    expect(xmlEscape("a\u0001<'\"&")).toBe("a&lt;&apos;&quot;&amp;");
  });

  describe("review --junit --sarif (Go)", () => {
    requireToolchain(() => findGo());
    it("reports the bundled bad escape port as failing in both files", async () => {
      const junit = join(root, "review.junit.xml");
      const sarif = join(root, "review.sarif");
      const r = await cli("review", "--suite", "escape", "--example", "bad", "--budget", "600", "--sessions", "8", "--random-calls", "32", "--shrink-runs", "0", "--json", "--junit", junit, "--sarif", sarif);
      expect(r.code, r.stderr).toBe(1);
      const xml = readFileSync(junit, "utf8");
      expect(wellFormed(xml), xml).toBe(true);
      expect(attr(xml, "testsuites", "failures")).toBeGreaterThan(0);
      const log = JSON.parse(readFileSync(sarif, "utf8"));
      sarifShape(log);
      expect(log.runs[0].results.length).toBeGreaterThan(0);
    }, 180_000);
  });
});
