// MCP web_check: the same decision and first witness as the CLI web check on
// the to-do web fixture; needs the --approve start option; list_pairs names
// the web pairs in a separate webPairs field and leaves pairs as it was.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTwinportMcp } from "../../src/mcp/server.js";
import { recordWeb } from "../../src/rewa/web/record.js";
import { webProject } from "../helpers/web-fixture.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const CLI = join(ROOT, "src", "rewa-cli.ts");

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "rewa-mcp-web-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe.sequential("MCP web_check against the CLI", () => {
  it("refuses web_check without the --approve start option and writes nothing", async () => {
    const runs = join(root, "mcp-unapproved");
    const mcp = createTwinportMcp({ approved: false, cwd: root, runsDir: runs, keyValues: [], log: () => {} });
    try {
      const r = await mcp.handleCall("web_check", { config: join(root, "rewa.web.json") });
      expect(r.isError).toBe(true);
      expect(r.structuredContent).toMatchObject({ status: "approval required", ruleId: "G-GATE-7" });
      expect(existsSync(join(runs, "rewa-web"))).toBe(false);
    } finally {
      await mcp.close();
    }
  });

  it("gives the CLI's web check decision and first witness for a wrong and a correct port", async () => {
    const p = await webProject(join(root, "todo"), "source", "wrong-count");
    const good = join(p.dir, "rewa.good.json");
    const cfg = JSON.parse(readFileSync(p.config, "utf8")) as { candidate: { serve: { run: string[]; bind: string[] } } };
    writeFileSync(good, JSON.stringify({ ...cfg, candidate: { serve: { ...cfg.candidate.serve, run: cfg.candidate.serve.run.map((w) => (w === "wrong-count" ? "good" : w)), bind: ["good"] } } }));
    const rec = await recordWeb({ configPath: p.config });
    expect(rec.exitCode, JSON.stringify(rec)).toBe(0);

    const c = spawnSync(process.execPath, ["--import", TSX, CLI, "web", "check", "--config", p.config, "--runs-dir", join(root, "cli-web"), "--json"], { cwd: root, encoding: "utf8", timeout: 170_000 });
    expect(c.status, c.stderr).toBe(1);
    const body = JSON.parse(c.stdout) as { decision: string; flows: { status: string; differences: { witness: string }[] }[] };
    expect(body.decision).toBe("failed");
    const firstCli = body.flows.find((f) => f.status === "failed")?.differences[0]?.witness;
    expect(firstCli).toBeTypeOf("string");

    const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir: join(root, "mcp-web"), keyValues: [], log: () => {} });
    try {
      const wrong = (await mcp.handleCall("web_check", { config: p.config })).structuredContent as Record<string, unknown>;
      expect(wrong, JSON.stringify(wrong).slice(0, 1500)).toMatchObject({ status: "ok", tool: "web_check", decision: "failed", exitCode: 1, flows: 2 });
      expect((wrong.witnesses as { witness: string }[])[0].witness).toBe(firstCli);
      expect(typeof wrong.receipt).toBe("string");

      const pass = (await mcp.handleCall("web_check", { config: good })).structuredContent as Record<string, unknown>;
      expect(pass, JSON.stringify(pass).slice(0, 1500)).toMatchObject({ status: "ok", tool: "web_check", decision: "passed", exitCode: 0, flows: 2, passed: 2, witnessCount: 0 });
      expect(typeof pass.receipt).toBe("string");
      expect(existsSync(pass.receipt as string)).toBe(true);

      const outside = await mcp.handleCall("web_check", { config: join(tmpdir(), "rewa.web.json") });
      expect(outside.structuredContent).toMatchObject({ status: "denied", ruleId: "MCP-GATE-PATH" });
    } finally {
      await mcp.close();
    }
  }, 300_000);

  it("lists the react->solid web pair in webPairs and leaves pairs without it", async () => {
    const mcp = createTwinportMcp({ approved: false, cwd: root, runsDir: join(root, "mcp-pairs"), keyValues: [], log: () => {} });
    try {
      const r = (await mcp.handleCall("list_pairs", {})).structuredContent as { status: string; pairs: { pair: string; toolchains: { name: string }[] }[]; webPairs: unknown[] };
      expect(r.status).toBe("ok");
      expect(r.webPairs).toEqual([
        { pair: "react->solid", source: "React with react-dom", target: "SolidJS 2", status: "experimental", verified: false, note: "checked in a browser by rewa web; one application ported so far", tool: "web_check" },
      ]);
      expect(r.pairs.length).toBeGreaterThan(0);
      expect(r.pairs.map((p) => p.pair)).not.toContain("react->solid");
      for (const p of r.pairs) expect(p.toolchains.length).toBeGreaterThan(0);
    } finally {
      await mcp.close();
    }
  });
});
