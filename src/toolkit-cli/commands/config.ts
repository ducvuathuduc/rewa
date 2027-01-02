// `rewa config`: read and write the settings of REWA. The subcommands are
// parsed here because `set` takes two words and `parseFlags` takes one
// positional; `src/toolkit-cli.ts` hands the words after `config` to `runConfig`.
// Everything that is not --json goes to stdout, errors and warnings to stderr.

import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createSecretTest } from "../../engine/pinned-env.js";
import { resolveRunConfig } from "../../engine/run-config.js";
import { envSupport } from "../../mcp/env.js";
import { APP_SCHEMA, AppUsageError, loadAppConfig, loadCases } from "../../rewa/app/config.js";
import { HTTP_SCHEMA, HttpUsageError, loadHttpConfig, loadRequests } from "../../rewa/http/config.js";
import { FLOWS_SCHEMA, WEB_SCHEMA, WebUsageError, loadFlows, loadWebConfig } from "../../rewa/web/config.js";
import {
  COLORS,
  DEFAULT_FOOTER_ITEMS,
  FOOTER_ITEMS,
  type LayerName,
  type LoadedSettings,
  LAYERS,
  MOTIONS,
  SETTING_KEYS,
  type SettingKey,
  type SettingValue,
  THEMES,
  defaultsOf,
  isSettingKey,
  loadSettings,
  pathsOf,
  setSetting,
  shownValue,
  unsetSetting,
  valueFromText,
} from "../../settings.js";
import type { CommandContext, CommandSpec } from "../command.js";

const scopeReason = (value: string): string => `scope must be one of ${LAYERS.join(", ")}; got ${JSON.stringify(value)}.`;
const unknownKeyReason = (key: string): string => `unknown key ${JSON.stringify(key)}. Allowed keys: ${SETTING_KEYS.join(", ")}.`;
const jsonValue = (value: SettingValue): string | boolean | string[] | null => (value === "" ? null : value);

interface Args {
  json: boolean;
  scope: LayerName | undefined;
  rest: string[];
}

function parseArgs(argv: readonly string[]): { ok: true; args: Args } | { ok: false; reason: string } {
  const rest: string[] = [];
  let json = false;
  let scope: LayerName | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--json") {
      json = true;
      continue;
    }
    if (a === "--scope") {
      const v = argv[++i];
      if (v === undefined) return { ok: false, reason: "--scope needs user, project or local." };
      if (!(LAYERS as readonly string[]).includes(v)) return { ok: false, reason: scopeReason(v) };
      scope = v as LayerName;
      continue;
    }
    if (a.startsWith("--scope=")) {
      const v = a.slice("--scope=".length);
      if (!(LAYERS as readonly string[]).includes(v)) return { ok: false, reason: scopeReason(v) };
      scope = v as LayerName;
      continue;
    }
    if (a.startsWith("-")) return { ok: false, reason: `unknown flag ${a}. Use rewa config --help.` };
    rest.push(a);
  }
  return { ok: true, args: { json, scope, rest } };
}

/** The settings as a JSON Schema for editors and docs. */
export function settingsSchema(env: NodeJS.ProcessEnv): Record<string, unknown> {
  const defaults = defaultsOf(env);
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "rewa.settings/1",
    title: "REWA settings",
    type: "object",
    additionalProperties: false,
    properties: {
      theme: { type: "string", enum: [...THEMES], default: defaults.theme, description: "Colour theme." },
      color: { type: "string", enum: [...COLORS], default: defaults.color, description: "When to use colour." },
      motion: { type: "string", enum: [...MOTIONS], default: defaults.motion, description: "Motion of the screen." },
      ascii: { type: "boolean", default: defaults.ascii, description: "Use ASCII signs only." },
      footer: { type: "boolean", default: defaults.footer, description: "Show the key line and the footer." },
      "footer.items": {
        type: "array",
        items: { type: "string", enum: [...FOOTER_ITEMS] },
        uniqueItems: true,
        default: [...DEFAULT_FOOTER_ITEMS],
        description: "Items of the footer, in this order.",
      },
      editor: { type: "string", maxLength: 2000, default: defaults.editor, description: "The command Ctrl+G runs. Default: $VISUAL, then $EDITOR." },
    },
  };
}

function listLines(loaded: LoadedSettings): string {
  const rows = SETTING_KEYS.map((key) => {
    const e = loaded.entries[key];
    return { key, value: shownValue(e.value), source: e.source, def: shownValue(e.default) };
  });
  const keyWidth = Math.max(...rows.map((r) => r.key.length));
  const valueWidth = Math.max(...rows.map((r) => r.value.length));
  return rows.map((r) => `${r.key.padEnd(keyWidth)}  ${r.value.padEnd(valueWidth)}  source: ${r.source.padEnd(7)}  default: ${r.def}`).join("\n");
}

export type ConfigKind = "run" | typeof APP_SCHEMA | typeof HTTP_SCHEMA | typeof WEB_SCHEMA | typeof FLOWS_SCHEMA;

export interface ConfigProblem {
  key: string;
  expected: string;
}

export interface ConfigFileResult {
  path: string;
  kind: ConfigKind;
  ok: boolean;
  problems: ConfigProblem[];
}

/** The kind of a configuration file, from its schema when it has one, else from its name. */
function kindOf(path: string, raw: unknown): ConfigKind | undefined {
  const schema = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>).schema : undefined;
  if (schema === APP_SCHEMA || schema === HTTP_SCHEMA || schema === WEB_SCHEMA || schema === FLOWS_SCHEMA) return schema;
  const name = basename(path).toLowerCase();
  if (/^rewa\.app(?:\.[\w-]+)?\.json$/.test(name)) return APP_SCHEMA;
  if (/^rewa\.http(?:\.[\w-]+)?\.json$/.test(name)) return HTTP_SCHEMA;
  if (/^rewa\.web-flows(?:\.[\w-]+)?\.json$/.test(name) || name === "flows.json") return FLOWS_SCHEMA;
  if (/^rewa\.web(?:\.[\w-]+)?\.json$/.test(name)) return WEB_SCHEMA;
  if (/\.config\.json$/.test(name)) return "run";
  return undefined;
}

/** Units a run configuration names itself: without a run, these are the units the tolerance and message rules can check. */
function declaredUnits(raw: unknown): string[] {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return [];
  const r = raw as Record<string, unknown>;
  const units = new Set<string>();
  if (r.floatTolerance !== null && typeof r.floatTolerance === "object" && !Array.isArray(r.floatTolerance)) {
    for (const key of Object.keys(r.floatTolerance as Record<string, unknown>)) if (key !== "") units.add(key);
  }
  if (Array.isArray(r.messageMatching)) for (const u of r.messageMatching) if (typeof u === "string" && u !== "") units.add(u);
  return [...units];
}

function issuesOfSchema(body: string): ConfigProblem[] {
  return body.split("; ").map((part) => {
    const i = part.indexOf(": ");
    return i < 0 ? { key: "(file)", expected: part } : { key: part.slice(0, i), expected: part.slice(i + 2) };
  });
}

function zodProblems(file: string, schema: string, message: string): ConfigProblem[] | undefined {
  const prefix = `${file} is not a ${schema} configuration: `;
  if (!message.startsWith(prefix)) return undefined;
  let body = message.slice(prefix.length);
  const cut = body.indexOf(". A complete one: ");
  if (cut >= 0) body = body.slice(0, cut);
  return issuesOfSchema(body);
}

function flowsProblems(file: string, message: string): ConfigProblem[] {
  const prefix = `flows: ${file} is not a ${FLOWS_SCHEMA} file: `;
  if (message.startsWith(prefix)) return issuesOfSchema(message.slice(prefix.length));
  if (message === `flows: ${file} is not JSON`) return [{ key: "(file)", expected: "valid JSON" }];
  const body = message.startsWith("flows: ") ? message.slice("flows: ".length) : message;
  return [{ key: "flows", expected: body }];
}

function lineProblems(message: string): ConfigProblem[] {
  const out: ConfigProblem[] = [];
  for (const raw of message.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("A complete line: ")) continue;
    const numbered = /^((?:cases|requests) line \d+)(?:: | )([\s\S]*)$/.exec(line);
    if (numbered !== null) {
      out.push({ key: numbered[1]!, expected: numbered[2]! });
      continue;
    }
    const i = line.indexOf(": ");
    if (i > 0) out.push({ key: line.slice(0, i), expected: line.slice(i + 2) });
    else out.push({ key: "(file)", expected: line });
  }
  return out.length === 0 ? [{ key: "(file)", expected: message }] : out;
}

function loaderProblems(kind: ConfigKind, file: string, message: string): ConfigProblem[] {
  if (kind === WEB_SCHEMA && message.startsWith("flows: ")) return flowsProblems(file, message);
  const schema = kind === APP_SCHEMA ? APP_SCHEMA : kind === HTTP_SCHEMA ? HTTP_SCHEMA : WEB_SCHEMA;
  const zod = zodProblems(file, schema, message);
  if (zod !== undefined) return zod;
  if (message === `${file} is not JSON` || message.startsWith(`${file} is not JSON:`)) return [{ key: "(file)", expected: "valid JSON" }];
  return lineProblems(message);
}

function validateRunConfig(raw: unknown): ConfigProblem[] {
  const r = resolveRunConfig(raw, { support: envSupport(raw), secret: createSecretTest([]), units: declaredUnits(raw) });
  if (r.ok) return [];
  return r.issues.map((i) => ({
    key: i.field,
    expected: `${i.rule}${i.hidden ? " (value not printed: flagged as a secret)" : i.value !== undefined ? `; got ${i.value}` : ""}`,
  }));
}

function validateConfigFile(path: string, raw: unknown, kind: ConfigKind): ConfigProblem[] {
  switch (kind) {
    case "run":
      return validateRunConfig(raw);
    case APP_SCHEMA:
      try {
        const config = loadAppConfig(path);
        loadCases(config);
        return [];
      } catch (e) {
        if (e instanceof AppUsageError) return loaderProblems(kind, path, e.message);
        throw e;
      }
    case HTTP_SCHEMA:
      try {
        const config = loadHttpConfig(path);
        loadRequests(config);
        return [];
      } catch (e) {
        if (e instanceof HttpUsageError) return loaderProblems(kind, path, e.message);
        throw e;
      }
    case WEB_SCHEMA:
      try {
        const config = loadWebConfig(path);
        loadFlows(config);
        return [];
      } catch (e) {
        if (e instanceof WebUsageError) return loaderProblems(kind, path, e.message);
        throw e;
      }
    case FLOWS_SCHEMA:
      try {
        loadFlows({ flowsFile: path });
        return [];
      } catch (e) {
        if (e instanceof WebUsageError) return flowsProblems(path, e.message);
        throw e;
      }
  }
}

/** Runs `rewa config ...` with the words after `config`. */
export async function runConfig(argv: readonly string[], ctx: CommandContext): Promise<number> {
  const { io, product } = ctx;
  const cli = product.cliName;
  const fail = (reason: string): number => {
    io.err(`${cli} config: ${reason}\n`);
    return 2;
  };
  const warnProblems = (problems: LoadedSettings["problems"], skipFile?: string): void => {
    for (const p of problems) {
      if (p.file === skipFile) continue;
      io.err(`${cli} config: ${p.file}: ${p.reason}\n`);
    }
  };
  const parsed = parseArgs(argv);
  if (!parsed.ok) return fail(parsed.reason);
  const { json, scope, rest } = parsed.args;
  const [sub = "list", ...args] = rest;

  if (sub === "list") {
    if (scope !== undefined) return fail("--scope works with set and unset.");
    if (args.length > 0) return fail(`unexpected argument: ${args[0]}`);
    const loaded = loadSettings({ cwd: ctx.cwd, env: ctx.env });
    warnProblems(loaded.problems);
    if (json) {
      const settings = SETTING_KEYS.map((key) => {
        const e = loaded.entries[key];
        return { key: e.key, value: jsonValue(e.value), source: e.source, default: jsonValue(e.default) };
      });
      io.out(`${JSON.stringify({ settings, problems: loaded.problems }, null, 2)}\n`);
    } else io.out(`${listLines(loaded)}\n`);
    return 0;
  }

  if (sub === "get") {
    if (scope !== undefined) return fail("--scope works with set and unset.");
    const [key, ...extra] = args;
    if (key === undefined) return fail("name a key: rewa config get <key>");
    if (extra.length > 0) return fail(`unexpected argument: ${extra[0]}`);
    if (!isSettingKey(key)) return fail(unknownKeyReason(key));
    const loaded = loadSettings({ cwd: ctx.cwd, env: ctx.env });
    warnProblems(loaded.problems);
    const e = loaded.entries[key];
    if (json) io.out(`${JSON.stringify({ key: e.key, value: jsonValue(e.value), source: e.source, default: jsonValue(e.default) }, null, 2)}\n`);
    else io.out(`${e.key} = ${shownValue(e.value)}  (${e.source})\n`);
    return 0;
  }

  if (sub === "set") {
    if (json) return fail("--json works with list and get.");
    const [key, ...valueParts] = args;
    if (key === undefined || valueParts.length === 0) return fail("use: rewa config set <key> <value> [--scope user|project|local]");
    if (!isSettingKey(key)) return fail(unknownKeyReason(key));
    const checked = valueFromText(key, valueParts.join(" "));
    if (!checked.ok) return fail(checked.reason);
    const r = setSetting(key, checked.value, { scope: scope ?? "project", cwd: ctx.cwd, env: ctx.env });
    if (!r.ok) return fail(r.reason);
    warnProblems(loadSettings({ cwd: ctx.cwd, env: ctx.env }).problems, r.file);
    io.out(`${r.key} = ${shownValue(r.value)}  (${r.scope})\n`);
    return 0;
  }

  if (sub === "unset") {
    if (json) return fail("--json works with list and get.");
    const [key, ...extra] = args;
    if (key === undefined) return fail("name a key: rewa config unset <key>");
    if (extra.length > 0) return fail(`unexpected argument: ${extra[0]}`);
    if (!isSettingKey(key)) return fail(unknownKeyReason(key));
    const r = unsetSetting(key, { scope: scope ?? "project", cwd: ctx.cwd, env: ctx.env });
    if (!r.ok) return fail(r.reason);
    warnProblems(loadSettings({ cwd: ctx.cwd, env: ctx.env }).problems, r.file);
    io.out(r.changed ? `${r.key} unset  (${r.scope})\n` : `${r.key} is not set in ${r.scope} settings.\n`);
    return 0;
  }

  if (sub === "path") {
    if (json) return fail("--json works with list and get.");
    if (scope !== undefined) return fail("--scope works with set and unset.");
    if (args.length > 0) return fail(`unexpected argument: ${args[0]}`);
    for (const { file } of pathsOf(ctx.cwd, ctx.env)) io.out(`${file}\n`);
    return 0;
  }

  if (sub === "schema") {
    if (scope !== undefined) return fail("--scope works with set, unset and reset.");
    if (args.length > 0) return fail(`unexpected argument: ${args[0]}`);
    io.out(`${JSON.stringify(settingsSchema(ctx.env), null, 2)}\n`);
    return 0;
  }

  if (sub === "reset") {
    if (args.length > 0) return fail(`unexpected argument: ${args[0]}`);
    const layer: LayerName = scope ?? "project";
    const loaded = loadSettings({ cwd: ctx.cwd, env: ctx.env });
    const file = loaded.files[layer];
    if (file === undefined) return fail("no home folder is known; set HOME or USERPROFILE for the user settings.");
    warnProblems(loaded.problems, file);
    const removed: SettingKey[] = [];
    for (const key of SETTING_KEYS) {
      const r = unsetSetting(key, { scope: layer, cwd: ctx.cwd, env: ctx.env });
      if (!r.ok) return fail(r.reason);
      if (r.changed) removed.push(key);
    }
    if (json) io.out(`${JSON.stringify({ scope: layer, removed }, null, 2)}\n`);
    else io.out(removed.length === 0 ? `no settings are set in ${layer} settings.\n` : `${removed.map((key) => `${key} unset  (${layer})`).join("\n")}\n`);
    return 0;
  }

  if (sub === "validate") {
    if (scope !== undefined) return fail("--scope works with set, unset and reset.");
    const paths = args.length === 0 ? [join(ctx.cwd, "rewa.config.json")] : args.map((a) => resolve(ctx.cwd, a));
    const entries: { path: string; raw: unknown; kind: ConfigKind; parsed: boolean }[] = [];
    for (const path of paths) {
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        return fail(`cannot read ${path}`);
      }
      let raw: unknown;
      let parsed = true;
      try {
        raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
      } catch {
        parsed = false;
      }
      const kind = kindOf(path, parsed ? raw : undefined);
      if (kind === undefined) {
        return fail(`cannot tell which kind of configuration ${path} is. Use a schema, or name a file such as rewa.config.json, rewa.app.json, rewa.http.json or rewa.web.json.`);
      }
      entries.push({ path, raw, kind, parsed });
    }
    const files: ConfigFileResult[] = entries.map((e) => {
      const problems = e.parsed ? validateConfigFile(e.path, e.raw, e.kind) : [{ key: "(file)", expected: "valid JSON" }];
      return { path: e.path, kind: e.kind, ok: problems.length === 0, problems };
    });
    if (json) {
      io.out(`${JSON.stringify({ files }, null, 2)}\n`);
    } else {
      const lines: string[] = [];
      for (const f of files) {
        if (f.ok) lines.push(`${f.path}: ok (${f.kind === "run" ? "run settings" : f.kind})`);
        else for (const p of f.problems) lines.push(`${f.path}: ${p.key}: ${p.expected}`);
      }
      io.out(`${lines.join("\n")}\n`);
    }
    return files.every((f) => f.ok) ? 0 : 1;
  }

  return fail(`unknown action ${JSON.stringify(sub)}. Use list, get, set, unset, path, validate, schema or reset.`);
}

export const configCommand: CommandSpec = {
  name: "config",
  summary: "read and write settings, and validate configuration files: list, get, set, unset, path, validate, schema, reset",
  usesLlm: false,
  flags: [
    { name: "json", kind: "boolean", description: "Print one JSON document (list, get, validate and reset).", example: "--json" },
    { name: "scope", kind: "string", value: "<user|project|local>", description: "The settings file that set, unset and reset change. Default: project.", example: "--scope user" },
  ],
  examples: ["config list", "config list --json", "config get theme", "config set theme light --scope project", "config unset theme", "config path", "config validate", "config validate rewa.app.json --json", "config schema", "config reset --scope project"],
  async run(_flags, ctx) {
    return runConfig([], ctx);
  },
};
