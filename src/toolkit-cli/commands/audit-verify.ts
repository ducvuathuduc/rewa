// `audit verify`: check that nobody changed the log of a run (task 20.2;
// Requirements 18.8).
//
// Mirrors the MCP `audit_verify` tool: an intact chain prints "intact: yes"
// and exits 0; a broken link prints the first broken line number and exits 4.
// Makes no LLM or SIE call and writes no file.

import { AuditLog } from "../../audit.js";
import { EXIT } from "../../rewa/status.js";
import type { CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";

export const AUDIT_VERIFY_COMMAND = "audit verify";

export const auditVerifyCommand: CommandSpec = {
  name: AUDIT_VERIFY_COMMAND,
  summary: "check that nobody changed the log of a run",
  usesLlm: false,
  flags: [
    {
      name: "audit",
      kind: "file",
      value: "<file>",
      description: "The log file of the run (audit.jsonl).",
      required: true,
      example: "--audit runs/cli-1/audit.jsonl",
    },
  ],
  examples: [
    "audit verify --audit runs/cli-1/audit.jsonl",
    "audit verify --audit docs/evidence/pairs/ts-go/isValid/audit.jsonl",
  ],
  async run(flags, ctx) {
    const path = flags.audit as string;
    let v: ReturnType<typeof AuditLog.verifyChain>;
    try {
      v = AuditLog.verifyChain(path);
    } catch (e) {
      throw new CliStop(EXIT.usage, (e as Error).message);
    }
    if (v.ok) {
      ctx.io.out(`audit log: ${path}\nintact: yes\nlines: ${v.lines}\n`);
      return 0;
    }
    ctx.io.out(`audit log: ${path}\nintact: no\nbroken line: ${v.brokenLine}\nlines: ${v.lines}\n`);
    return EXIT.invalid;
  },
};
