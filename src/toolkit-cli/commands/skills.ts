// `rewa skills list`: the skills, sub-agents and plugin files of REWA, with
// their version and where setup installed them, read from the setup state.

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { readSetupState } from "../../setup/installer.js";
import { homeOf } from "../../setup/trust.js";
import type { CommandContext, CommandSpec } from "../command.js";

export type SkillKind = "skill" | "sub-agent" | "plugin";

export interface SkillItem {
  kind: SkillKind;
  name: string;
  version: string;
  path: string;
  agent: string;
  state: string;
  problem?: string;
}

function packageVersion(): string {
  const path = fileURLToPath(new URL("../../../package.json", import.meta.url));
  const pkg = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown };
  if (typeof pkg.version !== "string") throw new Error(`no "version" string in ${path}`);
  return pkg.version;
}

/** The REWA item a managed file is, or undefined for a file that is none of the three. */
export function itemOf(file: { path: string; kind: string; agent: string; state: string; label?: string; problem?: string }, version: string): SkillItem | undefined {
  const label = file.label ?? "";
  const match = /^(skill|sub-agent|workflow) (.+)$/.exec(label);
  const kind: SkillKind | undefined =
    match === null ? (file.kind === "text" || file.kind === "config" ? "plugin" : undefined)
      : match[1] === "skill" ? "skill"
      : match[1] === "sub-agent" ? "sub-agent"
      : "plugin";
  if (kind === undefined) return undefined;
  const name = match !== null ? match[2]! : file.kind === "config" ? "MCP server" : basename(file.path);
  return {
    kind,
    name,
    version,
    path: file.path,
    agent: file.agent,
    state: file.state,
    ...(file.problem === undefined ? {} : { problem: file.problem }),
  };
}

const HEADINGS: readonly [SkillKind, string][] = [
  ["skill", "Skills"],
  ["sub-agent", "Sub-agents"],
  ["plugin", "Plugin files"],
];

function listSkills(ctx: CommandContext, json: boolean): number {
  const version = packageVersion();
  const state = readSetupState(homeOf(ctx.env));
  const items = state.files.flatMap((file) => {
    const item = itemOf(file, version);
    return item === undefined ? [] : [item];
  });
  if (json) {
    ctx.io.out(`${JSON.stringify({ version, installed: items.length > 0, items }, null, 2)}\n`);
    return 0;
  }
  for (const problem of state.problems) ctx.io.err(`${ctx.product.cliName} skills: ${problem.path}: ${problem.problem}\n`);
  if (items.length === 0) {
    ctx.io.out("not installed\n");
    return 0;
  }
  const lines: string[] = [`REWA ${version}`];
  for (const [kind, heading] of HEADINGS) {
    const group = items.filter((item) => item.kind === kind);
    if (group.length === 0) continue;
    lines.push("", `${heading}:`);
    const width = Math.max(...group.map((item) => item.name.length));
    for (const item of group) {
      const problem = item.problem === undefined ? "" : `  ${item.problem}`;
      lines.push(`  ${item.name.padEnd(width)}  ${item.version}  ${item.state.padEnd(7)}  ${item.path}  (${item.agent})${problem}`);
    }
  }
  ctx.io.out(`${lines.join("\n")}\n`);
  return 0;
}

export const skillsListCommand: CommandSpec = {
  name: "skills list",
  summary: "list the skills, sub-agents and plugin files of REWA, with their version and where setup installed them",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one JSON document {version, installed, items}.", example: "--json" }],
  examples: ["skills list", "skills list --json"],
  async run(flags, ctx) {
    return listSkills(ctx, flags.json === true);
  },
};
