// Catalog_Build (task 17.2; Requirements 14.1, 14.2, 14.3, 14.7, 15.1, 15.2,
// 15.3, 15.5, 16.1, 16.4, 17.6, 17.9, 32.6).
//
// Renders the three Plugin_Packages from one Catalog plus the plugin shells,
// the agent-neutral Skills under `skills/`, the one Skill file `rewa setup`
// installs, the Gemini CLI extension with its Subagents under `agents/` and the
// Docs_Site Skills and agents page.
// Everything is rendered and checked in memory first, so a
// failure writes nothing. `writeCatalogTree` then writes only changed bytes and
// removes files the build no longer produces, but only under the output
// directories (`OUTPUT_DIRS`).

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { REWA, type Product } from "../product.js";
import {
  AGENT_TARGETS,
  type AgentTarget,
  type Catalog,
  CatalogRenderError,
  countsLine,
  generateCatalog,
} from "./generator.js";
import { agentFile } from "./agent-files.js";
import { DEFAULT_PACKAGE_NAME, pluginMcpLaunch, renderShells } from "./plugin-shells.js";
import { GATE_SKILLS, TARGET_SKILL } from "./task-kinds.js";

/** Output directories of the three Plugin_Packages, relative to the repo root. */
export const PLUGIN_DIRS = {
  claude: "plugins/claude",
  codex: "plugins/codex",
  cursor: "plugins/cursor",
} as const;

/** The agent-neutral Skills at the repository root, for `npx skills add <repo>`. */
export const SKILLS_DIR = "skills";

/** The main Skill as one file: what `rewa setup` installs. */
export const SETUP_DIR = `plugins/${REWA.cliName}-${TARGET_SKILL}`;

/** Text of the Gemini CLI extension. Its manifest and its Subagents have to be at the repository root. */
export const GEMINI_DIR = "plugins/gemini";
export const GEMINI_MANIFEST = "gemini-extension.json";
export const GEMINI_AGENTS_DIR = "agents";

/** Every directory the build owns: it writes there and removes files it no longer produces. */
export const OUTPUT_DIRS: readonly string[] = [...Object.values(PLUGIN_DIRS), SETUP_DIR, GEMINI_DIR, GEMINI_AGENTS_DIR, SKILLS_DIR];

/** The Docs_Site Skills and agents page (Requirement 17.6). */
export const DOCS_PAGE = "site/docs-src/skills-and-agents.md";

export interface BuiltFile {
  /** Path relative to the repo root, `/`-separated. */
  path: string;
  content: string;
}

export interface CatalogBuild {
  /** Every output file, sorted by path in code-unit order. */
  files: BuiltFile[];
  skillCount: number;
  agentCount: number;
  countsLine: string;
  /** File count per plugin directory, keyed by `PLUGIN_DIRS` value. */
  perDir: Record<string, number>;
}

/** A file held in memory together with the template that produced it. */
interface DraftFile extends BuiltFile {
  template: string;
}

const ENV_REFERENCE = /^\$\{(env:)?[A-Z][A-Z0-9_]*(:-)?\}$/;

/** True when `value` names an environment variable, never a literal key (Requirement 32.6). */
export function isEnvReference(value: string): boolean {
  return ENV_REFERENCE.test(value);
}

function readPackage(root: string): { name: string; version: string } {
  const file = join(root, "package.json");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "read error";
    throw new CatalogRenderError("package.json", "version", `cannot read the file (${code})`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new CatalogRenderError("package.json", "version", `does not parse as JSON (${(err as Error).message})`);
  }
  const version = (parsed as { version?: unknown } | null)?.version;
  if (typeof version !== "string" || version === "") {
    throw new CatalogRenderError("package.json", "version", "missing or empty");
  }
  const name = (parsed as { name?: unknown } | null)?.name;
  return { name: typeof name === "string" && name !== "" ? name : DEFAULT_PACKAGE_NAME, version };
}

/** One table row per Skill and per Subagent (Requirement 17.6). */
function renderDocsPage(catalog: Catalog, product: Product): string {
  const cli = product.cliName;
  const name = product.displayName;
  const cell = (text: string): string => text.replace(/\|/g, "\\|").replace(/ Viết lại .*| Chuyển code .*/, "");
  const lines: string[] = [
    "---",
    "title: Skills, agents and hooks",
    "summary: What setup adds to your coding agent, how to call each Skill, and how the hooks keep a long rewrite going.",
    "---",
    "",
    "# Skills, agents and hooks",
    "",
    countsLine(catalog),
    "",
    `Your coding agent learns ${name} from these files. \`${cli} setup\` installs \`${cli}-rewrite\`, \`${cli}-port\` and the Subagents. The plugins add \`${cli}-gate\`, and those for Claude Code and Codex add the hooks.`,
    "",
    "## Skills",
    "",
    "A Skill starts by itself when your request matches it. You can also call it by name.",
    "",
    "| Name | What it is for | Claude Code | Codex | Cursor |",
    "| --- | --- | --- | --- | --- |",
    ...catalog.skills.map((s) => `| \`${s.name}\` | ${cell(s.description)} | \`/${cli}:${s.name}\` | \`$${s.name}\` | \`/${s.name}\` |`),
    "",
    "## Subagents",
    "",
    "Each one has a single job and a fresh context, so a large project never has to fit into one conversation.",
    "",
    "| Name | What it does |",
    "| --- | --- |",
    ...catalog.agents.map((a) => `| \`${a.name}\` | ${cell(a.description)} |`),
    "",
    "`rewa setup` installs them for Claude Code, Codex, Cursor, Gemini CLI, Grok Build and OpenCode.".replace("rewa", cli),
    "",
    "## The workflow for Claude Code",
    "",
    `\`/${cli}:rewrite rust\` rewrites the project of the current folder in Rust. It plans the parts, records the original, keeps six writers at work, compares the finished program and asks a reviewer.`,
    "",
    "## Hooks",
    "",
    `The plugins for Claude Code and Codex have three hooks. They only read the progress of an open rewrite, and do nothing in any other project. A hook that checks a port runs only in a project that you allowed with \`${cli} setup --hooks\`. A check builds and runs the code of that project.`,
    "",
    "| Hook | What it does |",
    "| --- | --- |",
    "| Session start | Tells a new or shortened session how far the rewrite is and how to go on. |",
    "| Subagent stop | Sends a writer back once more when its part is neither checked nor blocked. |",
    "| Stop | Keeps the leading agent at work while it can hand out parts and the last round brought progress. |",
  ];
  return `${lines.join("\n")}\n`;
}

function sameNames(kind: "Skill" | "Subagent", left: Catalog, right: Catalog, rightName: string): void {
  const a = kind === "Skill" ? left.skills : left.agents;
  const b = kind === "Skill" ? right.skills : right.agents;
  const names = new Set(b.map((entry) => entry.name));
  for (const entry of a) {
    if (!names.has(entry.name)) {
      throw new CatalogRenderError(entry.template, "name", `the ${kind} "${entry.name}" is missing from the ${rightName} plugin`);
    }
  }
  const back = new Set(a.map((entry) => entry.name));
  for (const entry of b) {
    if (!back.has(entry.name)) {
      throw new CatalogRenderError(entry.template, "name", `the ${kind} "${entry.name}" is missing from the claude plugin`);
    }
  }
  if (a.length !== b.length) {
    throw new CatalogRenderError(
      a[0]?.template ?? "templates",
      "count",
      `the claude plugin has ${a.length} ${kind}s and the ${rightName} plugin has ${b.length}`,
    );
  }
}

function parseJsonObject(file: DraftFile, parameter: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(file.content);
  } catch (err) {
    throw new CatalogRenderError(file.template, parameter, `does not parse as JSON (${(err as Error).message})`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new CatalogRenderError(file.template, parameter, "must be a JSON object");
  }
  return value as Record<string, unknown>;
}

/** The server entries of a config, asserting that there is exactly one. */
function serversOf(manifest: Record<string, unknown>, file: DraftFile): Record<string, Record<string, unknown>> {
  const value = manifest.mcpServers;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new CatalogRenderError(file.template, "mcpServers", "must be an object of server entries");
  }
  const entries = value as Record<string, unknown>;
  const names = Object.keys(entries);
  if (names.length !== 1) {
    throw new CatalogRenderError(file.template, "mcpServers", `must define exactly one server, found ${names.length}`);
  }
  const out: Record<string, Record<string, unknown>> = {};
  for (const name of names) {
    const entry = entries[name];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw new CatalogRenderError(file.template, `mcpServers.${name}`, "must be an object");
    }
    out[name] = entry as Record<string, unknown>;
  }
  return out;
}

/**
 * A server is named after the product and starts the MCP_Server with exactly
 * `npx -y <package>@<exact version> mcp`. The REWA MCP tools need no key, so
 * any `env` or `env_vars` entry fails the build.
 */
function checkServer(
  file: DraftFile,
  name: string,
  entry: Record<string, unknown>,
  launch: { command: string; args: string[] },
  serverName: string,
): void {
  const where = `mcpServers.${name}`;
  if (name !== serverName) {
    throw new CatalogRenderError(file.template, "mcpServers", `the server key must be "${serverName}"`);
  }
  const command = entry.command;
  if (typeof command !== "string" || command !== launch.command) {
    throw new CatalogRenderError(file.template, `${where}.command`, `must be "${launch.command}"`);
  }
  const args = entry.args;
  if (!Array.isArray(args) || args.length !== launch.args.length || args.some((arg, i) => arg !== launch.args[i])) {
    throw new CatalogRenderError(file.template, `${where}.args`, `must be ${JSON.stringify(launch.args)}`);
  }
  if (entry.env !== undefined || entry.env_vars !== undefined) {
    throw new CatalogRenderError(file.template, `${where}.env`, "must not pass environment variables; the MCP tools need no key");
  }
}

function localNames(): string[] {
  const values: string[] = [];
  try {
    values.push(userInfo().username);
  } catch {
    // no user name available
  }
  try {
    values.push(hostname());
  } catch {
    // no host name available
  }
  return values.filter((value) => value.length >= 3);
}

/** Deterministic output checks (Requirement 17.4): LF, one final newline, no local path. */
function checkDraft(file: DraftFile, forbidden: readonly string[]): void {
  if (file.content.includes("\r")) {
    throw new CatalogRenderError(file.template, "output", "contains a CR byte");
  }
  if (!file.content.endsWith("\n") || file.content.endsWith("\n\n")) {
    throw new CatalogRenderError(file.template, "output", "must end with exactly one newline");
  }
  if (/[A-Za-z]:\\|\/(?:Users|home)\//.test(file.content)) {
    throw new CatalogRenderError(file.template, "output", "holds an absolute path");
  }
  const lower = file.content.toLowerCase();
  for (const value of forbidden) {
    if (lower.includes(value.toLowerCase())) {
      throw new CatalogRenderError(file.template, "output", "holds a local path, user name or machine name");
    }
  }
}

/**
 * Renders the whole output tree in memory. Throws `CatalogRenderError` before
 * any file is written when a render, a name set or a manifest check fails.
 */
export function buildCatalogTree(opts: { root: string; product?: Product; version?: string; packageName?: string }): CatalogBuild {
  const root = resolve(opts.root);
  const product = opts.product ?? REWA;
  const pkg = opts.version !== undefined && opts.packageName !== undefined
    ? { name: opts.packageName, version: opts.version }
    : readPackage(root);
  const version = opts.version ?? pkg.version;
  const packageName = opts.packageName ?? pkg.name;
  const templatesDir = join(root, "templates");
  const launch = pluginMcpLaunch(version, packageName);

  const catalogs = {} as Record<AgentTarget, Catalog>;
  const shells = {} as Record<AgentTarget, ReturnType<typeof renderShells>>;
  for (const agent of AGENT_TARGETS) {
    catalogs[agent] = generateCatalog({ templatesDir, agent, product, packageName });
    shells[agent] = renderShells(agent, { templatesDir, product, version, packageName });
  }
  const standalone = generateCatalog({ templatesDir, agent: "skills", product, packageName });
  const single = generateCatalog({ templatesDir, agent: "setup", product, packageName, skills: GATE_SKILLS.filter((s) => s.slug === TARGET_SKILL) }).skills[0]!;

  sameNames("Skill", catalogs.claude, catalogs.codex, "codex");
  sameNames("Skill", catalogs.claude, catalogs.cursor, "cursor");
  sameNames("Subagent", catalogs.claude, catalogs.cursor, "cursor");

  const drafts: DraftFile[] = [];
  for (const agent of AGENT_TARGETS) {
    const dir = PLUGIN_DIRS[agent];
    for (const shell of shells[agent]) drafts.push({ path: `${dir}/${shell.path}`, content: shell.content, template: shell.template });
    for (const entry of catalogs[agent].skills) drafts.push({ path: `${dir}/${entry.path}`, content: entry.content, template: entry.template });
    for (const entry of catalogs[agent].references) drafts.push({ path: `${dir}/${entry.path}`, content: entry.content, template: entry.template });
    if (agent !== "codex") {
      for (const entry of catalogs[agent].agents) drafts.push({ path: `${dir}/${entry.path}`, content: entry.content, template: entry.template });
    }
  }

  for (const entry of [...standalone.skills, ...standalone.references]) {
    drafts.push({ path: entry.path, content: entry.content, template: entry.template });
  }
  drafts.push({ path: `plugins/${single.name}/SKILL.md`, content: single.content, template: single.template });
  for (const shell of renderShells("gemini", { templatesDir, product, version, packageName })) {
    drafts.push({ path: shell.path === GEMINI_MANIFEST ? shell.path : `${GEMINI_DIR}/${shell.path}`, content: shell.content, template: shell.template });
  }
  for (const entry of standalone.agents) {
    drafts.push({ path: `${GEMINI_AGENTS_DIR}/${entry.name}.md`, content: agentFile("gemini", entry.content), template: entry.template });
  }

  const byPath = new Map<string, DraftFile>();
  for (const draft of drafts) {
    const seen = byPath.get(draft.path);
    if (seen) {
      throw new CatalogRenderError(draft.template, "path", `the output path ${draft.path} is also produced by ${seen.template}`);
    }
    byPath.set(draft.path, draft);
  }

  const claudeMd = byPath.get(`${PLUGIN_DIRS.claude}/CLAUDE.md`);
  if (claudeMd) {
    throw new CatalogRenderError(claudeMd.template, "path", "the Claude Code plugin must not contain a CLAUDE.md");
  }

  const codexManifestFile = byPath.get(`${PLUGIN_DIRS.codex}/.codex-plugin/plugin.json`);
  if (!codexManifestFile) {
    throw new CatalogRenderError("templates/plugins/codex/.codex-plugin/plugin.json", "manifest", "the Codex plugin manifest is missing");
  }
  const codexManifest = parseJsonObject(codexManifestFile, "manifest");
  if (codexManifest.skills !== "./skills/") {
    throw new CatalogRenderError(codexManifestFile.template, "skills", 'must be "./skills/"');
  }
  if (codexManifest.mcpServers !== "./.mcp.json") {
    throw new CatalogRenderError(codexManifestFile.template, "mcpServers", 'must be "./.mcp.json"');
  }
  if (!drafts.some((draft) => draft.path.startsWith(`${PLUGIN_DIRS.codex}/skills/`))) {
    throw new CatalogRenderError(codexManifestFile.template, "skills", 'the target "./skills/" holds no Skill');
  }
  const codexMcpFile = byPath.get(`${PLUGIN_DIRS.codex}/.mcp.json`);
  if (!codexMcpFile) {
    throw new CatalogRenderError(codexManifestFile.template, "mcpServers", 'the target "./.mcp.json" does not exist');
  }
  // openai/codex#39895: a root plugin.json makes Codex load the plugin through
  // the Agent Plugins loader, which ignores `hooks` and silently drops every
  // hook. The Codex plugin therefore ships only .codex-plugin/plugin.json.
  if (codexManifest.hooks !== "./hooks/hooks.json" || !byPath.has(`${PLUGIN_DIRS.codex}/hooks/hooks.json`)) {
    throw new CatalogRenderError(codexManifestFile.template, "hooks", 'must be "./hooks/hooks.json" and the file must exist');
  }
  if (byPath.has(`${PLUGIN_DIRS.codex}/plugin.json`)) {
    throw new CatalogRenderError(codexManifestFile.template, "manifest", "a root plugin.json disables the Codex plugin hooks (openai/codex#39895)");
  }

  const claudeManifestFile = byPath.get(`${PLUGIN_DIRS.claude}/.claude-plugin/plugin.json`);
  if (!claudeManifestFile) {
    throw new CatalogRenderError("templates/plugins/claude/.claude-plugin/plugin.json", "manifest", "the Claude Code plugin manifest is missing");
  }
  for (const [name, entry] of Object.entries(serversOf(parseJsonObject(claudeManifestFile, "manifest"), claudeManifestFile))) {
    checkServer(claudeManifestFile, name, entry, launch, product.cliName);
  }
  for (const [name, entry] of Object.entries(serversOf(parseJsonObject(codexMcpFile, "mcpServers"), codexMcpFile))) {
    checkServer(codexMcpFile, name, entry, launch, product.cliName);
  }
  const cursorMcpFile = byPath.get(`${PLUGIN_DIRS.cursor}/mcp.json`);
  if (!cursorMcpFile) {
    throw new CatalogRenderError("templates/plugins/cursor/mcp.json", "mcpServers", "the Cursor MCP config is missing");
  }
  for (const [name, entry] of Object.entries(serversOf(parseJsonObject(cursorMcpFile, "mcpServers"), cursorMcpFile))) {
    checkServer(cursorMcpFile, name, entry, launch, product.cliName);
  }

  const geminiFile = byPath.get(GEMINI_MANIFEST);
  if (!geminiFile) {
    throw new CatalogRenderError(`templates/plugins/gemini/${GEMINI_MANIFEST}`, "manifest", "the Gemini CLI manifest is missing");
  }
  const gemini = parseJsonObject(geminiFile, "manifest");
  for (const [name, entry] of Object.entries(serversOf(gemini, geminiFile))) {
    checkServer(geminiFile, name, entry, launch, product.cliName);
  }
  if (typeof gemini.contextFileName !== "string" || !byPath.has(gemini.contextFileName)) {
    throw new CatalogRenderError(geminiFile.template, "contextFileName", "must name a generated file");
  }

  const docs: DraftFile = { path: DOCS_PAGE, content: renderDocsPage(catalogs.claude, product), template: DOCS_PAGE };
  const all = [...drafts, docs];
  const forbidden = [root, ...localNames()].filter((value) => value.length >= 3);
  for (const file of all) checkDraft(file, forbidden);

  const files: BuiltFile[] = all
    .map((file) => ({ path: file.path, content: file.content }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const perDir: Record<string, number> = {};
  for (const dir of Object.values(PLUGIN_DIRS)) perDir[dir] = 0;
  for (const file of files) {
    for (const dir of Object.values(PLUGIN_DIRS)) {
      if (file.path.startsWith(`${dir}/`)) perDir[dir] = (perDir[dir] ?? 0) + 1;
    }
  }

  return {
    files,
    skillCount: catalogs.claude.skills.length,
    agentCount: catalogs.claude.agents.length,
    countsLine: countsLine(catalogs.claude),
    perDir,
  };
}

function listFilesUnder(absDir: string, rel: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listFilesUnder(join(absDir, entry.name), childRel));
    else out.push(childRel);
  }
  return out;
}

function pruneEmptyDirs(absDir: string): void {
  for (const entry of readdirSync(absDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const child = join(absDir, entry.name);
    pruneEmptyDirs(child);
    if (readdirSync(child).length === 0) rmSync(child, { recursive: true, force: true });
  }
}

/**
 * Writes the tree under `root`. Call only after `buildCatalogTree` returned.
 * Writes a file only when its bytes differ, deletes files the build does not
 * produce under the output directories, and removes empty directories.
 */
export function writeCatalogTree(
  root: string,
  build: CatalogBuild,
): { written: string[]; removed: string[]; unchanged: number } {
  const rootDir = resolve(root);
  const written: string[] = [];
  const removed: string[] = [];
  let unchanged = 0;

  for (const file of build.files) {
    const abs = join(rootDir, ...file.path.split("/"));
    if (existsSync(abs) && readFileSync(abs, "utf8") === file.content) {
      unchanged++;
      continue;
    }
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, file.content, "utf8");
    written.push(file.path);
  }

  const produced = new Set(build.files.map((file) => file.path));
  for (const dir of OUTPUT_DIRS) {
    const absDir = join(rootDir, ...dir.split("/"));
    if (!existsSync(absDir)) continue;
    for (const rel of listFilesUnder(absDir, "")) {
      const path = `${dir}/${rel}`;
      if (produced.has(path)) continue;
      rmSync(join(absDir, ...rel.split("/")));
      removed.push(path);
    }
    pruneEmptyDirs(absDir);
  }

  return { written: written.sort(), removed: removed.sort(), unchanged };
}
