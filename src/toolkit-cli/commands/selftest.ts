// `rewa selftest`: prove on this machine that REWA rejects planted wrong
// candidates and accepts a correct one.

import { runSelftest } from "../../rewa/selftest.js";
import type { CommandSpec } from "../command.js";

export const selftestCommand: CommandSpec = {
  name: "selftest",
  summary: "plant wrong candidates and one correct candidate, run each through REWA and report which were caught; exit 0 all caught, 1 a plant was missed, 3 a plant was skipped",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.selftest/1 JSON document; progress goes to stderr." }],
  examples: ["selftest", "selftest --json"],
  async run(flags, ctx) {
    const r = await runSelftest((l) => ctx.io.err(l + "\n"));
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    const lines = [`REWA selftest   ${r.decision.toUpperCase()}   ${r.plants.filter((p) => p.caught === true).length}/${r.plants.length} plants got the expected decision`];
    for (const p of r.plants)
      lines.push(`${p.caught === true ? "ok  " : p.caught === null ? "skip" : "MISS"}   ${p.plant}   expected ${p.expected}, observed ${p.observed}   ${p.ms} ms`);
    ctx.io.out(lines.join("\n") + "\n");
    return r.exitCode;
  },
};
