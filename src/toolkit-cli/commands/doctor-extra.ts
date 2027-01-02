// `rewa doctor tools` and `rewa doctor fix`: the short forms of doctor. `tools`
// lists only what was found, with its path and version. `fix` prints only the
// fix line of each missing tool, and exits 3 while something is missing.

import { DOCTOR_MISSING } from "../../setup/doctor.js";
import type { CommandSpec } from "../command.js";
import { doctorFor } from "./doctor-shared.js";

export interface ToolRow {
  name: string;
  version: string;
  path?: string;
}

export const doctorToolsCommand: CommandSpec = {
  name: "doctor tools",
  summary: "list only the compilers and runtimes found here, with path and version",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.doctor-tools/1 JSON document.", example: "--json" }],
  examples: ["doctor tools", "doctor tools --json"],
  async run(flags, ctx) {
    const report = await doctorFor(ctx);
    // The bundled TypeScript compiler has a row only when something is wrong with it.
    const tools = report.checks
      .filter((c) => c.ok && c.version !== undefined && c.name !== "tsc")
      .map((c): ToolRow => ({ name: c.name, version: c.version!, ...(c.path === undefined ? {} : { path: c.path }) }));
    if (flags.json === true) {
      ctx.io.out(`${JSON.stringify({ schema: "rewa.doctor-tools/1", ok: true, tools }, null, 2)}\n`);
      return 0;
    }
    if (tools.length === 0) {
      ctx.io.out("no tools were found.\n");
      return 0;
    }
    const nameWidth = Math.max(...tools.map((t) => t.name.length));
    const versionWidth = Math.max(...tools.map((t) => t.version.length));
    ctx.io.out(`${tools.map((t) => `${t.name.padEnd(nameWidth)}  ${t.version.padEnd(versionWidth)}${t.path === undefined ? "" : `  ${t.path}`}`.trimEnd()).join("\n")}\n`);
    return 0;
  },
};

export const doctorFixCommand: CommandSpec = {
  name: "doctor fix",
  summary: "print the install or setup step for each missing tool",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.doctor-fix/1 JSON document.", example: "--json" }],
  examples: ["doctor fix", "doctor fix --json"],
  async run(flags, ctx) {
    const report = await doctorFor(ctx);
    const missing = report.checks.filter((c) => !c.ok);
    const code = missing.length === 0 ? 0 : DOCTOR_MISSING;
    if (flags.json === true) {
      const fixes = missing.map((c) => ({ tool: c.name, fix: c.fix ?? c.problem ?? "" }));
      ctx.io.out(`${JSON.stringify({ schema: "rewa.doctor-fix/1", ok: missing.length === 0, fixes }, null, 2)}\n`);
      return code;
    }
    const lines = missing.map((c) => c.fix ?? c.problem ?? c.name).filter((line) => line !== "");
    if (lines.length > 0) ctx.io.out(`${lines.join("\n")}\n`);
    return code;
  },
};
