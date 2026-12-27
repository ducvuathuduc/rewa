// `rewa rewrite map`: how the parts of the project work together where no import shows it.

import { printMap } from "../../rewrite/links.js";
import { openRewrite } from "../../rewrite/state.js";
import type { CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";

export const REWRITE_MAP: CommandSpec = {
  name: "rewrite map",
  summary: "show the links between the parts of the project: requests, started programs, shared files, C functions and tables",
  flags: [
    { name: "repo", kind: "dir", value: "<dir>", description: "The project. Default: this folder, or the nearest one above it with an open rewrite.", example: "--repo ." },
    { name: "json", kind: "boolean", description: "Print one JSON document.", example: "--json" },
  ],
  examples: ["rewrite map", "rewrite map --json"],
  usesLlm: false,
  run: async (flags, ctx) => {
    try {
      const { text, json, exitCode } = printMap(ctx, openRewrite(ctx.cwd, flags.repo as string | undefined, ctx.product.cliName));
      ctx.io.out(flags.json === true ? `${JSON.stringify(json, null, 1)}\n` : text);
      return exitCode;
    } catch (error) {
      if (!(error instanceof CliStop)) throw error;
      ctx.io.err(`${ctx.product.cliName} rewrite map: ${error.message}\n`);
      return error.exitCode;
    }
  },
};
