// What every rewrite command gives back: the text for a person or an agent, the
// same as data, and the exit code. The command line and the MCP tool print it.

import { isAbsolute, relative } from "node:path";
import type { CommandContext } from "../toolkit-cli/command.js";
import { fromHere } from "../toolkit-cli/gate-summary.js";
import type { PlannedPackage, Rewrite } from "./state.js";
import { asksToRun } from "./units.js";

export interface Answer {
  /** 0 done or passed, 1 a difference or a build error, 2 a wrong command, 3 something is missing or was not compared. */
  exitCode: number;
  text: string;
  json: object;
}

export const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The first names of a list, and how many more there are. */
export const few = (names: readonly string[], most = 5): string => (names.length <= most ? names.join(", ") : `${names.slice(0, most).join(", ")} and ${count(names.length - most, "more", "more")}`);

/** Lines without the empty ones at the end, each paragraph after one empty line. */
export const paragraphs = (...parts: readonly (readonly string[])[]): string => `${parts.filter((p) => p.length > 0).map((p) => p.join("\n")).join("\n\n")}\n`;

/** A rewrite command as it has to be typed in the current folder. */
export function command(ctx: CommandContext, root: string, words: string): string {
  const way = relative(root, ctx.cwd);
  const here = way === "" || (!way.startsWith("..") && !isAbsolute(way));
  const repo = fromHere(ctx.cwd, root);
  return `${ctx.product.cliName} rewrite ${words}${here ? "" : ` --repo ${/\s/.test(repo) ? JSON.stringify(repo) : repo}`}`;
}

/** A path below the project as seen from the current folder. */
export const here = (ctx: CommandContext, r: Pick<Rewrite, "root">, path: string): string => fromHere(ctx.cwd, `${r.root}/${path}`);

/** What gives a package to its writer. */
export const briefCommand = (ctx: CommandContext, r: Rewrite, p: PlannedPackage): string => command(ctx, r.root, `brief ${p.id}${asksToRun(r, p) ? " --approve" : ""}`);

export const checkCommand = (ctx: CommandContext, r: Rewrite, p: Pick<PlannedPackage, "id">): string => command(ctx, r.root, `check ${p.id} --approve`);
