#!/usr/bin/env node
// Stand-in MCP entry for the project-level dry run. It checks the flags the
// shim passes, records its argv in the gate directory and writes one gate
// report when asked. It starts no server and calls no model.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const runsDir = flag("--runs-dir");
if (!args.includes("--approve") || runsDir === undefined) {
  console.error("stub-mcp: --approve and --runs-dir are required");
  process.exit(2);
}
mkdirSync(runsDir, { recursive: true });
appendFileSync(join(runsDir, "mcp-invocations.jsonl"), JSON.stringify({
  argv: args, cwd: process.cwd(), at: new Date().toISOString(),
}) + "\n");
if (args.includes("--emit-report")) {
  const dir = join(runsDir, "session-1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "report.json"), JSON.stringify({
    schema: "rewa.parity-report/1", divergenceCount: 0, divergences: [],
  }, null, 2) + "\n");
}
process.exit(0);
