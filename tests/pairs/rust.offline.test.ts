import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createTwinportMcp } from "../../src/mcp/server.js";
import { run } from "../../src/toolkit-cli.js";
import { parseTrace, printTrace } from "../../src/engine/trace-codec.js";
import { MockLLMClient } from "../../src/analyst/llm.js";
import { PORT_LLM_SERVICE, PORT_SIE_SERVICE } from "../../src/toolkit-cli/commands/port.js";
import { rustLinks } from "../helpers/toolchains.js";

const links = rustLinks();

const root = mkdtempSync(join(tmpdir(), "rewa-rust-test-"));
const runsDir = join(root, "runs");
const fixtures = join(__dirname, "..", "fixtures", "pairs");
const configPath = join(root, "config.json");
writeFileSync(configPath, JSON.stringify({ caseBudget: 2, fuzzSeed: 13 }));
const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir, keyValues: [], log: () => {} });

afterAll(async () => {
  await mcp.close();
  rmSync(root, { recursive: true, force: true });
});

async function call(tool: string, args: object) {
  const response = await mcp.handleCall(tool, args);
  const body = response.structuredContent!;
  expect(body, JSON.stringify(body)).toMatchObject({ status: "ok" });
  return body;
}

function artifact(path: unknown): string {
  if (typeof path !== "string") throw new Error("Missing MCP artifact path");
  return readFileSync(path, "utf8");
}

async function cli(...argv: string[]) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: t => out += t, err: t => err += t }, undefined, () => "test",
    { context: { cwd: root, runsDir } });
  return { code, out, err };
}

function candidate(name: string, code: string) {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "port.rs"), code);
  return dir;
}

describe("TypeScript -> Rust, offline", () => {
  const pair = "typescript->rust";
  const repoRoot = join(fixtures, "ts-go", "source");
  const unit = "src/temperature.ts#toFahrenheit";
  const correct = join(fixtures, "ts-rust", "correct");
  const mutant = join(fixtures, "ts-rust", "mutant");

  it.runIf(links)("compiles, replays and gates the port command's Rust artifact with an offline completion", async () => {
    const code = readFileSync(join(correct, "port.rs"), "utf8");
    const llm = new MockLLMClient(() => ({
      text: "```rust\n" + code + "```\n", usage: { inputTokens: 0, outputTokens: 0 },
    }));
    const services = {
      [PORT_LLM_SERVICE]: () => ({ client: llm, label: "fixture" }),
      [PORT_SIE_SERVICE]: () => undefined,
    };
    const dest = join(root, "dest");
    mkdirSync(dest);
    let log = "";
    const result = await run(["port", "--pair", pair, "--unit", unit, "--repo", repoRoot,
      "--port-dir", dest, "--config", configPath, "--approve"],
      { out: t => log += t, err: t => log += t }, undefined, () => "test", { context: { cwd: root, runsDir, services } });
    expect(result, log).toBe(0);
    expect(llm.calls).toBe(1);
    expect(log).toContain("verdict: parity");
    expect(log).toContain("port files: port.rs");
  });

  it.runIf(links)("records real TS calls via CLI, replays the same trace and gates Rust via CLI and MCP", async () => {
    const flags = ["--pair", pair, "--repo", repoRoot];
    const plan = await cli("plan", ...flags, "--json");
    expect(plan.code, plan.err).toBe(0);
    expect(JSON.parse(plan.out).units).toContainEqual(expect.objectContaining({ unit, port: expect.stringContaining("pub fn") }));
    flags.push("--unit", unit, "--config", configPath, "--approve");
    const record = await cli("record", ...flags);
    expect(record.code, record.err).toBe(0);
    const tracePath = /^trace: (.+)$/m.exec(record.out)![1];
    const before = readFileSync(tracePath, "utf8");
    const args = { pair, repoRoot, unit, tracePath, configPath };
    const good = await call("replay", { ...args, portDir: correct });
    expect(good, JSON.stringify(good)).toMatchObject({ verdict: "parity", accepted: true, counts: { real: 3 }, divergenceCount: 0 });
    expect(good.counts).toMatchObject({ generated: 65, replayed: 68, unrecordable: 0 });
    expect(good.patchPath).toBeTruthy();
    const bad = await call("gate", { ...args, portDir: mutant });
    expect(bad).toMatchObject({ verdict: "failed", accepted: false, failingCheck: "divergence", traceDigest: good.traceDigest });
    expect(bad.patchPath).toBeUndefined();
    const report = JSON.parse(artifact(bad.reportPath));
    expect(report.divergences).toContainEqual(expect.objectContaining({
      origin: "real", kind: "value", case: [{ t: "float", v: "100" }],
      source: expect.objectContaining({ value: { t: "float", v: "212" } }),
      target: expect.objectContaining({ value: { t: "float", v: "211" } }),
    }));
    for (const [dir, code] of [[correct, 0], [mutant, 1]] as const) {
      const gate = await cli("gate", ...flags, "--trace", tracePath, "--port-dir", dir);
      expect(gate.code, gate.err + gate.out).toBe(code);
    }
    expect(readFileSync(tracePath, "utf8")).toBe(before);
    const parsed = parseTrace(before);
    if (!parsed.ok) throw new Error(parsed.error.message);
    const partial = join(root, "partial.jsonl");
    const { origin, args: values, zone, locale } = parsed.entries[0];
    writeFileSync(partial, printTrace(parsed.meta, [
      { origin, args: values, zone, locale, unrecordable: { reason: "unsupported value" } }, ...parsed.entries.slice(1),
    ], { keyValues: [] }));
    const incomplete = await call("gate", { ...args, tracePath: partial, portDir: correct });
    expect(incomplete.verdict).toBe("failed");
    expect(incomplete.reason).toContain("unrecordable");
    const timedOut = join(root, "timeout.jsonl");
    writeFileSync(timedOut, printTrace(parsed.meta, [{
      origin, args: values, zone, locale,
      obs: { kind: "throw", error: { kind: "timeout", message: "source timed out" }, stdout: "", mutated: [] },
    }], { keyValues: [] }));
    const timeout = await call("gate", { ...args, tracePath: timedOut, portDir: correct });
    expect(timeout.verdict).toBe("failed");
    expect(timeout.reason).toContain("source timeout");
  });

  it.runIf(!links)("reports a rustc that cannot link as a missing toolchain, not a failed candidate build", async () => {
    const response = await mcp.handleCall("record", { pair, repoRoot, unit, configPath });
    const text = JSON.stringify(response.structuredContent);
    expect(text).toContain('missing toolchain \\"rustc\\"');
    expect(text).toContain("cannot link");
    expect(text).not.toContain('"failingCheck":"build"');
    const result = await cli("gate", "--repo", repoRoot, "--pair", pair, "--unit", unit,
      "--port-dir", correct, "--approve", "--config", configPath);
    expect(result.code).toBe(3);
    expect(result.err).toContain("cannot link");
    expect(result.out + result.err).not.toContain("failed (build)");
  });

  it("plans a Date as SystemTime and refuses a port without the function before a gate can pass", async () => {
    const repo = join(root, "dates");
    mkdirSync(repo);
    writeFileSync(join(repo, "date.ts"), "export function epoch(d: Date): number { return d.getTime(); }");
    const plan = await call("plan", { repoRoot: repo, pair });
    expect(plan.units).toMatchObject([{ port: "pub fn epoch(d: std::time::SystemTime) -> f64" }]);
    const result = await cli("gate", "--repo", repo, "--pair", pair, "--unit", "date.ts#epoch",
      "--port-dir", correct, "--approve", "--config", configPath);
    expect(result.code).toBe(links ? 1 : 3);
    expect(result.out + result.err).toContain(links ? "no public function for epoch; it has to_fahrenheit" : "cannot link");
  });

  it.runIf(links)("rejects compile errors, panics, missing outcomes and missing symbols", async () => {
    const base = { pair, repoRoot, unit, configPath };
    const { tracePath } = await call("record", base);
    for (const [name, code, failingCheck, diagnostic] of [
      ["compile", "pub fn to_fahrenheit(v: f64) -> f64 { v + false }", "build", "error[E"],
      ["symbol", "pub fn other() {}", "build", "toFahrenheit"],
      ["panic", 'pub fn to_fahrenheit(_: f64) -> f64 { panic!("broken") }', "divergence", "broken"],
      ["exit", "pub fn to_fahrenheit(_: f64) -> f64 { std::process::exit(0) }", "divergence", "without reporting an outcome"],
    ]) {
      const bad = await call("gate", { ...base, tracePath, portDir: candidate(name, code) });
      expect(bad).toMatchObject({ verdict: "failed", accepted: false, failingCheck });
      if (failingCheck === "build") expect(bad.buildTail).toContain(diagnostic);
      expect(bad.patchPath).toBeUndefined();
      expect(artifact(bad.reportPath)).toContain(diagnostic);
    }
  });

  it.runIf(links)("checks an actual string and list port, excludes unrelated files and detects stdout drift", async () => {
    const repo = join(root, "labels");
    mkdirSync(repo);
    writeFileSync(join(repo, "labels.ts"),
      'export function labels(names: string[], prefix: string): string[] { console.log("labels"); return names.map(n => prefix + n); }');
    writeFileSync(join(repo, "labels.spec.ts"),
      'import { labels } from "./labels.js"; labels(["Đức", "🙂", ""], "#");');
    const code = 'pub fn labels(names: &[String], prefix: &str) -> Vec<String> { println!("labels"); names.iter().map(|n| format!("{prefix}{n}")).collect() }';
    const portDir = candidate("labels-port", code);
    writeFileSync(join(portDir, "unrelated.txt"), "This file was never compiled");
    const base = { pair, repoRoot: repo, unit: "labels.ts#labels", portDir };
    const good = await call("fuzz", { ...base, seed: 13, budget: 2 });
    expect(good).toMatchObject({ verdict: "parity", counts: { real: 1 }, accepted: true });
    expect(artifact(good.patchPath)).not.toContain("unrelated.txt");
    writeFileSync(join(portDir, "port.rs"), code.replace('println!("labels");', ""));
    const bad = await call("gate", { ...base, tracePath: good.tracePath, configPath });
    expect(bad).toMatchObject({ verdict: "failed", accepted: false, failingCheck: "divergence" });
    const report = JSON.parse(artifact(bad.reportPath));
    expect(report.divergences[0].fields).toEqual(["stdout"]);
  });
});

it.runIf(links)("Python -> Rust preserves floor division, including a mapped zero divisor, and rejects truncation", async () => {
  const pair = "python->rust";
  const repoRoot = join(fixtures, "py-go", "source");
  const unit = "pricing/buckets.py#bucket";
  const plan = await call("plan", { pair, repoRoot });
  expect(plan.units).toContainEqual(expect.objectContaining({ unit, port: expect.stringContaining("pub fn") }));
  const base = { pair, repoRoot, unit, configPath };
  const { tracePath } = await call("record", base);
  expect(artifact(tracePath)).toContain("ZeroDivisionError");
  const good = await call("gate", { ...base, tracePath, portDir: join(fixtures, "py-rust", "correct") });
  expect(good, artifact(good.reportPath).slice(0, 3000)).toMatchObject({
    verdict: "parity", counts: { real: 7, generated: 144, replayed: 151, unrecordable: 0 }, divergenceCount: 0,
  });
  const bad = await call("replay", { ...base, tracePath, portDir: join(fixtures, "py-rust", "mutant") });
  expect(bad).toMatchObject({ verdict: "failed", failingCheck: "divergence", traceDigest: good.traceDigest });
  const report = JSON.parse(artifact(bad.reportPath));
  expect(report.divergences).toContainEqual(expect.objectContaining({
    origin: "real", kind: "value", case: [{ t: "int", v: "-7" }, { t: "int", v: "2" }],
    source: expect.objectContaining({ value: { t: "int", v: "-4" } }),
    target: expect.objectContaining({ value: { t: "int", v: "-3" } }),
  }));
});
