// `rewa inspect` and `rewa languages`: what REWA sees in this folder, and
// which languages it has an adapter for with the tools they need here. Both
// commands only read files and run tool version queries; they write nothing and
// run no project code.

import { LANGUAGES } from "../../adapters/detect.js";
import { kitOf } from "../../adapters/lang/kits.js";
import { homeOf } from "../../setup/trust.js";
import { folderFacts } from "../../tui/facts-main.js";
import type { CommandContext, CommandSpec } from "../command.js";
import { languageName } from "../languages.js";
import { doctorFor } from "./doctor-shared.js";

interface NamedLanguage {
  id: string;
  name: string;
}

function knownLanguages(ctx: CommandContext): { pairs: string[]; known: NamedLanguage[] } {
  const pairs = ctx.registry().names();
  const known = [...new Set(pairs.flatMap((p) => p.split("->")))].map((id): NamedLanguage => ({ id, name: languageName(id) }));
  return { pairs, known };
}

const list = (items: readonly string[]): string => (items.length === 0 ? "none" : items.join(", "));

function inspectText(doc: {
  holds?: string;
  languages?: readonly { name: string }[];
  ports?: readonly { folder: string; language: string; maybe?: true }[];
  configs?: readonly string[];
  open?: string;
  report?: string;
  pairs: readonly string[];
  ready: readonly string[];
}): string {
  const lines = [
    `holds: ${doc.holds ?? ""}`,
    `languages: ${list((doc.languages ?? []).map((l) => l.name))}`,
    `ports: ${list((doc.ports ?? []).map((p) => `${p.folder} (${p.language}${p.maybe === true ? ", maybe" : ""})`))}`,
    `configs: ${list(doc.configs ?? [])}`,
  ];
  if (doc.open !== undefined) lines.push(`open rewrite: ${doc.open}`);
  if (doc.report !== undefined) lines.push(`last report: ${doc.report}`);
  lines.push(`pairs: ${doc.pairs.length} registered`);
  lines.push(`tools ready: ${list(doc.ready)}`);
  return `${lines.join("\n")}\n`;
}

export const inspectCommand: CommandSpec = {
  name: "inspect",
  summary: "show what REWA sees in this folder: files, languages, ports, configs, open rewrite, tools",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.inspect/1 JSON document.", example: "--json" }],
  examples: ["inspect", "inspect --json"],
  async run(flags, ctx) {
    const facts = folderFacts(ctx.cwd, homeOf(ctx.env));
    const { pairs, known } = knownLanguages(ctx);
    const report = await doctorFor(ctx);
    const ready = (report.ready ?? []).map((name) => known.find((l) => l.name === name)?.id ?? name);
    const doc = { schema: "rewa.inspect/1", ok: true, ...facts, pairs, known, ready };
    if (flags.json === true) ctx.io.out(`${JSON.stringify(doc, null, 2)}\n`);
    else ctx.io.out(inspectText(doc));
    return 0;
  },
};

export interface LanguageRow {
  id: string;
  name: string;
  kind: "kit" | "built-in" | "experimental";
  ready: boolean;
  missing: { tool: string; fix: string }[];
}

/** Every language of a kit or a registered pair, with the tools it still needs here. */
export function languageRows(ctx: CommandContext, checks: readonly { name: string; ok: boolean; fix?: string; problem?: string; languages?: readonly string[] }[]): LanguageRow[] {
  const ids: string[] = [];
  for (const l of LANGUAGES) if (!ids.includes(l.id)) ids.push(l.id);
  for (const pair of ctx.registry().names()) {
    for (const id of pair.split("->")) if (!ids.includes(id)) ids.push(id);
  }
  return ids.map((id): LanguageRow => {
    const name = languageName(id);
    const kind = kitOf(id) !== undefined ? "kit" : id === "rattle" ? "experimental" : "built-in";
    const own = checks.filter((c) => c.languages?.includes(name) === true);
    const missing = own
      .filter((c) => !c.ok)
      .map((c) => ({ tool: c.name, fix: c.fix ?? c.problem ?? "" }));
    return { id, name, kind, ready: own.length > 0 && missing.length === 0, missing };
  });
}

function languageLine(row: LanguageRow, widths: readonly number[]): string {
  const head = `${row.id.padEnd(widths[0]!)}  ${row.name.padEnd(widths[1]!)}  ${row.kind.padEnd(widths[2]!)}`;
  if (row.ready) return `${head}  ready`;
  const tools = row.missing.map((m) => m.tool).join(", ");
  const fixes = row.missing.map((m) => m.fix).filter((f) => f !== "").join("; ");
  return `${head}  missing ${tools}${fixes === "" ? "" : `: ${fixes}`}`;
}

export const languagesCommand: CommandSpec = {
  name: "languages",
  summary: "list every language REWA has an adapter for and whether it is ready here",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.languages/1 JSON document.", example: "--json" }],
  examples: ["languages", "languages --json"],
  async run(flags, ctx) {
    const report = await doctorFor(ctx);
    const rows = languageRows(ctx, report.checks);
    if (flags.json === true) {
      ctx.io.out(`${JSON.stringify({ schema: "rewa.languages/1", ok: true, languages: rows }, null, 2)}\n`);
      return 0;
    }
    const widths = [
      Math.max(...rows.map((r) => r.id.length)),
      Math.max(...rows.map((r) => r.name.length)),
      Math.max(...rows.map((r) => r.kind.length)),
    ];
    ctx.io.out(`${rows.map((r) => languageLine(r, widths)).join("\n")}\n`);
    return 0;
  },
};
