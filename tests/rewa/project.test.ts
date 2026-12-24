import { describe, expect, it } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { preflightProject } from "../../src/rewa/preflight.js";
import { parseTrace, printTrace } from "../../src/engine/trace-codec.js";
import { createTwinportMcp } from "../../src/mcp/server.js";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { loadContract } from "../../src/rewa/contract.js";
import { projectPin, uncovered, type Pin, projectDecision, reviewProject } from "../../src/rewa/project.js";
import { sha256Hex } from "../../src/rewa/canonical.js";

const path = "examples/date-fns-isvalid/rewa.contract.json";
const { contract, digest } = loadContract(path);
const pin: Pin = { contract: path, digest, candidate: "ports/good", entries: [contract.obligations[0].entry] };
const doc = (contracts: Pin[]) => Buffer.from(JSON.stringify({ schema: "rewa.project/1", contracts }));
const TSX = pathToFileURL(createRequire(resolve("package.json")).resolve("tsx")).href;
const CLI = resolve("src", "rewa-cli.ts");

describe("owner's project boundary", () => {
  it("writes a discoverable report outside the workspace without running unpinned contracts", async () => {
    const temp = mkdtempSync(join(tmpdir(), "review with spaces "));
    try {
      const root = process.cwd();
      const manifest = join(temp, "project.json");
      const bytes = doc([{ ...pin, contract: "absent.json" }, { ...pin, digest: "a".repeat(64) }]);
      writeFileSync(manifest, bytes);
      const result = await reviewProject({ root, runsDir: temp, runId: "test", manifest,
        sha256: sha256Hex(bytes), registry: () => { throw new Error("unexpected registry"); }, cliArgv: ["rewa"] });
      expect(result.contracts.map(c => c.decision)).toEqual(["incomplete", "invalid"]);
      expect(result.exitCode).toBe(4);
      expect(JSON.parse(readFileSync(resolve(root, result.report), "utf8"))).toEqual(result);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
  it.each(["date-fns-isvalid/project", "second/project-correct", "second/project-regression"])(
    "keeps the checked-in %s manifest aligned with its owner contract", (file) => {
      const bytes = readFileSync("examples/" + file + ".json");
      const [row] = projectPin(bytes, sha256Hex(bytes));
      const loaded = loadContract(row.contract);
      expect(loaded.digest).toBe(row.digest);
      expect(uncovered(row, loaded.contract)).toEqual([]);
      expect(row.entries).toHaveLength(2);
    });
  it("rejects a changed manifest and duplicate contracts", () => {
    const bytes = doc([pin]);
    expect(() => projectPin(doc([]), sha256Hex(bytes))).toThrow(/digest/);
    const twice = doc([pin, pin]);
    expect(() => projectPin(twice, sha256Hex(twice))).toThrow(/duplicate/i);
    expect(projectPin(bytes, sha256Hex(bytes))).toEqual([pin]);
  });
  it("requires all declared public entrypoints to be mandatory", () => {
    const optional = structuredClone(contract);
    optional.obligations.forEach(o => o.criticality = "optional");
    expect(uncovered(pin, optional)).toEqual(pin.entries);
    expect(uncovered(pin, contract)).toEqual([]);
    expect(uncovered({ ...pin, entries: ["src/other.ts#other"] }, contract)).toHaveLength(1);
  });
  it("cannot pass empty or skipped work and keeps a confirmed failure", () => {
    expect(projectDecision([])).toBe("incomplete");
    expect(projectDecision(["passed","incomplete"])).toBe("incomplete");
    expect(projectDecision(["incomplete","failed"])).toBe("failed");
    expect(projectDecision(["passed","invalid"])).toBe("invalid");
    expect(projectDecision(["passed","passed"])).toBe("passed");
  });
});

describe("project preflight (bug 11)", () => {
  it("preflight blocks a manifest with an uncovered entry, a null oracle and an empty trace without running the candidate", async () => {
    const root = mkdtempSync(join(tmpdir(), "rewa-preflight-"));
    try {
      const raw = JSON.parse(readFileSync(path, "utf8"));
      mkdirSync(join(root, "examples", "date-fns-isvalid"), { recursive: true });
      for (const o of raw.obligations) if (o.oracle) copyFileSync(o.oracle.path, join(root, o.oracle.path));
      writeFileSync(join(root, "c1.json"), readFileSync(path));
      const first = parseTrace(readFileSync(raw.obligations[0].oracle.path));
      if (!first.ok) throw new Error(first.error.message);
      const { v: _v, counts: _c, digest: _d, ...header } = first.meta;
      const empty = printTrace(header, [], { keyValues: [] });
      writeFileSync(join(root, "empty.trace"), empty);
      raw.obligations[0].oracle = { kind: "trace", path: "empty.trace", sha256: sha256Hex(Buffer.from(empty)) };
      writeFileSync(join(root, "c2.json"), JSON.stringify(raw, null, 2));
      mkdirSync(join(root, "cand"));
      writeFileSync(join(root, "cand", "index.ts"), "throw new Error('must not run');\n");
      const entry = contract.obligations[0].entry;
      const pins: Pin[] = [
        { contract: "c1.json", digest, candidate: "cand", entries: [entry, "src/other.ts#other"] },
        { contract: "c2.json", digest: loadContract(join(root, "c2.json")).digest, candidate: "missing-dir", entries: [entry] },
      ];
      const bytes = doc(pins);
      const manifest = join(root, "project.json");
      writeFileSync(manifest, bytes);
      const sha256 = sha256Hex(bytes);
      const p = preflightProject({ root, manifest, sha256 });
      expect(p.ready).toBe(false);
      const codes = p.blockers.map((b) => `${b.contract} ${b.code} ${b.obligation ?? b.entry ?? ""}`);
      expect(codes).toEqual(expect.arrayContaining([
        "c1.json uncovered-entry src/other.ts#other",
        "c1.json missing-oracle FORMAT-THROW-001",
        "c1.json source-checkout ",
        "c2.json oracle-no-cases ISVALID-RANGE-001",
        "c2.json candidate-missing ",
      ]));
      expect(codes.some((c) => c.includes("oracle-file") || c.includes("oracle-sha"))).toBe(false);

      const cli = spawnSync(process.execPath, ["--import", TSX, CLI, "project", "--manifest", manifest, "--sha256", sha256.toUpperCase(), "--preflight", "--json"],
        { cwd: root, encoding: "utf8" });
      expect(cli.status, cli.stderr).toBe(3);
      expect(JSON.parse(cli.stdout)).toMatchObject({ schema: "rewa.preflight/1", ready: false, blockers: p.blockers });
      const mcp = createTwinportMcp({ approved: false, cwd: root, runsDir: join(root, "runs"), keyValues: [], log: () => {} });
      try {
        const r = await mcp.handleCall("project", { manifest: "project.json", sha256, preflight: true });
        expect(r.structuredContent).toMatchObject({ status: "ok", ready: false, blockers: p.blockers });
      } finally {
        await mcp.close();
      }
      // A full run keeps its decisions and reports the same preflight.
      const full = await reviewProject({ root, runsDir: join(root, "full"), runId: "run", manifest, sha256,
        registry: () => { throw new Error("unexpected registry"); }, cliArgv: ["rewa"] });
      expect(full.preflight).toEqual(p);
      expect(full.contracts.map((c) => c.decision)).toEqual(["incomplete", "incomplete"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);
});