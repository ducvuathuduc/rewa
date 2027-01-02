// `rewa skills list`: the skills, sub-agents and plugin files of REWA, with
// their version and where setup installed them, read from the setup state.

import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { budgetLines, catalogBudget, type CatalogBudget } from "../../catalog/budget.js";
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

const SHIPPED_SKILLS = fileURLToPath(new URL("../../../skills", import.meta.url));
const SHIPPED_AGENTS = fileURLToPath(new URL("../../../agents", import.meta.url));

function descriptionOf(file: string): string | undefined {
  try {
    const text = readFileSync(file, "utf8");
    const front = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
    if (front === null) return undefined;
    const line = /^description:\s?(.*)$/m.exec(front[1]!);
    const value = line?.[1]?.trim();
    return value === undefined || value === "" ? undefined : value;
  } catch {
    return undefined;
  }
}

/** The description totals of the Skills and Subagents this package ships. */
export function shippedCatalogBudget(): CatalogBudget {
  const skills: string[] = [];
  try {
    for (const entry of readdirSync(SHIPPED_SKILLS, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const description = descriptionOf(join(SHIPPED_SKILLS, entry.name, "SKILL.md"));
      if (description !== undefined) skills.push(description);
    }
  } catch {
    // no shipped skills folder next to this file
  }
  const agents: string[] = [];
  try {
    for (const entry of readdirSync(SHIPPED_AGENTS, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const description = descriptionOf(join(SHIPPED_AGENTS, entry.name));
      if (description !== undefined) agents.push(description);
    }
  } catch {
    // no shipped agents folder next to this file
  }
  return catalogBudget(skills, agents);
}

function listSkills(ctx: CommandContext, json: boolean): number {
  const version = packageVersion();
  const state = readSetupState(homeOf(ctx.env));
  const items = state.files.flatMap((file) => {
    const item = itemOf(file, version);
    return item === undefined ? [] : [item];
  });
  const budget = shippedCatalogBudget();
  if (json) {
    const doc = items.length === 0
      ? { version, installed: false, items }
      : { version, installed: true, items, budget };
    ctx.io.out(`${JSON.stringify(doc, null, 2)}\n`);
    return 0;
  }
  for (const problem of state.problems) ctx.io.err(`${ctx.product.cliName} skills: ${problem.path}: ${problem.problem}\n`);
  if (items.length === 0) {
    ctx.io.out(`${["not installed", ...budgetLines(budget)].join("\n")}\n`);
    return 0;
  }
  const lines: string[] = [`REWA ${version}`, ...budgetLines(budget)];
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
