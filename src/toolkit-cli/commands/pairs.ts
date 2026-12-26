// `pairs`: list the registered Language_Pairs, or print one pair's Type_Map
// and Error_Map (task 20.2; Requirements 2.5, 2.6, 18.8).
//
// Mirrors the MCP `list_pairs` tool without the Evidence_Directory counting.
// An unknown `--pair` stops with exit 2 naming close ones before
// any toolchain query (Requirement 2.5). Never calls `checkToolchains`, makes
// no LLM or SIE call and writes no file.

import { P0_PAIR_NAMES, type DefaultRegistry } from "../../adapters/index.js";
import type { CommandSpec } from "../command.js";
import { languageName } from "../languages.js";
import { lookupPair } from "../shared.js";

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
  summary: "list the registered Language_Pairs, or print a pair's Type_Map and Error_Map",
  usesLlm: false,
  flags: [
    {
      name: "pair",
      kind: "string",
      value: "<source->target>",
      description: 'Language_Pair whose Type_Map and Error_Map to print, e.g. "typescript->go". Default: list every registered pair.',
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
