// Text normalizers for app runs. A normalizer applies only when the
// configuration lists it; the sandbox paths are always replaced, because each
// run has its own temporary folder.
//
// The timestamp and UUID patterns follow Go Anything's internal/app/normalize.go
// (MIT); REWA adds 13-digit epoch milliseconds (2001-09-09 to 2286-11-20), the
// form `Date.now()` prints.

import { isUtf8 } from "node:buffer";
import type { Normalizer } from "./config.js";

const TIMESTAMP =
  /\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{2} \d{4} \d{2}:\d{2}:\d{2} GMT[+-]\d{4}(?: \([^)\n]*\))?|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?|\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b|\b1\d{12}\b/g;
const UUID = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;

/** Spellings of a folder path a program may print: as given, with `/`, and with doubled `\`. */
export function pathForms(paths: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const p of paths) {
    forms.add(p);
    if (p.includes("\\")) {
      forms.add(p.replaceAll("\\", "/"));
      forms.add(p.replaceAll("\\", "\\\\"));
    }
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

export interface Redaction {
  /** Forms of the case's working folder, longest first; printed as `[CWD]`. */
  cwd: readonly string[];
  /** Forms of the sandbox root (temp and home live there); printed as `[SANDBOX]`. */
  root: readonly string[];
}

/** Bytes as the comparison sees them. Bytes that are not UTF-8 are kept unchanged. */
export function normalizeBytes(data: Buffer, redaction: Redaction, normalizers: readonly Normalizer[]): Buffer {
  if (data.length === 0 || !isUtf8(data)) return data;
  let text = data.toString("utf8");
  for (const f of redaction.cwd) text = text.split(f).join("[CWD]");
  for (const f of redaction.root) text = text.split(f).join("[SANDBOX]");
  if (normalizers.includes("crlf")) text = text.replaceAll("\r\n", "\n");
  if (normalizers.includes("timestamps")) text = text.replace(TIMESTAMP, "[TIME]");
  if (normalizers.includes("uuids")) text = text.replace(UUID, "[UUID]");
  return Buffer.from(text, "utf8");
}
