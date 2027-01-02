// `rewa keys`: the key table of the home screen as text or JSON. The rows come
// from src/tui/keys.ts, the same module the screen reads keys with.

import { KEY_BINDINGS } from "../../tui/keys.js";
import type { CommandSpec } from "../command.js";

export const keysCommand: CommandSpec = {
  name: "keys",
  summary: "show the key table for the home screen",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.keys/1 JSON document.", example: "--json" }],
  examples: ["keys", "keys --json"],
  async run(flags, ctx) {
    if (flags.json === true) {
      ctx.io.out(`${JSON.stringify({ schema: "rewa.keys/1", ok: true, keys: KEY_BINDINGS }, null, 2)}\n`);
      return 0;
    }
    const width = Math.max(...KEY_BINDINGS.map((binding) => binding.keys.length));
    ctx.io.out(`${KEY_BINDINGS.map((binding) => `${binding.keys.padEnd(width)}  ${binding.action}`).join("\n")}\n`);
    return 0;
  },
};
