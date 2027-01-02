// `rewa setup status` and `rewa setup verify`: read the setup state without
// changing anything. `status` prints the same data as `setup --list`; `verify`
// compares every managed file with the digest that setup recorded.

import { setupCommand } from "../../setup/commands.js";
import { readSetupState } from "../../setup/installer.js";
import { homeOf } from "../../setup/trust.js";
import type { CommandSpec } from "../command.js";

export const setupStatusCommand: CommandSpec = {
  name: "setup status",
  summary: "show which agents REWA found and which files it manages, changing nothing",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one JSON object {agents, files, trustedProjects, runtime}.", example: "--json" }],
  examples: ["setup status", "setup status --json"],
  async run(flags, ctx) {
    return setupCommand.run({ list: true, ...(flags.json === true ? { json: true } : {}) }, ctx);
  },
};

export const setupVerifyCommand: CommandSpec = {
  name: "setup verify",
  summary: "check that every file REWA installed is still the one it wrote",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.setup-verify/1 JSON document.", example: "--json" }],
  examples: ["setup verify", "setup verify --json"],
  async run(flags, ctx) {
    const state = readSetupState(homeOf(ctx.env));
    const bad = state.files.some((file) => file.state !== "ok") || state.problems.length > 0;
    if (flags.json === true) {
      ctx.io.out(`${JSON.stringify({ schema: "rewa.setup-verify/1", ok: !bad, files: state.files, problems: state.problems }, null, 2)}\n`);
      return bad ? 1 : 0;
    }
    const lines: string[] = [];
    for (const file of state.files) {
      const problem = file.problem === undefined ? "" : `  ${file.problem}`;
      lines.push(`${file.state.padEnd(7)}  ${file.kind.padEnd(6)}  ${file.path}  (${file.agent})${problem}`);
    }
    for (const problem of state.problems) lines.push(`! ${problem.path}: ${problem.problem}`);
    if (lines.length === 0) lines.push("nothing is installed here.");
    ctx.io.out(`${lines.join("\n")}\n`);
    return bad ? 1 : 0;
  },
};
