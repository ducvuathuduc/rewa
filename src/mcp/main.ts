#!/usr/bin/env node
/**
 * MCP_Server entry (`rewa-mcp`; task 15.1; Requirements 13.1, 13.9).
 *
 * Usage: rewa-mcp [--approve] [--tools core|all] [--runs-dir <dir>] [--help]
 *
 *   --approve         allow the gated writes of record, replay, fuzz, gate and review
 *                     for this server process. The only source of write
 *                     approval: an approval field in tool-call arguments is
 *                     ignored (Requirement 13.9).
 *   --runs-dir <dir>  parent of the session Audit_Log and the engine run
 *                     directories (default ~/.rewa/runs). Must not be
 *                     inside a source checkout the tools run on.
 *
 * Speaks MCP over stdio. stdout carries protocol messages only; every
 * diagnostic, including any console.log from a dependency, goes to stderr
 * (Requirement 13.1).
 */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packageVersion } from "../toolkit-cli.js";
import { DEFAULT_RUNS_DIR, defaultMaxParallel, mcpServerName, startStdioServer } from "./server.js";

const NAME = mcpServerName();

export interface McpArgs {
  approved: boolean;
  uuidRoot?: string;
  project?: {root:string,digest:string};
  runsDir: string;
  /** Process-isolated tool calls at once (`--max-parallel`). */
  maxParallel?: number;
  tools: "core" | "all";
  help: boolean;
}

export function usage(): string {
  return `Usage: ${NAME} [--approve] [--tools core|all] [--runs-dir <dir>] [--max-parallel <n>] [--help]\n\n`
    + "  --approve         Allow the tools that run code (rewrite, gate, compare and, with --tools all, record, replay, fuzz, review, guard, project, check, app_replay, web_check and selftest).\n"
    + "  --tools <set>     core (default): rewrite, plan, gate, compare and doctor. all: every tool.\n"
    + "  --uuid-go-root <dir>  Allow the fixed UUID verification in this trusted checkout only.\n"
    + "  --go-project <dir> <digest>  Trust this checkout at this source digest: gate may run it and the port inside it.\n"
    + "  --runs-dir <dir>  Directory for session logs, engine runs and review receipts.\n"
    + `  --max-parallel <n>  Tool calls that run code at once, each in its own process (1 to 64). Default ${defaultMaxParallel()}.\n`
    + "  --help            Show this help.\n";
}

/** Parses the start options; throws on an unknown flag or a missing value. */
export function parseMcpArgs(argv: readonly string[], cwd: string = process.cwd()): McpArgs {
  const out: McpArgs = { approved: false, runsDir: DEFAULT_RUNS_DIR, tools: "core", help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--approve") out.approved = true;
    else if (a === "--go-project") {
      const root=argv[++i],digest=argv[++i];
      if(!root||root.startsWith("--")||out.project||!/^[0-9a-f]{64}$/.test(digest??""))throw Error("Expected one project root and source digest");
      out.project={root:resolve(cwd,root),digest};
    }
    else if (a === "--uuid-go-root") {
      const path = argv[++i];
      if (!path || path.startsWith("--") || out.uuidRoot) throw new Error("Specify one trusted UUID directory");
      out.uuidRoot = resolve(cwd, path);
    }
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--tools") {
      const v = argv[++i];
      if (v !== "core" && v !== "all") throw new Error("--tools needs core or all");
      out.tools = v;
    }
    else if (a === "--max-parallel") {
      const v = argv[++i];
      if (v === undefined || !/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 64) throw new Error("--max-parallel needs a whole number from 1 to 64");
      out.maxParallel = Number(v);
    }
    else if (a === "--runs-dir") {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new Error("--runs-dir needs a value");
      out.runsDir = resolve(cwd, v);
      i++;
    } else throw new Error(`unknown option: ${a}`);
  }
  return out;
}

export async function main(argv: readonly string[]): Promise<number> {
  // Keep stdout for protocol messages only.
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  let args: McpArgs;
  try {
    args = parseMcpArgs(argv);
  } catch (e) {
    process.stderr.write(`${NAME}: ${(e as Error).message}\n${usage()}`);
    return 2;
  }
  if (args.help) {
    process.stderr.write(usage());
    return 0;
  }
  const mcp = await startStdioServer({ approved: args.approved, tools: args.tools, project:args.project, uuidRoot: args.uuidRoot, runsDir: args.runsDir, version: packageVersion(), ...(args.maxParallel === undefined ? {} : { maxParallel: args.maxParallel }) });
  process.stderr.write(`${NAME}: listening on stdio; session Audit_Log ${mcp.session.filePath}; write approval ${args.approved ? "on (--approve)" : "off"}\n`);
  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    mcp
      .close()
      .catch((e: unknown) => process.stderr.write(`${NAME}: shutdown: ${(e as Error).message}\n`))
      .finally(() => process.exit(0));
  };
  process.stdin.on("end", shutdown);
  process.stdin.on("close", shutdown);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return 0;
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code !== 0) process.exitCode = code;
    },
    (e: unknown) => {
      process.stderr.write(`${NAME}: ${(e as Error).message}\n`);
      process.exitCode = 1;
    },
  );
}
