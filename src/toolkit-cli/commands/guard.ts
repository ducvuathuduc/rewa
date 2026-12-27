import { join } from "node:path";
import type { CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";
import { acceptCandidate } from "../../rewa/guard.js";

export const guardCommand: CommandSpec = {
  name: "guard accept",
  positional: "candidate",
  summary: "compare a repaired port with the best one so far and keep the better one",
  usesLlm: false,
  flags: [
    {name: "candidate", kind: "dir", required: true, value: "<dir>", description: "Folder of the repaired port."},
    {name: "suite", kind: "string", value: "<id>", description: "date (default), escape, integer or float."},
    {name: "target", kind: "string", value: "<language>", description: "go (default), rust, python or cargo."},
    {name: "member", kind: "string", value: "<name>", description: "Cargo workspace package."},
    {name: "held-out", kind: "file", value: "<file>", description: "Trusted reviewer cases and sequences, using the review challenge format."},
    {name: "protect", kind: "file", value: "<file>", description: "Additional owner-controlled file to pin in the store."},
    {name: "store", kind: "path", value: "<dir>", description: "Folder that keeps the best version of this port. Default: repair-guard in the runs folder."},
    {name: "runs-dir", kind: "path", value: "<dir>", description: "Parent of the default repair-guard store."},
    {name: "retention", kind: "string", value: "<mode>", description: "case (default): refuse a repair that breaks anything the best version did right. count: compare only the number of failures. Fixed for each store."},
  ],
  examples: ["guard accept review/date/good --store ../date-guard"],
  async run(flags, ctx) {
    const suite = flags.suite ?? "date", target = flags.target ?? "go";
    if (suite !== "date" && suite !== "escape" && suite !== "integer" && suite !== "float")
      throw new CliStop(2, "Choose --suite date, escape, integer or float.", true);
    if (target !== "go" && target !== "rust" && target !== "python" && target !== "cargo")
      throw new CliStop(2, "Choose --target go, rust, python or cargo.", true);
    const retention = flags.retention ?? "case";
    if (retention !== "case" && retention !== "count")
      throw new CliStop(2, "Choose --retention case or count.", true);
    try {
      const result = acceptCandidate({
        suite, target, candidate: String(flags.candidate),
        store: flags.store as string | undefined ?? join(ctx.runsDir, "repair-guard"),
        member: flags.member as string | undefined,
        heldOut: flags["held-out"] as string | undefined,
        protect: flags.protect as string | undefined,
        retention,
      });
      ctx.io.out(JSON.stringify(result) + "\n");
      return result.accepted ? 0 : 1;
    } catch (error) {
      throw new CliStop(3, (error as Error).message, false);
    }
  },
};
