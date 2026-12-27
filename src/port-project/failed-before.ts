// Inputs that a port once answered wrongly. Some of the random inputs follow
// from the text of the port, so after a repair the one that showed the mistake
// might not come again. Every later check of the function tries it once more.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Canonical } from "../engine/canonical.js";
import { decodeCanonical, encodeCanonical } from "../engine/trace-codec.js";
import type { Divergence, UnitSignature } from "../engine/types.js";

/** Inputs kept for each function, the newest first, and the longest text of one. */
const MOST = { inputs: 40, length: 20_000 };

interface Kept {
  function: string;
  /** The types they were made for: a function that takes something else now cannot use them. */
  types: string;
  inputs: string[];
}

export interface FailedBefore {
  inputs(sig: UnitSignature): Canonical[][];
  keep(sig: UnitSignature, divergences: readonly Divergence[]): void;
}

/** The memory of one language pair in the folder `dir`, with one file for each function. A folder that cannot be written keeps nothing. */
export function failedBefore(dir: string, pair: string): FailedBefore {
  const nameOf = (sig: UnitSignature): string => `${pair} ${sig.unit.file}#${sig.unit.symbol}`;
  const fileOf = (sig: UnitSignature): string => join(dir, `${createHash("sha256").update(nameOf(sig)).digest("hex").slice(0, 24)}.json`);
  const typesOf = (sig: UnitSignature): string => JSON.stringify(sig.params.map((p) => p.type));
  const read = (sig: UnitSignature): string[] => {
    try {
      const kept = JSON.parse(readFileSync(fileOf(sig), "utf8")) as Kept;
      return kept.types === typesOf(sig) ? kept.inputs : [];
    } catch {
      return [];
    }
  };
  return {
    inputs: (sig) => read(sig).flatMap((text) => {
      const args = decodeCanonical(text);
      return args.t === "list" && args.v.length === sig.params.length ? [args.v] : [];
    }),
    keep(sig, divergences) {
      const texts = divergences.filter((d) => d.origin === "generated" && d.target.kind !== "missing").map((d) => encodeCanonical({ t: "list", v: d.case })).filter((t) => t.length <= MOST.length);
      if (texts.length === 0) return;
      const inputs = [...new Set([...texts.sort((a, b) => a.length - b.length).slice(0, MOST.inputs / 2), ...read(sig)])].slice(0, MOST.inputs);
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(fileOf(sig), `${JSON.stringify({ function: nameOf(sig), types: typesOf(sig), inputs } satisfies Kept, null, 1)}\n`);
      } catch {
        // The check itself says the same without it.
      }
    },
  };
}
