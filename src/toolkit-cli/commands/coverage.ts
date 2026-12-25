// `rewa coverage`: boundary constants of each contract entry that no recorded
// case reaches at c-1, c or c+1, and fixture lines that would.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Canonical } from "../../engine/canonical.js";
import { parseTrace } from "../../engine/trace-codec.js";
import { type BoundaryGap, EXTRA_VALUES, boundaryGaps, comparisonConstants, numberKey, parameterCount, proposedFixture, recordedNumbers } from "../../rewa/boundaries.js";
import { ContractError, loadContract } from "../../rewa/contract.js";
import type { CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";

export interface EntryCoverage {
  entry: string;
  obligations: string[];
  constants: number;
  recordedCases: number;
  gaps: BoundaryGap[];
  /** Extra values (MAX_SAFE_INTEGER +-1, -0, NaN) no recorded case uses; only for entries with numeric comparisons. */
  extras: string[];
  fixture: string[];
  skipped?: string;
}

const show = (v: number): string => numberKey(v) === "nan" ? "NaN" : numberKey(v);

export const coverageCommand: CommandSpec = {
  name: "coverage",
  summary: "list comparison constants of each contract entry with no recorded case at c-1, c or c+1 and propose fixture lines",
  usesLlm: false,
  flags: [
    { name: "contract", kind: "file", value: "<file>", description: "Contract JSON (rewa.contract/1).", required: true, example: "--contract rewa.contract.json" },
    { name: "fixture-out", kind: "path", value: "<file>", description: "Write the proposed fixture lines (JSONL) here.", example: "--fixture-out boundaries.jsonl" },
    { name: "json", kind: "boolean", description: "Print one rewa.coverage/1 JSON document." },
  ],
  examples: ["coverage --contract rewa.contract.json", "coverage --contract rewa.contract.json --fixture-out boundaries.jsonl --json"],
  async run(flags, ctx) {
    let contract;
    try {
      contract = loadContract(flags.contract as string).contract;
    } catch (e) {
      if (e instanceof ContractError) throw new CliStop(2, e.message);
      throw e;
    }
    const repo = resolve(ctx.cwd, contract.source.repo);
    const entries = new Map<string, typeof contract.obligations>();
    for (const ob of contract.obligations) entries.set(ob.entry, [...(entries.get(ob.entry) ?? []), ob]);
    const rows: EntryCoverage[] = [];
    for (const [entry, obs] of entries) {
      const hash = entry.lastIndexOf("#");
      const file = hash < 0 ? entry : entry.slice(0, hash);
      const symbol = hash < 0 ? undefined : entry.slice(hash + 1);
      const row: EntryCoverage = { entry, obligations: obs.map((o) => o.id), constants: 0, recordedCases: 0, gaps: [], extras: [], fixture: [] };
      rows.push(row);
      if (!["typescript", "javascript"].includes(contract.source.language)) {
        row.skipped = "the boundary scan reads TypeScript and JavaScript sources only";
        continue;
      }
      const path = join(repo, ...file.split("/"));
      if (!existsSync(path)) {
        row.skipped = `entry file ${file} does not exist in ${contract.source.repo}`;
        continue;
      }
      const code = readFileSync(path, "utf8");
      const boundaries = comparisonConstants(code, file, symbol);
      row.constants = boundaries.length;
      const args: Canonical[] = [];
      let template: Canonical[] | undefined;
      for (const ob of obs) {
        if (ob.oracle === null) continue;
        const trace = resolve(ctx.cwd, ob.oracle.path);
        if (!existsSync(trace)) continue;
        const parsed = parseTrace(readFileSync(trace));
        if (!parsed.ok) continue;
        for (const e of parsed.entries) {
          row.recordedCases++;
          template ??= e.args;
          args.push(...e.args);
        }
      }
      const recorded = recordedNumbers(args);
      row.gaps = boundaryGaps(boundaries, recorded);
      const extras = boundaries.length === 0 ? [] : EXTRA_VALUES.filter((v) => !recorded.has(numberKey(v)));
      row.extras = extras.map(show);
      row.fixture = proposedFixture(row.gaps, extras, symbol === undefined ? 0 : parameterCount(code, file, symbol), template);
    }
    const fixture = [...new Set(rows.flatMap((r) => r.fixture))];
    const out = flags["fixture-out"] as string | undefined;
    if (out !== undefined && fixture.length > 0) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, fixture.join("\n") + "\n");
    }
    const constants = rows.reduce((n, r) => n + r.constants, 0);
    const gaps = rows.reduce((n, r) => n + r.gaps.length, 0);
    if (flags.json) {
      ctx.io.out(JSON.stringify({ schema: "rewa.coverage/1", contract: contract.id, constants, gaps, entries: rows, ...(out && fixture.length ? { fixtureOut: out } : {}) }, null, 2) + "\n");
      return 0;
    }
    const lines = [`REWA coverage   ${constants} boundary ${constants === 1 ? "constant" : "constants"}, ${gaps} without a recorded case at c-1, c or c+1`];
    for (const r of rows) {
      lines.push(`${r.obligations.join(",")}   ${r.entry}   ${r.recordedCases} recorded cases`);
      if (r.skipped) lines.push(`  skipped   ${r.skipped}`);
      for (const g of r.gaps) lines.push(`  line ${g.line}   ${g.text}   missing ${g.missing.map(show).join(", ")}`);
      if (r.extras.length) lines.push(`  extra   missing ${r.extras.join(", ")}`);
    }
    if (out !== undefined) lines.push(fixture.length ? `Proposed fixture   ${out}   (${fixture.length} lines)` : "Proposed fixture   nothing to add");
    ctx.io.out(lines.join("\n") + "\n");
    return 0;
  },
};
