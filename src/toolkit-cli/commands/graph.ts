// `rewa graph build | next` (tasks 4.2 to 4.4; Requirements 10, 11, 12).
//
// The graph is the Flat_Index: one JSON file with the facts of a contract and
// its check runs.

import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { ContractError, loadContract } from "../../rewa/contract.js";
import { candidateDigest, displayPath } from "../../rewa/digest.js";
import { buildFacts, type Facts, FLAT_SCHEMA, type PortEntry, type SeededEdge } from "../../rewa/graph/facts.js";
import {
  assembleNext,
  flatContracts,
  flatNext,
  flatPorts,
  flatResolve,
  type NextAnswer,
  type PortRow,
  selectCandidate,
} from "../../rewa/graph/next.js";
import { canonicalText, shellJoin } from "../../rewa/report.js";
import type { CommandContext, CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";
import { cliArgv } from "./check.js";

const EXAMPLE = "examples/date-fns-isvalid";
const FLAT = `${EXAMPLE}/rewa.flat.json`;

function readJson<T>(path: string, what: string): T {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (e) {
    throw new CliStop(2, `${what} ${path}: ${(e as Error).message}`);
  }
}

export const graphBuildCommand: CommandSpec = {
  name: "graph build",
  summary: "build a graph of functions, points and differences from a contract and its check runs",
  usesLlm: false,
  flags: [
    { name: "contract", kind: "file", value: "<file>", description: "The contract file.", required: true, example: `--contract ${EXAMPLE}/rewa.contract.json` },
    { name: "ports", kind: "file", value: "<file>", description: "List of the ports: variant, dir, origin, current, run (folder of the check run).", required: true, example: `--ports ${EXAMPLE}/ports.json` },
    { name: "seeded", kind: "file", value: "<file>", description: "Seeded control CALLS edges, labelled seeded in the graph.", example: `--seeded ${EXAMPLE}/seeded-controls.json` },
    { name: "flat", kind: "path", value: "<file.json>", description: "The graph file to write: the facts as JSON.", required: true, example: `--flat ${FLAT}` },
  ],
  examples: [`graph build --contract ${EXAMPLE}/rewa.contract.json --ports ${EXAMPLE}/ports.json --seeded ${EXAMPLE}/seeded-controls.json --flat ${FLAT}`],
  async run(flags, ctx) {
    let l;
    try {
      l = loadContract(flags.contract as string);
    } catch (e) {
      if (e instanceof ContractError) throw new CliStop(2, e.message);
      throw e;
    }
    const ports = readJson<{ ports: PortEntry[] }>(flags.ports as string, "port manifest").ports;
    const seeded = flags.seeded === undefined ? [] : readJson<{ edges: SeededEdge[] }>(flags.seeded as string, "seeded controls").edges;
    const t0 = Date.now();
    const { facts, calls } = buildFacts({ root: ctx.cwd, contract: l.contract, contractFile: displayPath(ctx.cwd, flags.contract as string), contractSha256: l.digest, ports, seeded });
    const factsMs = Date.now() - t0;
    const flatPath = flags.flat as string;
    const tmp = `${flatPath}.tmp-${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(facts, null, 1)}\n`);
    renameSync(tmp, flatPath);
    const lines = [
      `flat: ${displayPath(ctx.cwd, flatPath)}  ${statSync(flatPath).size} bytes  ${facts.nodes.length} nodes  ${facts.edges.length} edges`,
      `CALLS: ${calls.length} static from the source checkout, ${seeded.length} seeded controls`,
      `time: facts ${factsMs} ms (includes the CALLS extractor)`,
    ];
    ctx.io.out(`${lines.join("\n")}\n`);
    return 0;
  },
};

function openFlat(flags: Record<string, unknown>, ctx: CommandContext): Facts {
  const flatPath = (flags.flat as string | undefined) ?? resolve(ctx.cwd, FLAT);
  if (!existsSync(flatPath)) throw new CliStop(2, `Flat_Index ${flatPath} does not exist`);
  const facts = readJson<Facts>(flatPath, "Flat_Index");
  if (facts.schema !== FLAT_SCHEMA) throw new CliStop(2, `${flatPath} is not ${FLAT_SCHEMA}`);
  return facts;
}

export function renderNext(a: NextAnswer): string {
  const lines: string[] = [
    `graph next --caller ${a.caller}  candidate ${a.candidate.candidateDir} (${a.candidate.how}${a.candidate.port === null ? "" : `: Port ${a.candidate.port}`})`,
  ];
  if (a.note !== undefined) lines.push(`note: ${a.note}`);
  for (const it of a.items) {
    const via = it.hops === 0 ? "covers the caller itself" : `via ${it.path.callsites.join(" → ")} (${it.path.kinds.join(", ")}${it.path.seeded ? ", seeded control" : ""})`;
    lines.push(`${it.rank}. ${it.obligation} ${it.status} (${it.reasons.join(", ")}) ${it.criticality}${it.public ? " public" : ""} · ${via}${it.verified ? "" : ` · UNVERIFIED: confirm with ${it.confirmBy ?? "?"}`}`);
    if (it.witness !== undefined) {
      const inp = Array.isArray(it.witness.input) ? (it.witness.input as never[]).map((x) => canonicalText(x)).join(", ") : JSON.stringify(it.witness.input);
      const ex = it.witness.expected as { value?: never } | undefined;
      const ac = it.witness.actual as { value?: never } | undefined;
      lines.push(`   witness ${it.witness.evidence}${it.witness.historical ? " (historical, " + it.witness.from + ")" : ""}: input ${inp} ${it.witness.env}  expected ${canonicalText(ex?.value)}  actual ${canonicalText(ac?.value)}  ${it.witness.trace}`);
    }
    if (it.missing !== undefined) lines.push(`   missing: observe ${it.missing.observation}; ${it.missing.oracle}`);
    lines.push(`   replay: ${shellJoin(it.replay)}`);
  }
  if (a.items.length === 0) lines.push("no open Obligation is reachable from this caller on this Candidate");
  if (a.callerGap !== undefined) lines.push(`uncovered caller: ${a.callerGap.caller} calls ${a.callerGap.calls.join(", ")}. ${a.callerGap.reason} ${a.callerGap.check}`);
  if (a.passed.length > 0) lines.push(`passed on this Candidate: ${a.passed.join(", ")}`);
  if (a.budget.truncated) lines.push(`truncated at ${a.budget.cap} ${a.budget.unit}; continue with --cursor ${a.budget.cursor}`);
  return `${lines.join("\n")}\n`;
}

export const graphNextCommand: CommandSpec = {
  name: "graph next",
  summary: "name the open points behind one caller, the most important first",
  usesLlm: false,
  flags: [
    { name: "caller", kind: "string", value: "<id>", description: "Caller SourceUnit: <file>#<symbol>, or a symbol name that matches one unit.", required: true, example: "--caller format" },
    { name: "flat", kind: "file", value: "<file.json>", description: `The graph file; only read. Default: ${FLAT}.`, example: `--flat ${FLAT}` },
    { name: "port", kind: "string", value: "<variant>", description: "Use this stored Port's results as the current Status.", example: "--port legacy" },
    { name: "candidate", kind: "dir", value: "<dir>", description: "Folder of a port. When the graph knows it, its own differences come first; for a new port, the older differences to try.", example: "--candidate my-port" },
    { name: "history", kind: "boolean", description: "Also follow CALLS edges that are not current (stale revisions, seeded controls)." },
    { name: "cursor", kind: "int", value: "<n>", description: "Continue a truncated answer from this item.", example: "--cursor 2" },
    { name: "json", kind: "boolean", description: "Print one rewa.graph-answer/1 JSON document." },
  ],
  examples: ["graph next --caller format", `graph next --caller pkgs/core/src/format/index.ts#format --flat ${FLAT} --json`, "graph next --caller lightFormat"],
  async run(flags, ctx) {
    const facts = openFlat(flags, ctx);
    const caller = flags.caller as string;
    const ids = flatResolve(facts, caller);
    if (ids.length === 0) throw new CliStop(2, `no SourceUnit ${JSON.stringify(caller)} in the store`);
    if (ids.length > 1) throw new CliStop(2, `${ids.length} SourceUnits match ${JSON.stringify(caller)}: ${ids.join(", ")}`);
    const node = ids[0];
    const ports = flatPorts(facts) as unknown as PortRow[];
    let selected;
    try {
      const cdir = flags.candidate as string | undefined;
      selected = selectCandidate(ports, {
        ...(flags.port === undefined ? {} : { port: flags.port as string }),
        ...(cdir === undefined ? {} : { candidateDir: displayPath(ctx.cwd, cdir).startsWith("<outside>") ? cdir : displayPath(ctx.cwd, cdir), candidateSha256: candidateDigest(cdir).sha256 }),
      });
    } catch (e) {
      throw new CliStop(2, (e as Error).message);
    }
    const contract = flatContracts(facts)[0];
    const history = flags.history === true;
    const rows = flatNext(facts, { node, history });
    const answer = assembleNext({
      caller: node,
      rows,
      selected,
      contractFile: String(contract?.file ?? `${EXAMPLE}/rewa.contract.json`),
      cliArgv: cliArgv(ctx),
      ...(flags.cursor === undefined ? {} : { cursor: flags.cursor as number }),
    });
    ctx.io.out(flags.json === true ? `${JSON.stringify(answer, null, 2)}\n` : renderNext(answer));
    return 0;
  },
};
