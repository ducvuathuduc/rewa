// Plugin_Package shells (task 17.2; Requirements 14.1, 14.7, 15.1, 15.2,
// 16.1). Each shell is a plain file under `templates/plugins/<agent>/`,
// rendered with the same `renderTemplate` as the Catalog. The output path is
// the template path relative to that directory, except for files that carry the
// name of the plugin (`NAMED`). Hooks and workflows are the same for every agent
// that runs them, so they have one folder of their own (`SHARED`).

import { type Dirent, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REWA, type Product } from "../product.js";
import { type AgentTarget, CatalogRenderError, DEFAULT_PACKAGE_NAME, renderTemplate } from "./generator.js";

export { DEFAULT_PACKAGE_NAME };

/** Shell templates live under `<templatesDir>/plugins/<agent>/`. */
export const PLUGIN_TEMPLATES_SUBDIR = "plugins";

/** Templates whose output name carries the plugin name. */
const NAMED: Readonly<Record<string, (cli: string) => string>> = {
  "cursor/rules/gate.mdc": (cli) => `rules/${cli}-gate.mdc`,
  "claude/bin/run": (cli) => `bin/${cli}`,
  "claude/bin/run.cmd": (cli) => `bin/${cli}.cmd`,
};

/** Agents with a folder under `templates/plugins/`. */
export type ShellTarget = AgentTarget | "gemini" | "portable";

/** Files copied as bytes, never rendered as text. */
const BINARY = /\.(?:png|ico|jpe?g|gif|webp)$/i;

/** Folders of `templates/` that go into the plugin as they are. */
const SHARED: Readonly<Partial<Record<ShellTarget, readonly string[]>>> = { claude: ["hooks", "workflows"], codex: ["hooks"] };

export interface RenderedShell {
  /** Output path relative to `plugins/<agent>/`, `/`-separated. */
  path: string;
  content: string | Buffer;
  /** Template label, for example `templates/plugins/<agent>/<path>`. */
  template: string;
}

/** The parameter values every shell template may place. */
export function shellParams(product: Product, version: string, packageName: string = DEFAULT_PACKAGE_NAME): Record<string, string> {
  return {
    plugin: product.cliName,
    product: product.displayName,
    cli: product.cliName,
    version,
    npmPackage: packageName,
    mcpServer: product.cliName,
    // A workflow and a Subagent of a plugin are called `<plugin>:<name>`.
    workflowName: "rewrite",
    agentPrefix: `${product.cliName}:${product.cliName}-`,
    rewriteSkill: `${product.cliName}-rewrite`,
    portSkill: `${product.cliName}-port`,
    gateSkill: `${product.cliName}-gate`,
  };
}

/**
 * The one MCP launch every plugin config carries: `npx -y <package>@<exact version> mcp`.
 * The REWA MCP tools need no key, so the entry passes no environment.
 */
export function pluginMcpLaunch(version: string, packageName: string = DEFAULT_PACKAGE_NAME): { command: string; args: string[] } {
  return { command: "npx", args: ["-y", `${packageName}@${version}`, "mcp"] };
}

const outputPath = (agent: ShellTarget, rel: string, product: Product): string => NAMED[`${agent}/${rel}`]?.(product.cliName) ?? rel;

function readDir(absDir: string, template: string): Dirent[] {
  try {
    return readdirSync(absDir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "read error";
    throw new CatalogRenderError(template, "template", `cannot read the template directory (${code})`);
  }
}

function listTemplateFiles(absDir: string, rel: string, template: string): string[] {
  const out: string[] = [];
  for (const entry of readDir(absDir, template)) {
    const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listTemplateFiles(join(absDir, entry.name), childRel, template));
    else out.push(childRel);
  }
  return out;
}

/**
 * Renders every shell file of one agent in memory. Paths are walked including
 * dot files and dot directories and sorted by code-unit order. A `.json`
 * output that does not parse throws `CatalogRenderError`.
 */
export function renderShells(
  agent: ShellTarget,
  opts: { templatesDir: string; product?: Product; version: string; packageName?: string },
): RenderedShell[] {
  const product = opts.product ?? REWA;
  const params = shellParams(product, opts.version, opts.packageName);
  const own = `${PLUGIN_TEMPLATES_SUBDIR}/${agent}`;
  const files = [{ from: own, to: "" }, ...(SHARED[agent] ?? []).map((name) => ({ from: name, to: `${name}/` }))].flatMap(({ from, to }) =>
    listTemplateFiles(join(opts.templatesDir, ...from.split("/")), "", `templates/${from}`).map((name) => ({ source: `${from}/${name}`, rel: `${to}${name}` })),
  );
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return files.map(({ source, rel }) => {
    const template = `templates/${source}`;
    let raw: Buffer;
    try {
      raw = readFileSync(join(opts.templatesDir, ...source.split("/")));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "read error";
      throw new CatalogRenderError(template, "template", `cannot read the template (${code})`);
    }
    if (BINARY.test(rel)) return { path: outputPath(agent, rel, product), content: raw, template };
    const content = renderTemplate(raw.toString("utf8"), params, template).replace(/\n*$/, "\n");
    if (rel.toLowerCase().endsWith(".json")) {
      try {
        JSON.parse(content);
      } catch (err) {
        throw new CatalogRenderError(template, "json", `does not parse as JSON (${(err as Error).message})`);
      }
    }
    return { path: outputPath(agent, rel, product), content, template };
  });
}
