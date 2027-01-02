// Signatures on a migration stage. `signStage` checks the stage, asks the
// person at the terminal, and records the SHA-256 of every artifact and
// evidence file the check covered. A later check marks a signed criterion as
// changed since signing when one of those files differs.
//
// Honest limit: a signature proves that a file was signed and has not changed
// since. It does not prove who signed it: an agent with a shell can fake a
// terminal. `status` shows every signature so a person can see them.

import { createInterface } from "node:readline";
import { CliStop } from "../toolkit-cli/shared.js";
import { type CheckOptions, type StageCheck, checkStage, signatureChangedFiles } from "./check.js";
import { MIGRATION_PATH, type MigrationRecord, type Signature, readRecord, writeRecord } from "./record.js";
import { STAGES, type StageName, criteriaOf, isStage } from "./stages.js";

export interface SignRequest {
  /** Who signs. */
  by: string;
  /** Why this person signs. */
  why: string;
  /** ISO 8601 time. Default: now. */
  now?: string;
}

export interface SignTerminal {
  stdin: { isTTY?: boolean };
  stdout: { isTTY?: boolean; write(text: string): unknown };
  /** Asks the person and resolves true for yes. */
  confirm(question: string): Promise<boolean>;
}

export interface SignOptions extends CheckOptions {
  /** For tests: replaces the real terminal. */
  terminal?: SignTerminal;
}

export interface SignedStage {
  stage: StageName;
  signature: Signature;
  record: MigrationRecord;
  check: StageCheck;
}

export interface SignatureSummary {
  stage: StageName;
  by: string;
  why: string;
  at: string;
  /** False when a covered file changed or is missing since signing. */
  intact: boolean;
  changedFiles: string[];
}

export interface MigrationStatus {
  /** The first stage without a valid signature, or undefined when every stage is signed. */
  stage: StageName | undefined;
  /** Criteria met in the current stage; in the last stage when every stage is signed. */
  met: number;
  /** Criteria of the current stage. */
  total: number;
  /** Criteria unmet in the current stage, one line each. */
  unmet: { id: string; line: string; manual: string }[];
  /** Every signature on record, in stage order. */
  signatures: SignatureSummary[];
  /** True when every stage has a valid signature. */
  done: boolean;
}

/**
 * Signs a stage as `by`. The stage must pass its criteria, except the second
 * signature that verify needs. Signing again as the same person replaces that
 * person's earlier signature on the stage.
 */
export async function signStage(root: string, stage: StageName, request: SignRequest, options: SignOptions = {}): Promise<SignedStage> {
  if (!isStage(stage)) throw new CliStop(2, `unknown stage ${JSON.stringify(stage)}; stages are ${STAGES.join(", ")}.`);
  const by = request.by.trim();
  const why = request.why.trim();
  if (by === "") throw new CliStop(2, "say who signs with a non-empty name.");
  if (why === "") throw new CliStop(2, "say why you sign with a non-empty reason.");
  const terminal = options.terminal ?? defaultTerminal();
  if (terminal.stdin.isTTY !== true || terminal.stdout.isTTY !== true) {
    throw new CliStop(2, "signing needs a terminal: standard input and output must both be a terminal.");
  }
  const record = readRecord(root);
  if (record === undefined) throw new CliStop(3, `no migration is recorded in ${MIGRATION_PATH}. Create it first.`);
  const check = await checkStage(root, record, stage, options);
  const blocking = check.unmet.filter((criterion) => !(stage === "verify" && criterion.id === "two-signatures"));
  if (blocking.length > 0) {
    const said = blocking.map((criterion) => `${criterion.id}: ${criterion.line}`).join("; ");
    throw new CliStop(3, `cannot sign ${stage}: ${blocking.length === 1 ? "1 criterion is" : `${blocking.length} criteria are`} unmet: ${said}`);
  }
  const total = criteriaOf(stage).length;
  const confirmed = await terminal.confirm(`Sign ${stage} as ${by}? ${check.met.length} of ${total} criteria are met. [y/N] `);
  if (!confirmed) throw new CliStop(3, `cancelled: nothing was signed for ${stage}.`);
  const signature: Signature = { by, why, at: request.now ?? new Date().toISOString(), files: { ...check.files } };
  const existing = record.stages[stage]?.signatures ?? [];
  const signatures = [...existing.filter((old) => old.by !== by), signature];
  const next: MigrationRecord = { ...record, stages: { ...record.stages, [stage]: { signatures } } };
  writeRecord(root, next);
  const count = Object.keys(signature.files).length;
  terminal.stdout.write(`Signed ${stage} as ${by} (${count} ${count === 1 ? "file" : "files"}).\n`);
  return { stage, signature, record: next, check };
}

/** The current stage, the criteria met there, and every signature on record. */
export async function status(root: string, record: MigrationRecord, options: CheckOptions = {}): Promise<MigrationStatus> {
  const signatures: SignatureSummary[] = [];
  const intactByStage = new Map<StageName, Signature[]>();
  for (const stage of STAGES) {
    const intact: Signature[] = [];
    for (const signature of record.stages[stage]?.signatures ?? []) {
      const changedFiles = signatureChangedFiles(root, stage, signature);
      const ok = changedFiles.length === 0;
      signatures.push({ stage, by: signature.by, why: signature.why, at: signature.at, intact: ok, changedFiles });
      if (ok) intact.push(signature);
    }
    intactByStage.set(stage, intact);
  }
  let current: StageName | undefined;
  for (const stage of STAGES) {
    const people = new Set((intactByStage.get(stage) ?? []).map((signature) => signature.by));
    const needed = stage === "verify" ? 2 : 1;
    if (people.size < needed) {
      current = stage;
      break;
    }
  }
  const checking = current ?? STAGES[STAGES.length - 1]!;
  const check = await checkStage(root, record, checking, options);
  return {
    stage: current,
    met: check.met.length,
    total: criteriaOf(checking).length,
    unmet: check.unmet.map((criterion) => ({ id: criterion.id, line: criterion.line, manual: criterion.manual })),
    signatures,
    done: current === undefined,
  };
}

function defaultTerminal(): SignTerminal {
  return {
    stdin: process.stdin,
    stdout: process.stdout,
    confirm(question: string): Promise<boolean> {
      return new Promise((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        let answered = false;
        rl.question(question, (answer) => {
          answered = true;
          rl.close();
          resolve(/^(?:y|yes)$/i.test(answer.trim()));
        });
        rl.on("close", () => {
          if (!answered) resolve(false);
        });
      });
    },
  };
}
