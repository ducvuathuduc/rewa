// `rewa config`: read and write the settings of REWA. The subcommands are
// parsed here because `set` takes two words and `parseFlags` takes one
// positional; `src/toolkit-cli.ts` hands the words after `config` to `runConfig`.
// Everything that is not --json goes to stdout, errors and warnings to stderr.

import {
  type LayerName,
  type LoadedSettings,
  LAYERS,
  SETTING_KEYS,
  type SettingValue,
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
const jsonValue = (value: SettingValue): string | boolean | null => (value === "" ? null : value);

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

function listLines(loaded: LoadedSettings): string {
  const rows = SETTING_KEYS.map((key) => {
    const e = loaded.entries[key];
    return { key, value: shownValue(e.value), source: e.source, def: shownValue(e.default) };
  });
  const keyWidth = Math.max(...rows.map((r) => r.key.length));
  const valueWidth = Math.max(...rows.map((r) => r.value.length));
  return rows.map((r) => `${r.key.padEnd(keyWidth)}  ${r.value.padEnd(valueWidth)}  source: ${r.source.padEnd(7)}  default: ${r.def}`).join("\n");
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

  return fail(`unknown action ${JSON.stringify(sub)}. Use list, get, set, unset or path.`);
}

export const configCommand: CommandSpec = {
  name: "config",
  summary: "read and write settings: list, get, set, unset, path",
  usesLlm: false,
  flags: [
    { name: "json", kind: "boolean", description: "Print one JSON document (list and get).", example: "--json" },
    { name: "scope", kind: "string", value: "<user|project|local>", description: "The settings file that set and unset change. Default: project.", example: "--scope user" },
  ],
  examples: ["config list", "config list --json", "config get theme", "config set theme light --scope project", "config unset theme", "config path"],
  async run(_flags, ctx) {
    return runConfig([], ctx);
  },
};
