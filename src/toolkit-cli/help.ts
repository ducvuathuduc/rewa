// Toolkit_CLI help text (moved from command.ts and toolkit-cli.ts in task
// 20.2; Requirements 18.1, 18.3, 18.4).
//
// Every flag row of `<command> --help` ends with `Example: <token>`. The token
// is the flag's own `example`, else the first occurrence of the flag in the
// command's `examples`, else a shared default below, else `--name <value>`.
// `{cli}` in a description or token becomes the CLI name. Types only from
// command.ts, so there is no runtime import cycle with toolkit-cli.ts.

import type { Product } from "../product.js";
import type { Facts } from "../tui/commands.js";
import { configsText, languagesText, openText, portsText } from "../tui/fact-words.js";
import { STARTERS } from "../tui/starters.js";
import { type Style, paint } from "../ui.js";
import type { CommandSpec, FlagSpec } from "./command.js";

function flagToken(f: FlagSpec): string {
  return f.kind === "boolean" ? `--${f.name}` : `--${f.name} ${f.value ?? "<value>"}`;
}

/** `Usage: twinport gate --pair <name> ... [--approve]`: required flags first, optional ones in brackets. */
export function commandUsage(product: Product, spec: CommandSpec): string {
  const req = spec.flags.filter((f) => f.required === true).map(flagToken);
  const opt = spec.flags.filter((f) => f.required !== true).map((f) => `[${flagToken(f)}]`);
  return `Usage: ${product.cliName} ${spec.name} ${[...req, ...opt].join(" ")}`.trimEnd();
}

/** Shared flags with no occurrence in a command's `examples`. */
const SHARED_EXAMPLES: Readonly<Record<string, string | undefined>> = {
  config: "--config {cli}.config.json",
  "runs-dir": "--runs-dir ../rewa-runs",
  repo: "--repo .",
  seed: "--seed 1",
  budget: "--budget 200",
  approve: "--approve",
  "port-dir": "--port-dir port",
  pair: '--pair "typescript->go"',
  unit: "--unit addDays",
  trace: "--trace traces/addDays.trace.jsonl",
};

/** Splits on whitespace, keeping double-quoted runs (quotes included) as one token. */
function tokenize(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') {
      quoted = !quoted;
      cur += ch;
      continue;
    }
    if (!quoted && /\s/.test(ch)) {
      if (cur !== "") {
        out.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur !== "") out.push(cur);
  return out;
}

/** The first `--name value` (or `--name` for booleans) in the command's examples, as written. */
function exampleFromExamples(spec: CommandSpec, f: FlagSpec): string | undefined {
  for (const example of spec.examples) {
    const tokens = tokenize(example);
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const eq = token.indexOf("=");
      if (token === `--${f.name}`) {
        if (f.kind === "boolean") return token;
        const next = tokens[i + 1];
        if (next !== undefined && !next.startsWith("--")) return `${token} ${next}`;
        continue;
      }
      if (eq > 2 && token.slice(0, eq) === `--${f.name}`) return token;
    }
  }
  return undefined;
}

function exampleToken(product: Product, spec: CommandSpec, f: FlagSpec): string {
  const cli = (s: string): string => s.split("{cli}").join(product.cliName);
  if (f.example !== undefined) return cli(f.example);
  const fromExamples = exampleFromExamples(spec, f);
  if (fromExamples !== undefined) return fromExamples;
  const shared = SHARED_EXAMPLES[f.name];
  if (shared !== undefined) return cli(shared);
  return flagToken(f);
}

/** `--help` text of one command: every flag with its description and an example, and the examples (Requirement 18.4). */
export function commandHelp(product: Product, spec: CommandSpec): string {
  const cli = (s: string): string => s.split("{cli}").join(product.cliName);
  const rows = [
    ...spec.flags.map((f) => ({
      left: flagToken(f),
      text: `${cli(`${f.description}${f.required === true ? " Required." : ""}`)} Example: ${exampleToken(product, spec, f)}`,
    })),
    { left: "-h, --help", text: `Print this help and exit. Example: ${product.cliName} ${spec.name} --help` },
  ];
  const width = Math.max(...rows.map((r) => r.left.length));
  return [
    `${product.cliName} ${spec.name}: ${spec.summary}`,
    "",
    commandUsage(product, spec),
    "",
    "Flags:",
    ...rows.map((r) => `  ${r.left.padEnd(width)}  ${r.text}`),
    "",
    "Examples:",
    ...spec.examples.map((e) => `  ${product.cliName} ${e}`),
    "",
  ].join("\n");
}

export function renderUsageLine(product: Product): string {
  return `Usage: ${product.cliName} [--help] [--version] <command> [flags]`;
}

type Paint = (style: Style, text: string) => string;

/** What `rewa` alone prints: what REWA sees in this folder, and the starter commands in REWA's own words. */
export function startScreen(p: Paint = paint, o: { folder?: string; facts?: Facts } = {}): string {
  const facts = o.facts ?? {};
  const known = [languagesText(facts), portsText(facts), configsText(facts), openText(facts)].filter((line) => line !== "");
  const width = Math.max(...STARTERS.map((starter) => starter.cli.length)) + 2;
  const lines = [`${p("bold", "REWA")} rewrites software in another language and checks it still works the same.`];
  if (o.folder !== undefined || facts.holds !== undefined || known.length > 0) {
    lines.push("", p("bold", "This folder"));
    if (o.folder !== undefined) lines.push(`  ${p("brand", o.folder)}`);
    if (facts.holds !== undefined) lines.push(`  ${facts.holds}`);
    for (const line of known) lines.push(`  ${line}`);
  }
  lines.push(
    "",
    p("bold", "Start here"),
    ...STARTERS.map((starter) => `  ${p("brand", starter.cli.padEnd(width))}${starter.name}`),
    "",
    `See it work: ${p("brand", "rewa demo")}        All commands: ${p("brand", "rewa --help")}`,
    "",
  );
  return lines.join("\n");
}

/** `rewa --help`: the commands by task. A command that no group names is under Other. */
const GROUPS: readonly [string, readonly string[]][] = [
  ["Rewrite a project", ["rewrite start", "rewrite next", "rewrite brief", "rewrite check", "rewrite status", "rewrite note", "rewrite block", "rewrite undo", "rewrite restore", "rewrite reset", "rewrite patch"]],
  ["Functions and libraries", ["plan", "gate", "pairs", "pairs matrix", "pairs types", "pairs errors", "review", "project"]],
  ["Programs, servers and web pages", ["app record", "app replay", "app verify", "app drift", "http record", "http check", "http shadow", "http capture", "http import", "http verify", "web pairs", "web record", "web check", "web verify", "web measure", "measure"]],
  ["Receipts and contracts", ["check", "verify", "evidence show", "report", "audit verify"]],
  ["Setup", ["setup", "setup status", "setup verify", "doctor", "doctor tools", "doctor fix", "demo", "mcp", "init", "hook", "config", "skills list", "cache show", "cache clear"]],
  ["Interface", ["commands", "completion", "inspect", "keys", "languages", "statusline"]],
];
/** Kept for existing scripts; a new user does not need them. */
const OLDER: readonly string[] = ["record", "replay", "fuzz", "port", "repo", "bench", "coverage", "mutate", "drift", "graph build", "graph next", "handoff", "selftest"];

/** The group of a terminal command, by its full name or its first word; `rewa commands` and `rewa --help` share it. */
export function groupOf(name: string): string {
  const first = name.split(" ")[0] ?? name;
  for (const [title, names] of GROUPS) {
    if (names.some((n) => n === name || n.startsWith(`${name} `) || n.startsWith(`${first} `))) return title;
  }
  return OLDER.includes(name) || OLDER.includes(first) ? "Older commands" : "Other";
}
/** Handled before the dispatch table (src/rewa-cli.ts). */
export const MCP_ROW = { name: "mcp", summary: "serve these checks to a coding agent over MCP" };

export function groupedHelp(product: Product, commands: readonly CommandSpec[], p: Paint = paint): string {
  const all = new Map([...commands, MCP_ROW].map((c) => [c.name, c.summary.split("; exit ")[0]!]));
  const named = new Set([...GROUPS.flatMap(([, names]) => names), ...OLDER]);
  const groups = [...GROUPS, ["Older commands", OLDER.filter((n) => all.has(n))] as const, ["Other", [...all.keys()].filter((n) => !named.has(n))] as const];
  const width = Math.max(...[...all.keys()].map((n) => n.length));
  return [
    `${p("bold", product.displayName)} rewrites software in another language and checks that it still works the same.`,
    "",
    renderUsageLine(product),
    ...groups.flatMap(([title, names]) => {
      const rows = names.filter((n) => all.has(n)).map((n) => `  ${p("brand", n.padEnd(width))}  ${all.get(n)}`);
      return rows.length === 0 ? [] : ["", p("bold", title), ...rows];
    }),
    "",
    "Exit codes: 0 passed, 1 a difference, 2 wrong command, 3 could not be compared, 4 invalid receipt.",
    `Flags and examples of one command: ${product.cliName} <command> --help`,
    "",
  ].join("\n");
}

export function renderHelp(product: Product, commands: readonly CommandSpec[]): string {
  const width = Math.max(0, ...commands.map((c) => c.name.length));
  return [
    `${product.displayName}: check that a port behaves like the original.`,
    "",
    renderUsageLine(product),
    "",
    "Flags:",
    "  -h, --help     Print this help and exit.",
    "  -V, --version  Print the version and exit.",
    "",
    "Commands:",
    ...(commands.length === 0 ? ["  None in this build yet."] : commands.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`)),
    "",
    `Run \`${product.cliName} <command> --help\` for a command's flags and examples.`,
    "",
    "Examples:",
    `  ${product.cliName} --help`,
    `  ${product.cliName} --version`,
    ...commands.slice(0, 1).map((c) => `  ${product.cliName} ${c.name} --help`),
    "",
  ].join("\n");
}
