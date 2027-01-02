// `pairs`: list the registered Language_Pairs, or print one pair's Type_Map
// and Error_Map (task 20.2; Requirements 2.5, 2.6, 18.8).
//
// Mirrors the MCP `list_pairs` tool without the Evidence_Directory counting.
// An unknown `--pair` stops with exit 2 naming close ones before
// any toolchain query (Requirement 2.5). Never calls `checkToolchains`, makes
// no LLM or SIE call and writes no file.

import { P0_PAIR_NAMES, type DefaultRegistry } from "../../adapters/index.js";
import type { CommandSpec, FlagSpec } from "../command.js";
import { languageName } from "../languages.js";
import { lookupPair } from "../shared.js";
import { doctorFor } from "./doctor-shared.js";

export const PAIRS_COMMAND = "pairs";

/** One aligned line per registered pair: name, languages, priority, toolchains. */
export function pairRows(registry: DefaultRegistry): string[] {
  const rows = registry.names().map((name) => {
    const p = registry.get(name);
    return [name, `${p.sourceLang} -> ${p.targetLang}`, P0_PAIR_NAMES.includes(name) ? "P0" : "P1",
      `toolchains: ${p.toolchains.map((t) => t.name).join(", ")}${p.experimental === undefined ? "" : ` (${p.experimental})`}`];
  });
  const widths = [0, 1, 2].map((i) => Math.max(0, ...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(widths[i]))).join("  "));
}

/** Originals down, ports across. */
export function pairTable(registry: DefaultRegistry): string {
  const pairs = registry.names().map((name) => registry.get(name));
  const sources = [...new Set(pairs.map((p) => p.sourceLang))];
  const targets = [...new Set(pairs.map((p) => p.targetLang))];
  const cell = (s: string, t: string): string => {
    const p = pairs.find((q) => q.sourceLang === s && q.targetLang === t);
    return p === undefined ? "-" : p.experimental === undefined ? "✓" : "experimental";
  };
  const rows = [["from \\ to", ...targets.map(languageName)], ...sources.map((s) => [languageName(s), ...targets.map((t) => cell(s, t))])];
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => r[i]!.length)));
  return rows.map((r) => r.map((c, i) => c.padEnd(widths[i]!)).join("  ").trimEnd()).join("\n");
}

export const pairsCommand: CommandSpec = {
  name: PAIRS_COMMAND,
  summary: "show the languages REWA compares, or the types and errors of one pair",
  usesLlm: false,
  flags: [
    {
      name: "pair",
      kind: "string",
      value: "<source->target>",
      description: 'Two languages whose types and errors to print, e.g. "typescript->go". Default: show all languages.',
      example: '--pair "typescript->go"',
    },
  ],
  examples: ["pairs", 'pairs --pair "typescript->go"'],
  async run(flags, ctx) {
    const registry = ctx.registry();
    const name = flags.pair as string | undefined;
    if (name === undefined) {
      ctx.io.out(
        ctx.product.cliName !== "rewa"
          ? `${pairRows(registry).join("\n")}\n`
          : `${pairTable(registry)}\n\nAny two languages, as command-line programs: rewa app record --help\nTypes, errors and traps of one pair: rewa pairs --pair "${registry.names()[0]}"\n`,
      );
      return 0;
    }
    const pair = lookupPair(registry, name);
    ctx.io.out(registry.tables(pair.pair));
    return 0;
  },
};

const PAIR_FLAG: FlagSpec = {
  name: "pair",
  kind: "string",
  value: "<source->target>",
  description: 'Two languages of one registered pair, e.g. "typescript->go".',
  required: true,
  example: '--pair "typescript->go"',
};

/** One table of `registry.tables`, without the heading of the other. */
function pairSection(registry: DefaultRegistry, name: string, heading: "Type_Map" | "Error_Map"): string {
  const pair = lookupPair(registry, name);
  const lines = registry.tables(pair.pair).split("\n");
  const start = lines.indexOf(heading);
  if (start < 0) return "";
  const end = lines.indexOf("", start + 1);
  const body = end < 0 ? lines.slice(start) : lines.slice(start, end);
  return `${body.join("\n")}\n`;
}

export interface PairMatrixRow {
  pair: string;
  source: string;
  target: string;
  ready: boolean;
  tools: { name: string; ok: boolean }[];
}

export const pairsMatrixCommand: CommandSpec = {
  name: "pairs matrix",
  summary: "show every registered pair and whether both toolchains are ready here",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.pairs-matrix/1 JSON document with one row per pair.", example: "--json" }],
  examples: ["pairs matrix", "pairs matrix --json"],
  async run(flags, ctx) {
    const registry = ctx.registry();
    const report = await doctorFor(ctx);
    const checks = new Map(report.checks.map((c) => [c.name, c]));
    const rows = registry.names().map((name): PairMatrixRow => {
      const pair = registry.get(name);
      const tools = pair.toolchains.map((t) => ({ name: t.name, ok: checks.get(t.name)?.ok === true }));
      return { pair: name, source: pair.sourceLang, target: pair.targetLang, ready: tools.every((t) => t.ok), tools };
    });
    if (flags.json === true) {
      ctx.io.out(`${JSON.stringify({ schema: "rewa.pairs-matrix/1", ok: true, rows }, null, 2)}\n`);
      return 0;
    }
    const nameWidth = Math.max(...rows.map((r) => r.pair.length));
    const lines = rows.map((r) => {
      const state = r.ready ? "ready" : "not ready";
      const tools = r.tools.map((t) => `${t.name} ${t.ok ? "ok" : "missing"}`).join(", ");
      return `${r.pair.padEnd(nameWidth)}  ${state.padEnd(9)}  ${tools}`;
    });
    ctx.io.out(`${lines.join("\n")}\n`);
    return 0;
  },
};

export const pairsTypesCommand: CommandSpec = {
  name: "pairs types",
  summary: "print how each type of one language maps to the other",
  usesLlm: false,
  flags: [PAIR_FLAG],
  examples: ['pairs types --pair "typescript->go"', 'pairs types --pair "python->rust"'],
  async run(flags, ctx) {
    ctx.io.out(pairSection(ctx.registry(), flags.pair as string, "Type_Map"));
    return 0;
  },
};

export const pairsErrorsCommand: CommandSpec = {
  name: "pairs errors",
  summary: "print how each error of the original maps to the port's error",
  usesLlm: false,
  flags: [PAIR_FLAG],
  examples: ['pairs errors --pair "typescript->go"', 'pairs errors --pair "python->rust"'],
  async run(flags, ctx) {
    ctx.io.out(pairSection(ctx.registry(), flags.pair as string, "Error_Map"));
    return 0;
  },
};
