// `rewa evidence show <id> --page <n>` (task 2.3; Requirement 4.8): one page
// of a root-cause group, from a check run directory. One clipped line per case:
// a generated input can be thousands of letters long, and `--json` has it whole.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Divergence } from "../../engine/types.js";
import { cut, example, nearDifference } from "../../port-project/package-gate.js";
import type { CommandSpec } from "../command.js";
import { fromHere } from "../gate-summary.js";
import { CliStop } from "../shared.js";
import { rewaRunsDir } from "./check.js";

export const PAGE_SIZE = 5;
const MAX_PAGE_SIZE = 50;
/** Longest call and longest outcome on a line. */
const TEXT_MAX = 80;
export const EVIDENCE_PAGE_SCHEMA = "rewa.evidence-page/1";

type Groups = Record<string, { obligation: string; class: string; cases: Divergence[] }>;
export type EvidenceGroups = Groups;

/** Page `page` (1-based) of a group, `pageSize` cases per page. Pages reassemble the group in order (Property 8). */
export function evidencePage(id: string, g: Groups[string], page: number, run: string, pageSize: number = PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(g.cases.length / pageSize));
  const cases = g.cases.slice((page - 1) * pageSize, page * pageSize).map((d) => ({
    input: d.case,
    env: { zone: d.zone, locale: d.locale },
    origin: d.origin,
    kind: d.kind,
    expected: d.source,
    actual: d.target,
  }));
  return { schema: EVIDENCE_PAGE_SCHEMA, evidence: id, obligation: g.obligation, class: g.class, run, page, pages, total: g.cases.length, cases };
}

/** `(8640000000000001)   original returns false, port returns true` */
function caseLine(d: Divergence, combos: number): string {
  const e = example("", d, false, combos);
  const [original, port] = nearDifference(e.original, e.port, TEXT_MAX);
  return `  ${cut(e.call, TEXT_MAX)}   original ${original}, port ${port}`.replace(/\r?\n/g, " ");
}

function pageText(id: string, g: Groups[string], page: number, size: number, file: string, more: string): string {
  const from = (page - 1) * size;
  const cases = g.cases.slice(from, from + size);
  const combos = new Set(g.cases.map((d) => `${d.zone} ${d.locale}`)).size;
  const range = g.cases.length <= size ? "" : `, ${from + 1} to ${from + cases.length}`;
  return [
    `${g.obligation}   ${g.class}   ${g.cases.length} ${g.cases.length === 1 ? "case" : "cases"}${range}`,
    "",
    ...cases.map((d) => caseLine(d, combos)),
    "",
    ...(from + size < g.cases.length ? [`Next page: rewa evidence show ${id} --page ${page + 1}${more}`] : []),
    `Whole values: add --json, or read ${file}`,
    "",
  ].join("\n");
}

function findRun(runsDir: string, id: string): { dir: string; groups: Groups } | undefined {
  if (!existsSync(runsDir)) return undefined;
  const dirs = readdirSync(runsDir)
    .map((n) => join(runsDir, n))
    .filter((d) => existsSync(join(d, "groups.json")))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const d of dirs) {
    const groups = JSON.parse(readFileSync(join(d, "groups.json"), "utf8")) as Groups;
    if (groups[id] !== undefined) return { dir: d, groups };
  }
  return undefined;
}

export const evidenceCommand: CommandSpec = {
  name: "evidence show",
  summary: "print the differing calls of one Witness group from a check run, five at a time",
  usesLlm: false,
  positional: "id",
  flags: [
    { name: "id", kind: "string", value: "<evidence-id>", description: "Evidence ID from a Check_Result, e.g. ev:date-fns.isValid.ts-go:ISVALID-RANGE-001:g1.", required: true, example: "--id ev:date-fns.isValid.ts-go:ISVALID-RANGE-001:g1" },
    { name: "page", kind: "int", value: "<n>", description: "1-based page. Default: 1.", example: "--page 1" },
    { name: "page-size", kind: "int", value: "<n>", description: `Cases per page, 1 to ${MAX_PAGE_SIZE}. Default: ${PAGE_SIZE}.`, example: "--page-size 20" },
    { name: "run", kind: "dir", value: "<dir>", description: "Check run directory. Default: the newest run under runs/ that holds the ID.", example: "--run runs/<run>" },
    { name: "runs-dir", kind: "path", value: "<dir>", description: "Where to look for runs. Default: runs/ under the working directory.", example: "--runs-dir runs" },
    { name: "json", kind: "boolean", description: "Print the page as JSON with every value whole." },
  ],
  examples: ["evidence show ev:date-fns.isValid.ts-go:ISVALID-RANGE-001:g1 --page 1"],
  async run(flags, ctx) {
    const id = flags.id as string;
    const page = (flags.page as number | undefined) ?? 1;
    if (page < 1) throw new CliStop(2, "--page must be 1 or more", true);
    const size = (flags["page-size"] as number | undefined) ?? PAGE_SIZE;
    if (size < 1 || size > MAX_PAGE_SIZE) throw new CliStop(2, `--page-size must be 1 to ${MAX_PAGE_SIZE}`, true);
    let found: { dir: string; groups: Groups } | undefined;
    if (flags.run !== undefined) {
      const f = join(flags.run as string, "groups.json");
      if (!existsSync(f)) throw new CliStop(2, `no groups.json in ${flags.run as string}`);
      const groups = JSON.parse(readFileSync(f, "utf8")) as Groups;
      if (groups[id] !== undefined) found = { dir: flags.run as string, groups };
    } else found = findRun(rewaRunsDir(flags, ctx), id);
    if (found === undefined) throw new CliStop(2, `no check run holds evidence ${id}; run \`check\` first or pass --run`);
    const p = evidencePage(id, found.groups[id], page, found.dir.split(/[\\/]/).pop() ?? "", size);
    if (page > p.pages) throw new CliStop(2, `page ${page} is past the last page ${p.pages}`);
    const same = [...(size === PAGE_SIZE ? [] : [` --page-size ${size}`]), ...(["run", "runs-dir"] as const).flatMap((f) => (flags[f] === undefined ? [] : [` --${f} "${fromHere(ctx.cwd, flags[f] as string)}"`]))].join("");
    ctx.io.out(flags.json === true ? `${JSON.stringify(p, null, 2)}\n` : pageText(id, found.groups[id]!, page, size, fromHere(ctx.cwd, join(found.dir, "groups.json")), same));
    return 0;
  },
};
