// `plan`: every public function of a source checkout with the declaration its
// port needs (task 20.2; Requirements 2.5, 18.8).
//
// Mirrors the MCP `plan` tool. The pair is looked up first (an unknown pair
// stops before any adapter runs, Requirement 2.5). A signature error is
// printed on that Unit's line, not a stop. The MCP tool answers with the same
// text; `--json` prints the plan as data. No sandbox, no writes, no toolchain
// query, no LLM or SIE call.

import { type PortBrief, portBrief } from "../../port-project/brief.js";
import { type Style, paint } from "../../ui.js";
import type { CommandSpec } from "../command.js";
import { byReason } from "../gate-summary.js";
import { lookupPair, requireListing } from "../shared.js";

export const PLAN_COMMAND = "plan";

/** The plan as text; `next` says what to do after the port is written. */
export function planText(plan: PortBrief, next: string, paint: (style: Style, text: string) => string): string {
  const out = [`${paint("bold", "REWA plan")}  ${plan.pair}  ${plan.units.length} public functions`];
  const undeclared = plan.units.filter((u) => u.undeclared !== undefined);
  if (undeclared.length > 0) {
    out.push("", `${paint("warn", "!")} ${undeclared.length === 1 ? "1 function declares" : `${undeclared.length} functions declare`} no types for ${undeclared.length === 1 ? "its" : "their"} parameters. Run the plan again with --approve: REWA calls ${undeclared.length === 1 ? "it" : "them"} to find out what ${undeclared.length === 1 ? "it takes" : "they take"}.`);
    out.push(...undeclared.map((u) => `  ${u.unit}  ${u.undeclared!.join(", ")}`));
  }
  for (const u of plan.units.filter((u) => u.undeclared === undefined && u.error === undefined)) {
    out.push("", `${paint("bold", u.unit)}`);
    if (u.original !== undefined) out.push(`  original  ${u.original}${u.found === undefined ? "" : `   (${u.found.join(", ")}: no declared type, found by calling the original)`}`);
    if (u.port !== undefined) out.push(...u.port.split("\n").map((line, i) => `  ${i === 0 ? "port    " : "        "}  ${line}`));
  }
  const open = [...plan.units.flatMap((u) => (u.error === undefined ? [] : [{ api: u.unit, reason: u.error }])), ...plan.notChecked];
  if (open.length > 0) out.push("", ...byReason(open).map(([reason, of]) => `${paint("warn", "!")} not checked: ${of.map((n) => n.api).join(", ")}: ${reason}`));
  if (plan.rules.length > 0) out.push("", ...plan.rules.map((r) => `- ${r}`));
  out.push("", `Next: ${next}`);
  return `${out.join("\n")}\n`;
}

export const planCommand: CommandSpec = {
  name: PLAN_COMMAND,
  summary: "list every public function of the original with the declaration its port needs",
  usesLlm: false,
  flags: [
    {
      name: "pair",
      kind: "string",
      value: "<source->target>",
      description: 'The two languages, as `pairs` lists them, e.g. "typescript->go".',
      required: true,
      example: '--pair "typescript->go"',
    },
    {
      name: "repo",
      kind: "dir",
      value: "<dir>",
      description: "Folder of the original; only read. Default: this folder.",
      example: "--repo .",
    },
    { name: "json", kind: "boolean", description: "Print the plan as one JSON document.", example: "--json" },
    { name: "approve", kind: "boolean", description: "Allow the plan to run code of the original: REWA calls functions that declare no types to find out what they take, and loads the files of a C#, PHP or Ruby original to list them." },
  ],
  examples: ['plan --pair "typescript->go"', 'plan --pair "python->rust" --repo lib --json'],
  async run(flags, ctx) {
    const pair = lookupPair(ctx.registry(), flags.pair as string);
    requireListing(pair.source(), flags.approve === true);
    const plan = await portBrief(pair, (flags.repo as string | undefined) ?? ctx.cwd, undefined, flags.approve === true);
    const next = `write the whole port, then run: ${ctx.product.cliName} gate --port-dir <port> --approve`;
    ctx.io.out(flags.json === true ? `${JSON.stringify(plan, null, 1)}\n` : planText(plan, next, paint));
    return 0;
  },
};
