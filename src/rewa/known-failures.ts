// Known failures for `rewa check --known-failures <file.jsonl> --known-sha256 <hex>`.
// The owner pins the list by SHA-256. Each line names a failing case:
//   {"obligation": "ID", "input": [<Canonical>, ...], "reason"?: "..."}
// Matched failures are listed as known. The decision stays failed whatever
// matches: when every failure is known it is `failed` with `knownOnly: true`,
// never `passed`. Idea after Rust Anything src/known_failures.rs (MIT).

import { readFileSync } from "node:fs";
import { z } from "zod";
import { canonicalJson, sha256Hex } from "./canonical.js";
import type { CheckOutcome } from "./check.js";

export class KnownFailuresError extends Error {
  readonly exitCode = 2;
}

const line = z.object({ obligation: z.string().min(1), input: z.array(z.unknown()), reason: z.string().optional() }).strict();

export interface KnownFailures {
  file: string;
  sha256: string;
  keys: Set<string>;
}

const caseKey = (obligation: string, input: unknown): string => obligation + "\u0000" + canonicalJson(input);

/** Reads the list and checks it against the pinned digest. Throws KnownFailuresError (exit 2). */
export function loadKnownFailures(file: string, pinned: string): KnownFailures {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    throw new KnownFailuresError(`cannot read the known-failures file ${file}`);
  }
  const sha256 = sha256Hex(bytes);
  if (sha256 !== pinned.toLowerCase()) throw new KnownFailuresError(`the known-failures file has SHA-256 ${sha256}, not the pinned ${pinned}`);
  const keys = new Set<string>();
  for (const [i, text] of bytes.toString("utf8").split(/\r?\n/).entries()) {
    if (text.trim() === "") continue;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new KnownFailuresError(`known-failures line ${i + 1} is not JSON`);
    }
    const r = line.safeParse(raw);
    if (!r.success) throw new KnownFailuresError(`known-failures line ${i + 1}: expected {"obligation", "input", "reason"?}`);
    keys.add(caseKey(r.data.obligation, r.data.input));
  }
  return { file, sha256, keys };
}

export interface KnownSummary {
  file: string;
  sha256: string;
  /** Distinct failing (obligation, input) pairs that are listed. */
  matched: number;
  /** Distinct failing (obligation, input) pairs. */
  failing: number;
  /** Every failure is a listed divergence. The status is still failed. */
  knownOnly: boolean;
  /** Up to 20 matched cases. */
  cases: { obligation: string; input: unknown }[];
}

/** Which failures of a check are known. Only divergences can be known; a build, stub or nondeterminism failure never is. */
export function applyKnownFailures(out: Pick<CheckOutcome, "result" | "groups">, known: KnownFailures): KnownSummary {
  // A case can sit in more than one divergence group (and environment); count each input once.
  const seen = new Set<string>();
  let matched = 0;
  const cases: KnownSummary["cases"] = [];
  for (const g of Object.values(out.groups)) {
    for (const d of g.cases) {
      const k = caseKey(g.obligation, d.case);
      if (seen.has(k)) continue;
      seen.add(k);
      if (known.keys.has(k)) {
        matched++;
        if (cases.length < 20) cases.push({ obligation: g.obligation, input: d.case });
      }
    }
  }
  const failing = seen.size;
  const failed = out.result.obligations.filter((o) => o.status === "failed");
  const onlyDivergence = failed.every((o) => o.reasons.every((r) => r === "divergence"));
  const knownOnly = out.result.status === "failed" && failed.length > 0 && onlyDivergence && failing > 0 && matched === failing;
  return { file: known.file, sha256: known.sha256, matched, failing, knownOnly, cases };
}
