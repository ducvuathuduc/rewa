// `rewa statusline [items...]`: choose the footer items of the home screen and
// their order, saved as footer.items in project settings. With no item it
// prints the current list and the allowed items. An unknown item exits 2.

import { FOOTER_ITEMS, type FooterItem, loadSettings, setSetting } from "../../settings.js";
import type { CommandContext, CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";

export const STATUSLINE_COMMAND = "statusline";

const allowedText = (): string => FOOTER_ITEMS.join(", ");

/** Runs `rewa statusline ...` with the words after `statusline`. */
export async function runStatusline(argv: readonly string[], ctx: CommandContext): Promise<number> {
  try {
    return setOrShow(argv, ctx);
  } catch (e) {
    if (e instanceof CliStop) {
      const cli = ctx.product.cliName;
      ctx.io.err(`${cli} statusline: ${e.message}\n${e.usage ? `  ${cli} statusline --help\n` : ""}`);
      return e.exitCode;
    }
    throw e;
  }
}

function setOrShow(argv: readonly string[], ctx: CommandContext): number {
  let json = false;
  const words: string[] = [];
  for (const arg of argv) {
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg.startsWith("-")) throw new CliStop(2, `unknown flag ${arg}.`, true);
    words.push(arg);
  }
  const loaded = loadSettings({ cwd: ctx.cwd, env: ctx.env });
  let items: readonly FooterItem[] = loaded.settings["footer.items"];
  if (words.length > 0) {
    const raw = words.length === 1 && (words[0] === "none" || words[0] === "[]")
      ? []
      : words.flatMap((word) => word.split(/[\s,]+/)).filter((word) => word !== "");
    const unknown = raw.find((item) => !(FOOTER_ITEMS as readonly string[]).includes(item));
    if (unknown !== undefined) throw new CliStop(2, `unknown item ${JSON.stringify(unknown)}. Allowed items: ${allowedText()}.`);
    const result = setSetting("footer.items", raw, { scope: "project", cwd: ctx.cwd, env: ctx.env });
    if (!result.ok) throw new CliStop(2, result.reason);
    items = result.value as FooterItem[];
    for (const problem of loaded.problems) {
      if (problem.file === result.file) continue;
      ctx.io.err(`${ctx.product.cliName} statusline: ${problem.file}: ${problem.reason}\n`);
    }
  }
  if (json) {
    ctx.io.out(`${JSON.stringify({ schema: "rewa.statusline/1", ok: true, items, allowed: [...FOOTER_ITEMS] }, null, 2)}\n`);
    return 0;
  }
  ctx.io.out(`footer.items: ${items.length === 0 ? "(none)" : items.join(", ")}\n`);
  if (words.length === 0) ctx.io.out(`allowed: ${allowedText()}\n`);
  return 0;
}

export const statuslineCommand: CommandSpec = {
  name: STATUSLINE_COMMAND,
  summary: "choose which items the footer shows and in what order",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.statusline/1 JSON document.", example: "--json" }],
  examples: ["statusline", "statusline cwd version elapsed", "statusline none"],
  async run(flags, ctx) {
    return runStatusline(flags.json === true ? ["--json"] : [], ctx);
  },
};
