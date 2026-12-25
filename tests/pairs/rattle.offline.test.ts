// Experimental typescript->rattle and python->rattle pairs through the CLI and
// MCP. Unverified on a real Rattle toolchain: off x86-64 Linux, or without
// REWA_RATTLE_HOME, every gate must stop on the missing "rattle" toolchain and
// never report parity. The replay tests run only with a real toolchain
// (manual CI job .github/workflows/rattle.yml).
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { rattleSetup } from "../../src/adapters/lang/rattle.js";
import { MockLLMClient } from "../../src/analyst/llm.js";
import { createTwinportMcp } from "../../src/mcp/server.js";
import { run } from "../../src/toolkit-cli.js";
import { PORT_LLM_SERVICE, PORT_SIE_SERVICE } from "../../src/toolkit-cli/commands/port.js";

const ready = rattleSetup().ok;
const NOTE = "experimental, unverified on a real Rattle toolchain";

const root = mkdtempSync(join(tmpdir(), "rewa-rattle-pairs-"));
const runsDir = join(root, "runs");
const fixtures = join(__dirname, "..", "fixtures", "pairs");
const configPath = join(root, "config.json");
writeFileSync(configPath, JSON.stringify({ caseBudget: 2, fuzzSeed: 13 }));
const tracePath = join(root, "placeholder.trace");
writeFileSync(tracePath, "not a trace\n");
const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir, keyValues: [], log: () => {} });

afterAll(async () => {
  await mcp.close();
  rmSync(root, { recursive: true, force: true });
});

async function body(tool: string, args: object) {
  return (await mcp.handleCall(tool, args)).structuredContent as Record<string, unknown>;
}

async function cli(argv: string[], services?: Record<string, unknown>) {
  let out = "";
  let err = "";
  const code = await run(argv, { out: t => out += t, err: t => err += t }, undefined, () => "test",
    { context: { cwd: root, runsDir, ...(services === undefined ? {} : { services }) } } as never);
  return { code, out, err };
}

const cases = [
  { pair: "typescript->rattle", repoRoot: join(fixtures, "ts-go", "source"), unit: "src/temperature.ts#toFahrenheit", port: join(fixtures, "ts-rust", "correct") },
  { pair: "python->rattle", repoRoot: join(fixtures, "py-go", "source"), unit: "pricing/buckets.py#bucket", port: join(fixtures, "py-rust", "correct") },
];

describe("Rattle pairs are listed and planned as experimental", () => {
  it("lists both pairs in the CLI with the experimental note", async () => {
    const r = await cli(["pairs"]);
    expect(r.code, r.err).toBe(0);
    for (const { pair } of cases) {
      const line = r.out.split("\n").find(l => l.startsWith(pair + " "));
      expect(line, r.out).toContain("toolchains:");
      expect(line).toContain("rattle");
      expect(line).toContain(`(${NOTE})`);
    }
    const tables = await cli(["pairs", "--pair", "typescript->rattle"]);
    expect(tables.code, tables.err).toBe(0);
    expect(tables.out).toContain("target (rattle)");
    expect(tables.out).toContain("i64");
  });

  it("lists both pairs over MCP and never as verified, whatever the evidence directory holds", async () => {
    const evidence = join(root, "evidence");
    mkdirSync(evidence);
    for (const u of ["a", "b", "c"]) {
      writeFileSync(join(evidence, `${u}.parity.json`), JSON.stringify({ pair: "typescript->rattle", unit: `${u}.ts#${u}`, verdict: "parity" }));
    }
    const r = await body("list_pairs", { evidenceDir: evidence });
    expect(r.status).toBe("ok");
    const pairs = r.pairs as { pair: string; verified: boolean; status: string; note?: string; parityUnits: number; toolchains: { name: string }[] }[];
    for (const { pair } of cases) {
      const p = pairs.find(x => x.pair === pair);
      expect(p, JSON.stringify(pairs)).toMatchObject({ verified: false, status: "experimental", note: NOTE });
      expect(p!.toolchains.map(t => t.name)).toContain("rattle");
    }
    expect(pairs.find(x => x.pair === "typescript->rattle")!.parityUnits).toBe(3);
    expect(pairs.find(x => x.pair === "typescript->go")!.note).toBeUndefined();
  });

  it("plans units through CLI and MCP and refuses types without a Rust-dialect mapping", async () => {
    for (const { pair, repoRoot, unit } of cases) {
      const plan = await cli(["plan", "--pair", pair, "--repo", repoRoot, "--json"]);
      expect(plan.code, plan.err).toBe(0);
      expect(JSON.parse(plan.out).units).toContainEqual(expect.objectContaining({ unit, signature: expect.any(Object) }));
      const m = await body("plan", { pair, repoRoot });
      expect(m.status).toBe("ok");
      expect(m.units).toContainEqual(expect.objectContaining({ unit, signature: expect.any(Object) }));
    }
    const repo = join(root, "dates");
    mkdirSync(repo);
    writeFileSync(join(repo, "date.ts"), "export function epoch(d: Date): number { return d.getTime(); }");
    const plan = await body("plan", { repoRoot: repo, pair: "typescript->rattle" });
    expect(plan.units).toMatchObject([{ error: expect.stringContaining("unsupported Rust type: datetime") }]);
  });
});

describe.runIf(!ready)("without a Rattle toolchain every gate stops on the missing toolchain", () => {
  const missingText = 'missing toolchain \\"rattle\\" (target rattle): toolchain probe failed: unsupported here';

  it("MCP record, replay, fuzz and gate return not found naming rattle, with no verdict", async () => {
    for (const { pair, repoRoot, unit, port } of cases) {
      for (const [tool, args] of [
        ["record", { pair, repoRoot, unit, configPath }],
        ["replay", { pair, repoRoot, unit, configPath, tracePath, portDir: port }],
        ["fuzz", { pair, repoRoot, unit, seed: 1, budget: 2, portDir: port }],
        ["gate", { pair, repoRoot, unit, configPath, tracePath, portDir: port }],
      ] as const) {
        const r = await body(tool, args);
        const text = JSON.stringify(r);
        expect(r.status, `${pair} ${tool}: ${text}`).toBe("not found");
        expect(text).toContain(missingText);
        expect(text).toContain(NOTE);
        expect(r).not.toHaveProperty("verdict");
        expect(r).not.toHaveProperty("accepted");
      }
    }
  });

  it("CLI record, replay, fuzz, gate and port exit 1 naming rattle and never print parity", async () => {
    for (const { pair, repoRoot, unit, port } of cases) {
      const base = ["--pair", pair, "--repo", repoRoot, "--unit", unit, "--config", configPath, "--approve"];
      for (const argv of [
        ["record", ...base],
        ["replay", ...base, "--trace", tracePath, "--port-dir", port],
        ["fuzz", ...base, "--port-dir", port, "--seed", "1", "--budget", "2"],
        ["gate", ...base, "--trace", tracePath, "--port-dir", port],
      ]) {
        const r = await cli(argv);
        expect(r.code, `${argv[0]} ${pair}: ${r.out}${r.err}`).toBe(1);
        expect(r.err).toContain('missing toolchain "rattle" (target rattle): toolchain probe failed: unsupported here');
        expect(r.out + r.err).not.toContain("verdict: parity");
      }
    }
    const llm = new MockLLMClient(() => ({ text: "```rust\npub fn to_fahrenheit(c: f64) -> f64 { c }\n```\n", usage: { inputTokens: 0, outputTokens: 0 } }));
    const dest = join(root, "dest");
    mkdirSync(dest);
    const { pair, repoRoot, unit } = cases[0];
    const r = await cli(["port", "--pair", pair, "--unit", unit, "--repo", repoRoot, "--port-dir", dest, "--config", configPath, "--approve"], {
      [PORT_LLM_SERVICE]: () => ({ client: llm, label: "fixture" }),
      [PORT_SIE_SERVICE]: () => undefined,
    });
    expect(r.code, r.out + r.err).toBe(1);
    expect(r.out + r.err).toContain('missing toolchain "rattle"');
    expect(r.out + r.err).not.toContain("verdict: parity");
    expect(llm.calls).toBe(0);
  });
});

// Runs only with a real Rattle toolchain (manual CI job .github/workflows/rattle.yml).
describe.runIf(ready)("TypeScript -> Rattle on a real toolchain", () => {
  it("records real TS calls, gates the correct Rust-dialect port and fails the mutant", async () => {
    const { pair, repoRoot, unit } = cases[0];
    const record = await body("record", { pair, repoRoot, unit, configPath });
    expect(record.status, JSON.stringify(record)).toBe("ok");
    const args = { pair, repoRoot, unit, configPath, tracePath: record.tracePath };
    const good = await body("gate", { ...args, portDir: join(fixtures, "ts-rust", "correct") });
    expect(good, JSON.stringify(good)).toMatchObject({ status: "ok", verdict: "parity", accepted: true, divergenceCount: 0 });
    const bad = await body("gate", { ...args, portDir: join(fixtures, "ts-rust", "mutant") });
    expect(bad).toMatchObject({ status: "ok", verdict: "failed", accepted: false, failingCheck: "divergence" });
    expect(readFileSync(bad.reportPath as string, "utf8")).toContain("211");
  }, 3_600_000);
});
