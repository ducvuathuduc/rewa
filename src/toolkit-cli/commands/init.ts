// `init`: write a settings file with the built-in values, or a starter
// configuration for `rewa app`, `rewa http` or `rewa web` (task 20.2;
// Requirements 18.3, 18.7, 18.8).
//
// Writes only the files it names, with node:fs: no Sandbox, no Audit_Log, no
// run directory. Without `--approve` an existing file is left byte-identical
// and the command exits 3. The run configuration is validated with
// `resolveRunConfig` before it is written, so a bad default cannot ship.
// Makes no LLM or SIE call and needs no key.

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { ConfigError, DEFAULT_INSTANT, DEFAULT_LOCALE, DEFAULT_SEED, DEFAULT_ZONE, createSecretTest } from "../../engine/pinned-env.js";
import { DEFAULT_CASE_BUDGET, resolveRunConfig } from "../../engine/run-config.js";
import { envSupport } from "../../mcp/env.js";
import { EXAMPLE_CASE, exampleConfig } from "../../rewa/app/config.js";
import { EXAMPLE_REQUEST, exampleHttpConfig } from "../../rewa/http/config.js";
import { EXAMPLE_FLOWS, EXAMPLE_WEB_CONFIG } from "../../rewa/web/config.js";
import { EXIT } from "../../rewa/status.js";
import type { CommandContext, CommandSpec, FlagValues } from "../command.js";
import { CliStop } from "../shared.js";

export const INIT_COMMAND = "init";

/** The run configuration `init` writes, in file order. */
export function defaultRunConfig(): Record<string, unknown> {
  return {
    pinned: { instant: DEFAULT_INSTANT, zones: [DEFAULT_ZONE], locales: [DEFAULT_LOCALE], seed: DEFAULT_SEED, vars: {} },
    caseBudget: DEFAULT_CASE_BUDGET,
    fuzzSeed: DEFAULT_SEED,
    floatTolerance: {},
    messageMatching: [],
  };
}

type StarterKind = "app" | "http" | "web";

const STARTERS: Record<StarterKind, { file: string; next: string }> = {
  app: { file: "rewa.app.json", next: "app record" },
  http: { file: "rewa.http.json", next: "http record" },
  web: { file: "rewa.web.json", next: "web record" },
};

/** The example of the missing-config message as a JSON object. */
function exampleObject(kind: StarterKind, cwd: string): Record<string, unknown> {
  const example = kind === "app" ? exampleConfig(cwd) : kind === "http" ? exampleHttpConfig(cwd) : EXAMPLE_WEB_CONFIG;
  const cut = example.indexOf(", with ");
  return JSON.parse(cut < 0 ? example : example.slice(0, cut)) as Record<string, unknown>;
}

function displayPath(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? path : rel.split("\\").join("/");
}

function starterFolder(dir: string, given: string): string {
  const path = resolve(dir, given);
  const rel = relative(dir, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) throw new CliStop(2, `starter path is outside the configuration folder: ${given}`);
  return path;
}

function initStarter(kind: StarterKind, flags: FlagValues, ctx: CommandContext): number {
  const config = exampleObject(kind, ctx.cwd);
  const path = (flags.path as string | undefined) ?? join(ctx.cwd, STARTERS[kind].file);
  const dir = dirname(path);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new CliStop(2, `--path: directory does not exist: ${dir}`, true);
  const configText = `${JSON.stringify(config, null, 2)}\n`;
  const files: { path: string; content: string }[] = [{ path, content: configText }];
  const folders: string[] = [];
  if (kind === "app") {
    files.push({ path: starterFolder(dir, String(config.cases)), content: `${EXAMPLE_CASE}\n` });
  } else if (kind === "http") {
    files.push({ path: starterFolder(dir, String(config.requests)), content: `${EXAMPLE_REQUEST}\n` });
    for (const fresh of Array.isArray(config.fresh) ? config.fresh : []) {
      if (typeof fresh === "string") folders.push(starterFolder(dir, fresh));
    }
  } else {
    const flows = JSON.parse(EXAMPLE_FLOWS) as unknown;
    files.push({ path: starterFolder(dir, String(config.flows)), content: `${JSON.stringify(flows, null, 2)}\n` });
  }
  for (const file of files) {
    if (!existsSync(file.path)) continue;
    if (statSync(file.path).isDirectory()) throw new CliStop(2, `--path: not a file: ${file.path}`, true);
    if (flags.approve !== true) throw new CliStop(EXIT.incomplete, `file already exists: ${file.path}; rerun with --approve to overwrite`);
  }
  for (const folder of folders) {
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true });
    else if (!statSync(folder).isDirectory()) throw new CliStop(2, `fresh folder is not a folder: ${folder}`, true);
  }
  for (const file of files) {
    writeFileSync(file.path, file.content);
    ctx.io.out(`wrote ${file.path}\n`);
  }
  ctx.io.out(`next: ${ctx.product.cliName} ${STARTERS[kind].next} --config ${displayPath(ctx.cwd, path)}\n`);
  return 0;
}

export const initCommand: CommandSpec = {
  name: INIT_COMMAND,
  summary: "write a settings file with the built-in values",
  usesLlm: false,
  flags: [
    {
      name: "path",
      kind: "path",
      value: "<file>",
      description: "File to write. Default: {cli}.config.json, or rewa.app.json, rewa.http.json or rewa.web.json with --app, --http or --web.",
      example: "--path {cli}.config.json",
    },
    { name: "app", kind: "boolean", description: "Write a starter rewa.app.json for rewa app record, with its cases file.", example: "--app" },
    { name: "http", kind: "boolean", description: "Write a starter rewa.http.json for rewa http record, with its requests file and fresh folder.", example: "--http" },
    { name: "web", kind: "boolean", description: "Write a starter rewa.web.json for rewa web record, with its flows file.", example: "--web" },
    { name: "approve", kind: "boolean", description: "Replace a settings file or starter file that exists.", example: "--approve" },
  ],
  examples: ["init", "init --app", "init --http", "init --web", "init --path my.config.json --approve"],
  async run(flags, ctx) {
    const chosen = (["app", "http", "web"] as const).filter((k) => flags[k] === true);
    if (chosen.length > 1) throw new CliStop(2, "choose one of --app, --http or --web.", true);
    if (chosen.length === 1) return initStarter(chosen[0]!, flags, ctx);
    const config = defaultRunConfig();
    const checked = resolveRunConfig(config, { support: envSupport(config), secret: createSecretTest([]), units: [] });
    if (!checked.ok) {
      const err = new ConfigError(checked.issues);
      throw new CliStop(EXIT.usage, err.message);
    }
    const path = (flags.path as string | undefined) ?? join(ctx.cwd, `${ctx.product.cliName}.config.json`);
    const exists = existsSync(path);
    if (exists && statSync(path).isDirectory()) throw new CliStop(EXIT.usage, `--path: not a file: ${path}`);
    if (exists && flags.approve !== true) {
      throw new CliStop(EXIT.incomplete, `run configuration file already exists: ${path}; rerun with --approve to overwrite`);
    }
    const dir = dirname(path);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new CliStop(2, `--path: directory does not exist: ${dir}`, true);
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`);
    ctx.io.out(`wrote ${path}\n`);
    return 0;
  },
};
