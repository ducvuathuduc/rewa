import type { CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";
import { reviewProject } from "../../rewa/project.js";
import { preflightProject } from "../../rewa/preflight.js";
import { projectJUnit } from "../../rewa/junit.js";
import { projectSarif, writeCiFiles } from "../../rewa/sarif.js";
import { rewaRunId, rewaRunsDir } from "./check.js";

export const projectCommand: CommandSpec = {
  name: "project",
  summary: "check every owner-pinned contract and independently rerun passes",
  usesLlm: false,
  flags: [
    { name: "manifest", kind: "file", value: "<file>", description: "Owner-reviewed rewa.project/1 file.", required: true, example: "--manifest project.json" },
    { name: "sha256", kind: "string", value: "<digest>", description: "Trusted SHA-256 of the exact manifest bytes.", required: true, example: "--sha256 <digest>" },
    { name: "runs-dir", kind: "path", value: "<dir>", description: "Parent for check and verification evidence.", example: "--runs-dir runs" },
    { name: "json", kind: "boolean", description: "Print one rewa.review/1 JSON document." },
    { name: "preflight", kind: "boolean", description: "Check contracts, oracles, entries, candidates and source checkouts without running any code. Exit 0 ready, 3 blocked." },
    { name: "junit", kind: "path", value: "<file>", description: "Also write JUnit XML of the result here. Never changes the exit code.", example: "--junit rewa.junit.xml" },
    { name: "sarif", kind: "path", value: "<file>", description: "Also write SARIF 2.1.0 of the result here. Never changes the exit code.", example: "--sarif rewa.sarif" },
  ],
  examples: ["project --manifest project.json --sha256 <digest> --preflight", "project --manifest project.json --sha256 <digest>"],
  async run(flags, ctx) {
    const { io } = ctx;
    try {
      if (flags.preflight) {
        const p = preflightProject({ root: ctx.cwd, manifest: flags.manifest as string, sha256: flags.sha256 as string });
        if (flags.json) io.out(JSON.stringify({ schema: "rewa.preflight/1", ...p }, null, 2) + "\n");
        else {
          io.out("REWA  /  PREFLIGHT  /  " + (p.ready ? "READY" : p.blockers.length + (p.blockers.length === 1 ? " blocker" : " blockers")) + "\n");
          for (const b of p.blockers)
            io.out("  " + b.code + "  " + b.contract + (b.obligation ? " " + b.obligation : "") + (b.entry ? " " + b.entry : "") + "\n    " + b.detail + "\n");
        }
        return p.ready ? 0 : 3;
      }
      const r = await reviewProject({
        root: ctx.cwd, manifest: flags.manifest as string, sha256: flags.sha256 as string,
        runsDir: rewaRunsDir(flags, ctx), runId: rewaRunId(ctx, "project"),
        registry: ctx.registry, cliArgv: [process.execPath, process.argv[1]],
        log: line => io.err(line + "\n"),
      });
      writeCiFiles({
        junit: flags.junit as string | undefined, sarif: flags.sarif as string | undefined, cwd: ctx.cwd,
        suites: () => projectJUnit(r), findings: () => projectSarif(r), warn: (line) => io.err(line + "\n"),
      });
      if (flags.json) io.out(JSON.stringify(r, null, 2) + "\n");
      else {
        const count = r.contracts.length;
        io.out("REWA  /  " + r.decision.toUpperCase() + "  /  " + count + (count === 1 ? " contract" : " contracts") + "\n");
        if (!r.contracts.length) io.out("  The owner has not pinned any contracts.\n");
        for (const row of r.contracts) {
          io.out("  " + row.decision.toUpperCase() + "  " + row.contract + "\n    " + row.reason + "\n");
          if (row.witness) {
            const { input, expected, actual } = row.witness;
            io.out("    input " + JSON.stringify(input) + "\n    expected " + JSON.stringify(expected) + "\n    actual " + JSON.stringify(actual) + "\n");
            io.out("    replay argv " + JSON.stringify(row.replay) + "\n");
          }
        }
        io.out("  Evidence  " + r.report + "\n");
      }
      return r.exitCode;
    } catch (e) {
      throw new CliStop(2, e instanceof Error ? e.message : String(e));
    }
  },
};
