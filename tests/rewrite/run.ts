// Runs rewrite commands in a project of its own, in this process or in one more: two agents are two processes.

import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect } from "vitest";
import { type DefaultRegistry, createDefaultRegistry } from "../../src/adapters/index.js";
import { REWA } from "../../src/product.js";
import type { Answer } from "../../src/rewrite/answer.js";
import { HOME, type State, writeJson } from "../../src/rewrite/state.js";
import { type RewriteArgs, rewriteTool } from "../../src/rewrite/tool.js";
import type { CommandContext } from "../../src/toolkit-cli/command.js";
import { newRunId } from "../../src/toolkit-cli/shared.js";
import { project } from "./project.js";

const registry = createDefaultRegistry();
/** A record of a run must not lie in the project it is about. */
const runsDir = mkdtempSync(join(tmpdir(), "rewa-rewrite-runs-"));
const roots = [runsDir];
afterAll(() => {
  registry.disposeAll();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

export const context = (cwd: string, more: Partial<CommandContext> = {}): CommandContext =>
  ({ io: { out: () => undefined, err: () => undefined }, product: REWA, cwd, env: process.env, registry: () => registry, runsDir, newRunId, services: {}, ...more }) as CommandContext;

const FIXTURES = join(import.meta.dirname, "../fixtures/rewrite");
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const url = (file: string): string => JSON.stringify(pathToFileURL(join(import.meta.dirname, "../../src", file)).href);
const ONE_COMMAND = `
import { rewriteTool } from ${url("rewrite/tool.ts")};
import { createDefaultRegistry } from ${url("adapters/index.ts")};
import { REWA } from ${url("product.ts")};
import { newRunId } from ${url("toolkit-cli/shared.ts")};
const registry = createDefaultRegistry();
const cwd = process.cwd();
const answer = await rewriteTool(JSON.parse(process.argv[1]), { io: { out() {}, err() {} }, product: REWA, cwd, env: process.env, registry: () => registry, runsDir: ${JSON.stringify(runsDir)}, newRunId, services: {} });
registry.disposeAll();
process.stdout.write(JSON.stringify(answer), () => process.exit(0));
`;

export interface Place {
  root: string;
  /** One command in this process, and what it prints. */
  rewa(action: RewriteArgs["action"], args?: Omit<RewriteArgs, "action">, more?: Partial<CommandContext>): Promise<Answer>;
  /** The same command in a process of its own. */
  apart(action: RewriteArgs["action"], args?: Omit<RewriteArgs, "action">): Promise<Answer>;
  write(file: string, text: string): void;
  read(file: string): string;
  /** Changes the stored state, for what takes hours or many checks. */
  state(edit?: (state: State) => void): State;
}

/** A new project with these files, or with a copy of the fixture called so. */
export function place(files: Record<string, string> | string): Place {
  const root = typeof files === "string" ? mkdtempSync(join(tmpdir(), "rewa-rewrite-")) : project(files);
  roots.push(root);
  if (typeof files === "string") cpSync(join(FIXTURES, files), root, { recursive: true });
  const stored = join(root, HOME, "state.json");
  const read = (file: string): string => readFileSync(join(root, file), "utf8");
  return {
    root,
    read,
    rewa: (action, args = {}, more = {}) => rewriteTool({ ...args, action }, context(root, more)),
    apart: (action, args = {}) =>
      new Promise((done, fail) => {
        const child = spawn(process.execPath, ["--import", TSX, "--input-type=module", "-e", ONE_COMMAND, JSON.stringify({ ...args, action })], { cwd: root, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        child.stdout.on("data", (d: Buffer) => out.push(d));
        child.stderr.on("data", (d: Buffer) => err.push(d));
        child.on("close", () => {
          try {
            done(JSON.parse(Buffer.concat(out).toString("utf8")) as Answer);
          } catch {
            fail(new Error(`no answer: ${Buffer.concat(err).toString("utf8")}`));
          }
        });
      }),
    write(file, text) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    },
    state(edit) {
      const state = JSON.parse(readFileSync(stored, "utf8")) as State;
      if (edit !== undefined) {
        edit(state);
        writeJson(stored, state);
      }
      return state;
    },
  };
}

/** The default registry with other answers to some questions. */
export const answering = (other: Partial<Record<keyof DefaultRegistry, unknown>>) => ({ registry: () => Object.assign(Object.create(registry), other) as DefaultRegistry });
/** No question to a compiler, so a start takes no time and gives the same everywhere. */
export const QUICK = answering({ checkToolchains: async () => [{ adapter: "target", version: "tool 9.8.7" }] });

/** A project whose rewrite is open. */
export async function opened(files: Record<string, string> | string, to = "rust"): Promise<Place> {
  const at = place(files);
  const { exitCode, text } = await at.rewa("start", { to }, QUICK);
  expect(exitCode, text).toBe(0);
  return at;
}

/** What a writer does: puts the files of a package from a right port in place. */
export function written(at: Place, port: string, id: string): void {
  const plan = JSON.parse(at.read(`${HOME}/plan.json`)) as { out: string; packages: { id: string; files: { to: string }[] }[] };
  for (const f of plan.packages.find((p) => p.id === id)!.files) at.write(f.to, readFileSync(join(FIXTURES, port, f.to.slice(plan.out.length + 1)), "utf8"));
}

/** The files that compare the finished `shop`: the original with its own command, the port with the words that `start` printed. */
export function program(at: Place, started: string): void {
  const candidate = JSON.parse(`{${/"candidate" the port: (.*)\.$/m.exec(started)![1]}}`) as object;
  at.write("rewa.app.json", JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "--import", TSX, "main.ts"] }, candidate, fresh: [], normalize: ["crlf"], cases: "cases.jsonl" }));
  const cases = [["empty"], ["two", "$", "apple 1.5 x 3", "pear 0.25 x 12"], ["wrong", "$", "x"]];
  at.write("cases.jsonl", cases.map(([name, ...args]) => `${JSON.stringify({ name, args, stdin: "" })}\n`).join(""));
}
