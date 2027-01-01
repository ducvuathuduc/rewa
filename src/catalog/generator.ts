// Catalog_Generator (Requirement 14.5, 14.6, 17.1, 17.2, 17.4, 17.7, 17.8,
// 17.9, 23.3).
//
// Renders the Catalog from `templates/skills/**/*.md.tmpl`, `templates/agents/*.md.tmpl`
// and the adapter registry: the Skills with their reference pages, one page per
// target language under the main Skill, and one Subagent per role.
//
// Determinism (Requirement 17.4): the render reads only the templates, the
// registry and the Product constant. It adds no timestamp, path, user name or
// machine name, sorts nothing by locale, and writes LF line endings.
//
// Failure (Requirement 17.9): every file is rendered in memory first. A
// template that names a parameter with no value, or that fails to render,
// throws `CatalogRenderError` naming the template and the parameter before any
// file is written, so committed files stay unchanged.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REWA, type Product } from "../product.js";
import type { AdapterPair } from "../adapters/types.js";
import { type CatalogTarget, catalogPairs, catalogTargets } from "./targets.js";
import { GATE_SKILLS, ROLES, TARGET_SKILL, TARGET_TEMPLATE, type GateSkill, type Role } from "./task-kinds.js";

/** Coding agents the Catalog renders for. */
export type AgentTarget = "claude" | "codex" | "cursor";
export const AGENT_TARGETS: readonly AgentTarget[] = ["claude", "codex", "cursor"];
/**
 * A plugin; `skills`: the agent-neutral copy at the repository root for
 * `npx skills add`; or `setup`: the single file `rewa setup` installs, which
 * has no reference pages next to it.
 */
export type RenderTarget = AgentTarget | "skills" | "setup";

/** The npm package plugins and Skills launch with `npx -y <package>@<version>`. */
export const DEFAULT_PACKAGE_NAME = "rewa-agents";
/** agentskills.io limits. */
export const MAX_COMPATIBILITY = 500;
export const MAX_BODY_LINES = 500;

/** Name rule of Requirement 17.8. */
export const NAME_PATTERN = /^[a-z0-9-]{1,64}$/;
export const MAX_DESCRIPTION = 1024;

/** `templates/` at the repository root, from `src/catalog` or `dist/catalog`. */
export const DEFAULT_TEMPLATES_DIR: string = fileURLToPath(new URL("../../templates", import.meta.url));

/** A render failure. `template` is relative to the templates root's parent, e.g. `templates/skills/port.md.tmpl`. */
export class CatalogRenderError extends Error {
  constructor(
    readonly template: string,
    readonly parameter: string,
    readonly reason: string,
  ) {
    super(`${template}: parameter "${parameter}": ${reason}`);
    this.name = "CatalogRenderError";
  }
}

export interface CatalogEntry {
  readonly kind: "skill" | "agent";
  readonly name: string;
  readonly description: string;
  /** Gate Skill title for a Skill, role title for a Subagent. */
  readonly title: string;
  readonly template: string;
  readonly editsFiles: boolean;
  /** Output path, relative and `/`-separated: `skills/<name>/SKILL.md` or `agents/<name>.md`. */
  readonly path: string;
  readonly content: string;
}

/** A page next to a Skill: `skills/<name>/references/<page>.md`. */
export interface CatalogReference {
  /** Target language id or page name. */
  readonly page: string;
  readonly template: string;
  readonly path: string;
  readonly content: string;
}

export interface Catalog {
  readonly agent: RenderTarget;
  readonly skills: readonly CatalogEntry[];
  readonly references: readonly CatalogReference[];
  readonly agents: readonly CatalogEntry[];
}

export interface GenerateOptions {
  readonly templatesDir?: string;
  /** Pairs the texts name and whose targets get a page. Default: every registered pair that is not experimental. */
  readonly pairs?: readonly AdapterPair[];
  readonly product?: Product;
  readonly agent?: RenderTarget;
  readonly skills?: readonly GateSkill[];
  readonly roles?: readonly Role[];
  readonly packageName?: string;
  /** Version pinned in the Skill texts. Default: the version in the package.json next to the templates. */
  readonly version?: string;
}

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

/** Replace every `{{key}}`. A key with no value, or an empty value, throws. `\\{\\{id\\}\\}` stands for the text `{{id}}`. */
export function renderTemplate(text: string, params: Readonly<Record<string, string>>, template: string): string {
  const out = normalizeEol(text).replace(PLACEHOLDER, (_m, key: string) => {
    const value = Object.prototype.hasOwnProperty.call(params, key) ? params[key] : undefined;
    if (value === undefined || value === "") {
      throw new CatalogRenderError(template, key, "no value for this render");
    }
    return value;
  });
  const stray = /\{\{|\}\}/.exec(out);
  if (stray) {
    const line = out.slice(0, stray.index).split("\n").length;
    throw new CatalogRenderError(template, stray[0], `malformed placeholder on line ${line}`);
  }
  return out.replaceAll("\\{\\{", "{{").replaceAll("\\}\\}", "}}");
}

function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Text that ends with exactly one LF. */
function finalNewline(text: string): string {
  return text.replace(/\n*$/, "\n");
}

/** The gate rule every file-editing Skill carries (Requirement 14.6, 17.7). */
export const GATE_RULE_TEMPLATE = [
  'Call a port correct only after the gate prints PASSED. A pass is strong evidence, not a proof, and "not checked" is not a pass.',
  "Never change the original's code, the recorded cases or a report to get a pass. Never add a branch for one listed input.",
].join("\n");

/** The last lines of the main Skill: which page or help text holds the rest. */
const DETAILS = {
  pages:
    "Read one page when you need it: `references/<target>.md` (rules and traps of that language), `references/apps.md` (command-line programs), `references/servers.md` (web servers), `references/web.md` (web apps). A receipt that another person can replay: the `{{gateSkill}}` Skill.",
  help: "A command-line program: `{{cli}} app replay --help`. A web server: `{{cli}} http check --help`. A web app: `{{cli}} web check --help`. A Node.js upgrade: `{{cli}} upgrade --help`.",
};

function readTemplate(templatesDir: string, sub: "skills" | "skills/references" | "agents", file: string): { text: string; label: string } {
  const label = `templates/${sub}/${file}`;
  try {
    return { text: readFileSync(join(templatesDir, ...sub.split("/"), file), "utf8"), label };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "read error";
    throw new CatalogRenderError(label, "template", `cannot read the template (${code})`);
  }
}

interface Frontmatter {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
}

function parseFrontmatter(content: string, template: string): Frontmatter {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(content);
  if (!m) throw new CatalogRenderError(template, "frontmatter", "the file must start with a `---` frontmatter block");
  const fields: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([a-z-]+):\s?(.*)$/.exec(line);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  for (const key of ["name", "description"] as const) {
    if (!fields[key]) throw new CatalogRenderError(template, key, "missing from the frontmatter");
  }
  return { name: fields.name, description: fields.description, license: fields.license, compatibility: fields.compatibility };
}

/** agentskills.io rules a Skill adds to the shared name and description rules. */
function checkSkill(fm: Frontmatter, content: string, template: string): void {
  if (fm.name.startsWith("-") || fm.name.endsWith("-") || fm.name.includes("--")) {
    throw new CatalogRenderError(template, "name", `"${fm.name}" must not start or end with a hyphen or hold two in a row`);
  }
  if (fm.license !== "MIT") throw new CatalogRenderError(template, "license", "a Skill must declare license: MIT");
  const compatibility = fm.compatibility ?? "";
  if (compatibility.length < 1 || compatibility.length > MAX_COMPATIBILITY) {
    throw new CatalogRenderError(template, "compatibility", `length ${compatibility.length} is outside 1 to ${MAX_COMPATIBILITY} characters`);
  }
  const body = content.replace(/^---\n[\s\S]*?\n---\n/, "");
  const lines = body.split("\n").length - 1;
  if (lines > MAX_BODY_LINES) throw new CatalogRenderError(template, "body", `${lines} lines, more than ${MAX_BODY_LINES}`);
}

function checkEntry(fm: Frontmatter, expectedName: string, template: string): void {
  if (fm.name !== expectedName) {
    throw new CatalogRenderError(template, "name", `frontmatter name "${fm.name}" must be "${expectedName}"`);
  }
  if (!NAME_PATTERN.test(fm.name)) {
    throw new CatalogRenderError(template, "name", `"${fm.name}" must be 1 to 64 characters of a-z, 0-9 and -`);
  }
  if (fm.description.length < 1 || fm.description.length > MAX_DESCRIPTION) {
    throw new CatalogRenderError(
      template,
      "description",
      `length ${fm.description.length} is outside 1 to ${MAX_DESCRIPTION} characters`,
    );
  }
  // Plain YAML scalar: a ": " or a leading quote or indicator would change how agents parse it.
  if (/: |\s#/.test(fm.description) || /^["'&*!|>%@`{[]/.test(fm.description)) {
    throw new CatalogRenderError(template, "description", "must be a plain YAML scalar (no \": \", \" #\" or leading indicator)");
  }
}

/** Values that must never reach a generated file (Requirement 17.4). */
function forbiddenValues(templatesDir: string): string[] {
  const values = [resolve(templatesDir), resolve(templatesDir, ".."), process.cwd()];
  try {
    values.push(userInfo().username);
  } catch {
    // no user name available
  }
  values.push(hostname());
  return values.filter((v) => v.length >= 3);
}

function checkClean(content: string, template: string, forbidden: readonly string[]): void {
  const lower = content.toLowerCase();
  for (const v of forbidden) {
    if (lower.includes(v.toLowerCase())) {
      throw new CatalogRenderError(template, "output", "the render holds a local path, user name or machine name");
    }
  }
  if (/[A-Za-z]:\\|\/(?:Users|home)\/[^\s/]+/.test(content)) {
    throw new CatalogRenderError(template, "output", "the render holds an absolute path");
  }
}

/** The version of the package the templates ship in. A templates copy without a package still renders. */
function packageVersionOf(templatesDir: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(templatesDir, "..", "package.json"), "utf8")) as { version?: unknown };
    if (typeof pkg.version === "string" && pkg.version !== "") return pkg.version;
  } catch {
    // no package.json next to this templates folder
  }
  return "0.0.0";
}

const bullets = (xs: readonly string[]): string => xs.map((x) => `- ${x}`).join("\n");

function targetParams(t: CatalogTarget, product: Product): Record<string, string> {
  const own = new RegExp(`\\b${REWA.displayName}\\b`, "g");
  return {
    target: t.title,
    targetId: t.id,
    sources: t.sources.join(", "),
    toolchains: t.toolchains.map((c) => `\`${c}\``).join(" and "),
    rules: bullets(t.rules.map((r) => r.replace(own, product.displayName))),
    types: `${t.types.join(". ")}.`,
    errors: t.errors.length === 0 ? "Keep the name of the original error." : `${t.errors.join(". ")}.`,
    traps: t.traps.length === 0 ? "None measured yet." : bullets(t.traps),
  };
}

/**
 * Render the whole Catalog in memory. Throws `CatalogRenderError` on the first
 * failure; nothing is written.
 */
export function generateCatalog(options: GenerateOptions = {}): Catalog {
  const templatesDir = options.templatesDir ?? DEFAULT_TEMPLATES_DIR;
  const pairs = options.pairs ?? catalogPairs();
  const targets = catalogTargets(pairs);
  const product = options.product ?? REWA;
  const agent = options.agent ?? "claude";
  const gateSkills = options.skills ?? GATE_SKILLS;
  const roles = options.roles ?? ROLES;
  const forbidden = forbiddenValues(templatesDir);

  const skillName = (slug: string): string => `${product.cliName}-${slug}`;
  const base: Record<string, string> = {
    product: product.displayName,
    cli: product.cliName,
    npmPackage: options.packageName ?? DEFAULT_PACKAGE_NAME,
    version: options.version ?? packageVersionOf(templatesDir),
    rewriteSkill: skillName("rewrite"),
    portSkill: skillName("port"),
    gateSkill: skillName("gate"),
    examplePair: pairs[0]?.pair ?? "",
    sourceIds: [...new Set(pairs.map((p) => p.sourceLang))].join(", "),
    targetIds: targets.map((t) => t.id).join(", "),
  };
  base.details = renderTemplate(agent === "setup" ? DETAILS.help : DETAILS.pages, base, "details");

  const renderOne = (
    kind: "skill" | "agent",
    file: string,
    name: string,
    title: string,
    editsFiles: boolean,
    compatibility?: string,
  ): CatalogEntry => {
    const { text, label } = readTemplate(templatesDir, kind === "skill" ? "skills" : "agents", file);
    const params: Record<string, string> = {
      ...base,
      name,
      title,
      gateRule: GATE_RULE_TEMPLATE,
      ...(compatibility === undefined ? {} : { compatibility }),
    };
    const content = finalNewline(renderTemplate(text, params, label));
    const fm = parseFrontmatter(content, label);
    checkEntry(fm, name, label);
    if (kind === "skill") checkSkill(fm, content, label);
    if (editsFiles && !content.includes(GATE_RULE_TEMPLATE)) {
      throw new CatalogRenderError(label, "gateRule", "a Skill that edits files must place {{gateRule}}");
    }
    checkClean(content, label, forbidden);
    const path = kind === "skill" ? `skills/${name}/SKILL.md` : `agents/${name}.md`;
    return { kind, name, description: fm.description, title, template: label, editsFiles, path, content };
  };

  const skills = gateSkills.map((s) => renderOne("skill", s.template, skillName(s.slug), s.title, s.editsFiles, s.compatibility));
  const agents = roles.map((r) => renderOne("agent", r.template, skillName(r.slug), r.title, false));

  const references: CatalogReference[] = [];
  const page = (slug: string, name: string, sub: "skills" | "skills/references", file: string, params: Record<string, string>): void => {
    const { text, label } = readTemplate(templatesDir, sub, file);
    const content = finalNewline(renderTemplate(text, params, label));
    checkClean(content, label, forbidden);
    references.push({ page: name, template: label, path: `skills/${skillName(slug)}/references/${name}.md`, content });
  };
  for (const s of gateSkills) {
    if (s.slug === TARGET_SKILL) for (const t of targets) page(s.slug, t.id, "skills", TARGET_TEMPLATE, { ...base, ...targetParams(t, product) });
    for (const name of s.references) page(s.slug, name, "skills/references", `${name}.md.tmpl`, base);
  }

  for (const list of [skills, agents, references.map((r) => ({ name: r.path, template: r.template, kind: "reference" }))]) {
    const seen = new Set<string>();
    for (const e of list) {
      if (seen.has(e.name)) throw new CatalogRenderError(e.template, "name", `duplicate ${e.kind} name "${e.name}"`);
      seen.add(e.name);
    }
  }
  return { agent, skills, references, agents };
}

/** The counts line every surface copies (Requirement 17.3). */
export function countsLine(catalog: Catalog): string {
  return `Catalog: ${catalog.skills.length} Skills, ${catalog.agents.length} Subagents`;
}

/** Write a rendered Catalog under `outDir`. Call only after `generateCatalog` returned. */
export function writeCatalog(outDir: string, catalog: Catalog): string[] {
  const written: string[] = [];
  for (const e of [...catalog.skills, ...catalog.references, ...catalog.agents]) {
    const target = join(outDir, ...e.path.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, e.content, "utf8");
    written.push(e.path);
  }
  return written;
}

export interface GeneratorIo {
  out(text: string): void;
  err(text: string): void;
}

const USAGE = "Usage: catalog-generator [--out <dir>] [--agent claude|codex|cursor|skills|setup] [--templates <dir>]";

/**
 * Command entry. Prints the counts line. Exit 0 on success, 1 on a render
 * failure (template and parameter on stderr, nothing written), 2 on a usage error.
 */
export function runGenerator(argv: readonly string[], io: GeneratorIo, product: Product = REWA): number {
  let outDir: string | undefined;
  let agent: RenderTarget = "claude";
  let templatesDir: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if ((flag === "--out" || flag === "--agent" || flag === "--templates") && (value === undefined || value.startsWith("--"))) {
      io.err(`catalog: missing value for ${flag}\n${USAGE}\n`);
      return 2;
    }
    if (flag === "--out") outDir = value;
    else if (flag === "--templates") templatesDir = value;
    else if (flag === "--agent") {
      if (![...AGENT_TARGETS, "skills", "setup"].includes(value)) {
        io.err(`catalog: unknown agent: ${value}\n${USAGE}\n`);
        return 2;
      }
      agent = value as RenderTarget;
    } else {
      io.err(`catalog: unknown flag: ${flag}\n${USAGE}\n`);
      return 2;
    }
    i++;
  }
  let catalog: Catalog;
  try {
    catalog = generateCatalog({ templatesDir, agent, product });
  } catch (err) {
    if (err instanceof CatalogRenderError) {
      io.err(`catalog: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
  if (outDir !== undefined) writeCatalog(outDir, catalog);
  io.out(`${countsLine(catalog)}\n`);
  return 0;
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  process.exitCode = runGenerator(process.argv.slice(2), {
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
  });
}
