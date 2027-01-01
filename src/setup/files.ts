// What `rewa setup` gives a coding agent: how to reach the MCP server, the
// Skills, the sub-agents and the workflow. The texts are the generated ones that
// the plugins ship, in the form each client reads.

import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { agentFile } from "../catalog/agent-files.js";
import { type AgentAdapter, agents } from "./catalog.js";
import type { SetupContext, Target } from "./installer.js";
import { mcpLaunch, rewaLaunch } from "./launch.js";

const text = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const SKILLS = {
  "rewa-rewrite": "skills/rewa-rewrite/SKILL.md",
  "rewa-port": "plugins/rewa-port/SKILL.md",
  "rewa-setup": "skills/rewa-setup/SKILL.md",
} as const;
const SUBAGENTS = ["rewa-porter", "rewa-scout", "rewa-reviewer"] as const;

/** `go`: the project whose TypeScript package this client may check without asking each time. */
export interface GoProject {
  root: string;
  digest: string;
}

function skill(name: keyof typeof SKILLS, ctx: SetupContext, client: AgentAdapter | undefined, go: boolean): string {
  const launch = rewaLaunch(ctx.env);
  let body = text(SKILLS[name]).trimEnd();
  // Outside the plugin the workflow has no prefix.
  if (client?.workflows !== undefined) body = body.replace("`rewa:rewrite`", "`rewa-rewrite`");
  if (go && name === "rewa-port") {
    body = body.replace("name: rewa-port", "name: rewa-port\nallowed-tools: mcp__rewa__plan mcp__rewa__gate")
      .replace("# Rewrite with REWA", () => "# Rewrite with REWA\n\n" + text("templates/skills/project-go.md"));
  }
  return body
    + "\n\nIf the rewa command is unavailable, use this executable and arguments as the command prefix. Append the REWA subcommand and its arguments.\n\n"
    + JSON.stringify([launch.command, ...launch.args]) + "\n";
}

/** The workflow for a client without the plugin: its name and its sub-agents have no prefix. */
const workflow = (): string => text("plugins/claude/workflows/rewrite.js").replace("name: 'rewrite'", "name: 'rewa-rewrite'").replace("'rewa:rewa-'", "'rewa-'");

function instructions(ctx: SetupContext): string {
  return "\n<!-- REWA setup start -->\n"
    + skill("rewa-port", ctx, undefined, false).replace(/^---\n[\s\S]*?\n---\n/, "").trim()
    + "\n<!-- REWA setup end -->\n";
}

export function targetsFor(agent: AgentAdapter, ctx: SetupContext, go?: GoProject): Target[] {
  const file = resolve(agent.file(ctx));
  const id = agent.id;
  const scope = agent.scope === "project" ? { projectRoot: ctx.cwd } : {};
  if (agent.format === "instructions") return [{ id, file, ...scope, kind: "text", text: instructions(ctx) }];
  const path = [...(agent.keyPath ?? agent.key?.split(".") ?? []), "rewa"];
  const launch = mcpLaunch(ctx.env);
  if (go !== undefined) launch.args.push("--go-project", go.root, go.digest);
  const targets: Target[] = [{ id, file, ...scope, kind: "config", path, value: agent.server?.(launch) ?? launch, format: agent.format }];
  const add = (label: string, at: string, content: string, owner: Pick<Target, "id" | "sharedBy"> = { id }): void => {
    targets.push({ ...owner, file: resolve(at), kind: "text", text: content, standalone: true, label });
  };
  const folder = agent.skills?.(ctx);
  if (folder !== undefined) {
    const readers = agents.filter((a) => a.skills !== undefined && a.skills(ctx) === folder).map((a) => a.id);
    const owner = readers.length > 1 ? { id: "shared", sharedBy: readers } : { id };
    for (const name of Object.keys(SKILLS) as (keyof typeof SKILLS)[]) add(`skill ${name}`, join(folder, name, "SKILL.md"), skill(name, ctx, agent, go !== undefined), owner);
  }
  if (agent.subagents !== undefined) {
    const { format } = agent.subagents;
    for (const name of SUBAGENTS) add(`sub-agent ${name}`, join(agent.subagents.folder(ctx), name + (format === "codex" ? ".toml" : ".md")), agentFile(format, text(`plugins/claude/agents/${name}.md`)));
  }
  if (agent.workflows !== undefined) add("workflow rewa-rewrite", join(agent.workflows(ctx), "rewa-rewrite.js"), workflow());
  return targets;
}

/** One line per file or folder that changes, with what goes there. */
export function changesOf(targets: readonly Target[], changed: ReadonlySet<string>): string[] {
  const lines = new Map<string, Set<string>>();
  for (const t of targets) {
    if (!changed.has(t.file)) continue;
    const own = t.kind === "text" && t.standalone === true;
    const isSkill = basename(t.file) === "SKILL.md";
    const place = own ? resolve(t.file, isSkill ? "../.." : "..") : t.file;
    const what = t.kind === "config" ? "MCP server" : own ? (t.label ?? "").replace(/^\S+ /, "") : "instructions";
    const kind = own ? (t.label ?? "").split(" ")[0]! : "";
    const key = `${place}\n${kind}`;
    lines.set(key, (lines.get(key) ?? new Set()).add(what));
  }
  const rows = [...lines].map(([key, what]) => {
    const [place, kind] = key.split("\n") as [string, string];
    return [place, `${kind === "" ? "" : `${kind}${what.size === 1 ? "" : "s"} `}${[...what].join(", ")}`] as const;
  });
  const wide = Math.min(60, Math.max(...rows.map(([place]) => place.length)));
  return rows.map(([place, what]) => `${place.padEnd(wide)}  ${what}`);
}
