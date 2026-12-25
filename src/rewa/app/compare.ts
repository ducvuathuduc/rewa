// Field-by-field comparison of two app observations, with one short witness
// per differing field, such as `removed: data/in.txt (source) vs kept (candidate)`.

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import type { FileState } from "./snapshot.js";

export type AppField = "exit" | "stdout" | "stderr" | "removed" | "written" | "modified";

export interface Difference {
  field: AppField;
  /** The path, for file fields. */
  path?: string;
  witness: string;
}

/** The parts of an observation the comparison reads. */
export interface Comparable {
  exit: string;
  stdout: Buffer;
  stderr: Buffer;
  effects: { written: Map<string, FileState>; modified: Map<string, FileState>; removed: readonly string[] };
}

const SHOW = 80;
const show = (s: string): string => JSON.stringify(s.length > SHOW ? s.slice(0, SHOW) + "…" : s);
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

/** The first line that differs, or the digests when the bytes are not text. Undefined when equal. */
export function textWitness(a: Buffer, b: Buffer, labels: readonly [string, string]): string | undefined {
  if (a.equals(b)) return undefined;
  const [la, lb] = labels;
  if (!isUtf8(a) || !isUtf8(b)) return `bytes differ: sha256 ${sha(a).slice(0, 12)} (${la}) vs ${sha(b).slice(0, 12)} (${lb})`;
  const x = a.toString("utf8").split("\n");
  const y = b.toString("utf8").split("\n");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    const side = (l: string | undefined) => (l === undefined ? "end of output" : show(l));
    return `line ${i + 1}: ${side(x[i])} (${la}) vs ${side(y[i])} (${lb})`;
  }
  return `bytes differ (${la} vs ${lb})`;
}

function fileWitness(a: FileState, b: FileState, labels: readonly [string, string]): string | undefined {
  if (a.sha256 === b.sha256) return undefined;
  if (a.bytes !== undefined && b.bytes !== undefined) return textWitness(a.bytes, b.bytes, labels);
  return `sha256 ${a.sha256.slice(0, 12)} (${labels[0]}) vs ${b.sha256.slice(0, 12)} (${labels[1]})`;
}

/** Every difference between `a` and `b`, in field order. `labels` name the two sides. */
export function compareObservations(a: Comparable, b: Comparable, labels: readonly [string, string]): Difference[] {
  const [la, lb] = labels;
  const out: Difference[] = [];
  if (a.exit !== b.exit) out.push({ field: "exit", witness: `exit: ${a.exit} (${la}) vs ${b.exit} (${lb})` });
  for (const field of ["stdout", "stderr"] as const) {
    const w = textWitness(a[field], b[field], labels);
    if (w !== undefined) out.push({ field, witness: `${field} ${w}` });
  }
  const ra = new Set(a.effects.removed);
  const rb = new Set(b.effects.removed);
  for (const p of [...new Set([...ra, ...rb])].sort()) {
    if (ra.has(p) && !rb.has(p)) out.push({ field: "removed", path: p, witness: `removed: ${p} (${la}) vs kept (${lb})` });
    else if (!ra.has(p) && rb.has(p)) out.push({ field: "removed", path: p, witness: `removed: ${p} (${lb}) vs kept (${la})` });
  }
  for (const field of ["written", "modified"] as const) {
    const ma = a.effects[field];
    const mb = b.effects[field];
    for (const p of [...new Set([...ma.keys(), ...mb.keys()])].sort()) {
      const x = ma.get(p);
      const y = mb.get(p);
      if (x !== undefined && y === undefined) out.push({ field, path: p, witness: `${field}: ${p} (${la}) vs not ${field} (${lb})` });
      else if (x === undefined && y !== undefined) out.push({ field, path: p, witness: `${field}: ${p} (${lb}) vs not ${field} (${la})` });
      else if (x !== undefined && y !== undefined) {
        const w = fileWitness(x, y, labels);
        if (w !== undefined) out.push({ field, path: p, witness: `${field}: ${p} ${w}` });
      }
    }
  }
  return out;
}
