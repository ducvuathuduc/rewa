// `rewa cache show` and `rewa cache clear`: the cache folder of this user, its
// size and its sub-folders. `clear` deletes only that folder, after a
// confirmation on a terminal or with --yes.

import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { homeOf } from "../../setup/trust.js";
import { cacheDir, folderSize } from "../../temp.js";
import type { CommandContext, CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";

/** The REWA cache folder of the user who runs the command. */
export function cacheRoot(ctx: Pick<CommandContext, "env">): string {
  return resolve(cacheDir(ctx.env, process.platform, homeOf(ctx.env)));
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

interface FolderRow {
  name: string;
  size: number;
}

function showCache(ctx: CommandContext, json: boolean): number {
  const path = cacheRoot(ctx);
  const exists = existsSync(path) && statSync(path).isDirectory();
  const folders: FolderRow[] = [];
  if (exists) {
    for (const name of readdirSync(path).sort()) {
      const at = join(path, name);
      try {
        if (statSync(at).isDirectory()) folders.push({ name, size: folderSize(at) });
      } catch {
        // Gone since the folder was listed.
      }
    }
  }
  const size = exists ? folderSize(path) : 0;
  if (json) {
    ctx.io.out(`${JSON.stringify({ path, exists, size, folders }, null, 2)}\n`);
    return 0;
  }
  const lines = [`cache folder: ${path}`, `size: ${sizeText(size)}`];
  if (!exists) lines.push("not created yet");
  for (const folder of folders) lines.push(`  ${folder.name}  ${sizeText(folder.size)}`);
  ctx.io.out(`${lines.join("\n")}\n`);
  return 0;
}

function refuseUnsafe(ctx: CommandContext, root: string): void {
  const home = resolve(homeOf(ctx.env));
  const cwd = resolve(ctx.cwd);
  const protectedPaths = [home, cwd];
  if (root === dirname(root) || protectedPaths.some((p) => p === root || p.startsWith(root + sep))) {
    throw new CliStop(2, `refusing to delete ${root}: it holds this home folder or this project.`);
  }
}

function ask(question: string): Promise<string | undefined> {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      done(answer);
    });
    rl.on("close", () => {
      if (!answered) done(undefined);
    });
  });
}

async function clearCache(flags: Record<string, unknown>, ctx: CommandContext): Promise<number> {
  const root = cacheRoot(ctx);
  refuseUnsafe(ctx, root);
  if (!existsSync(root)) {
    ctx.io.out(`nothing to delete: ${root}\n`);
    return 0;
  }
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new CliStop(2, `cache folder is not a folder: ${root}`);
  if (flags.yes !== true) {
    if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
      throw new CliStop(2, "cache clear needs --yes when this is not a terminal.", true);
    }
    const answer = await ask(`Delete ${root}? [y/N] `);
    if (answer === undefined || !/^(y|yes)$/i.test(answer.trim())) {
      ctx.io.out("cancelled. Nothing was deleted.\n");
      return 0;
    }
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  ctx.io.out(`deleted ${root}\n`);
  return 0;
}

export const cacheShowCommand: CommandSpec = {
  name: "cache show",
  summary: "show the cache folder of this user, its size and one line per sub-folder",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one JSON document {path, exists, size, folders}.", example: "--json" }],
  examples: ["cache show", "cache show --json"],
  async run(flags, ctx) {
    return showCache(ctx, flags.json === true);
  },
};

export const cacheClearCommand: CommandSpec = {
  name: "cache clear",
  summary: "delete the cache folder of this user",
  usesLlm: false,
  flags: [{ name: "yes", kind: "boolean", description: "Delete without asking. Required when this is not a terminal.", example: "--yes" }],
  examples: ["cache clear", "cache clear --yes"],
  async run(flags, ctx) {
    return clearCache(flags, ctx);
  },
};
