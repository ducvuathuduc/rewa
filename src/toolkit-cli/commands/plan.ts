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
import { lookupPair, requireListing } from "../shared.js";

export const PLAN_COMMAND = "plan";

/** The plan as text; `next` says what to do after the port is written. */
export function planText(plan: PortBrief, next: string, paint: (style: Style, text: string) => string): string {
  const out = [`${paint("bold", "REWA plan")}  ${plan.pair}  ${plan.units.length} public functions`];
  for (const u of plan.units) {
    out.push("", `${paint("bold", u.unit)}`);
    if (u.original !== undefined) out.push(`  original  ${u.original}`);
    if (u.port !== undefined) out.push(...u.port.split("\n").map((line, i) => `  ${i === 0 ? "port    " : "        "}  ${line}`));
    if (u.error !== undefined) out.push(`  ${paint("warn", "!")} not checked: ${u.error}`);
  }
  if (plan.notChecked.length > 0) out.push("", ...plan.notChecked.map((n) => `${paint("warn", "!")} ${n.api}  not checked: ${n.reason}`));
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
      description: 'Language_Pair, as `pairs` lists it, e.g. "typescript->go".',
      required: true,
      example: '--pair "typescript->go"',
    },
    {
      name: "repo",
      kind: "dir",
      value: "<dir>",
      description: "Source checkout root; only read. Default: the current directory.",
      example: "--repo .",
    },
    { name: "json", kind: "boolean", description: "Print the plan as one JSON document.", example: "--json" },
    { name: "approve", kind: "boolean", description: "Allow the plan of a C#, PHP or Ruby original: its files are loaded to list the functions, which runs code in them." },
  ],
  examples: ['plan --pair "typescript->go"', 'plan --pair "python->rust" --repo lib --json'],
  async run(flags, ctx) {
    const pair = lookupPair(ctx.registry(), flags.pair as string);
    requireListing(pair.source(), flags.approve === true);
    const plan = await portBrief(pair, (flags.repo as string | undefined) ?? ctx.cwd);
    const next = `write the whole port, then run: ${ctx.product.cliName} gate --port-dir <port> --approve`;
    ctx.io.out(flags.json === true ? `${JSON.stringify(plan, null, 1)}\n` : planText(plan, next, paint));
    return 0;
  },
};
