// Pieces shared by the four P0 Adapter_Pairs (task 13.1; Requirements 2.6, 9.1, 11.1;
// design "Type_Map and Error_Map for the four P0 pairs").
//
// Integer widths of the target types and the source scanners, wrapped to the
// engine's Scanner shape (Requirement 6.5). The Type_Map and Error_Map tables
// themselves live in each pair module, one table per pair, as the design lists them.

import type { Scanner } from "../../engine/refuse.js";
import { pythonCommand } from "../lang/python.js";
import { scanNodeUnit } from "../scan/node.js";
import { scanPythonUnit } from "../scan/python.js";
import type { NondeterminismSignal } from "../scan/signal.js";
import type { Canonical } from "../../engine/canonical.js";
import type { CanonicalType } from "../../engine/types.js";
import type { IntRange, SourceAdapter } from "../types.js";

/** Go `int64`: -2^63 .. 2^63-1. */
export const GO_INT64_RANGE: IntRange = { min: "-9223372036854775808", max: "9223372036854775807" };

/**
 * A TypeScript integer kept exact as `number`: -(2^53-1) .. 2^53-1. A port that
 * uses `bigint` for wider values still passes, because an integer outside the
 * range is a Divergence only when the target value differs (Requirement 8.8).
 */
export const TS_SAFE_INT_RANGE: IntRange = { min: "-9007199254740991", max: "9007199254740991" };

/**
 * What a search of the source found, for the engine. A random number is no reason to stop: a salt or a key that never
 * shows changes no answer. The recorder calls the original in two processes, which have other ones, and tells when it shows.
 */
const toScanSignals = (signals: readonly NondeterminismSignal[]) =>
  signals.filter((s) => s.kind !== "random").map((s) => ({ kind: s.kind, file: s.file, line: s.line, detail: s.source }));

/** Scanner for TypeScript and JavaScript source Units (static, never runs the code). */
export const nodeScanner: Scanner = (repoRoot, signature) => toScanSignals(scanNodeUnit(repoRoot, signature.unit));

/** Scanner for Python source Units; the interpreter is read when the scan runs, as the source adapter does. */
export const pythonScanner: Scanner = async (repoRoot, signature) =>
  toScanSignals(await scanPythonUnit(repoRoot, signature.unit, { python: pythonCommand(process.env, process.platform, repoRoot) }));

const holdsMembers = (t: CanonicalType): boolean => t.t === "list" || t.t === "set" || t.t === "map" || t.t === "bytes" || (t.t === "union" && t.of.some(holdsMembers));

/** Compares what the call did to every list, set, map, byte buffer and object it was given, not only to those the original is known to change. */
export function watchArguments(source: SourceAdapter): SourceAdapter {
  const readSignature = source.readSignature.bind(source);
  source.readSignature = async (...args) => {
    const sig = await readSignature(...args);
    return { ...sig, params: sig.params.map((p) => (holdsMembers(p.type) ? { ...p, mutable: true } : p)) };
  };
  return source;
}

/** True when a value is one the declared type allows, at every depth. */
export function conforms(value: Canonical, type: CanonicalType): boolean {
  if (type.t === "union") return type.of.some((m) => conforms(value, m));
  if (value.t === "list" && type.t === "list") {
    return type.items === undefined ? value.v.every((x) => conforms(x, type.of)) : value.v.length === type.items.length && value.v.every((x, i) => conforms(x, type.items![i]!));
  }
  if ((value.t === "bool" || value.t === "int" || value.t === "str" || value.t === "float") && type.t === value.t && type.values !== undefined) return type.values.includes(String(value.v));
  if (value.t === "str" && type.t === "str" && type.like !== undefined) return new RegExp(`^(?:${type.like})$`, "u").test(value.v);
  if (value.t === "int" && type.t === "int" && type.range !== undefined) return BigInt(value.v) >= BigInt(type.range.min) && BigInt(value.v) <= BigInt(type.range.max);
  if (value.t === "set" && type.t === "set") return value.v.every((x) => conforms(x, type.of));
  if (value.t === "map" && type.t === "map") {
    const names = value.v.map(([k]) => (k.t === "str" ? k.v : ""));
    const field = new Map(type.fields?.map((f) => [f.name, f]));
    return value.v.every(([k, x], i) => conforms(k, type.key) && (type.fields === undefined ? conforms(x, type.value) : field.has(names[i]!) && conforms(x, field.get(names[i]!)!.type)))
      && (type.fields ?? []).every((f) => f.optional === true || names.includes(f.name));
  }
  return value.t === type.t;
}

/**
 * A source whose test calls feed a statically typed target. Suites cast
 * (`validate(null as any)`) to test untyped callers; the target's declared
 * parameter cannot receive that value, so the call is counted as skipped
 * instead of being reported as a Divergence of the port.
 */
export function typedInputs(source: SourceAdapter): SourceAdapter {
  const harvest = source.harvestRealInputs.bind(source);
  source.harvestRealInputs = async (repoRoot, signature) => {
    const h = await harvest(repoRoot, signature);
    const cases = h.cases.filter((c) => c.args.every((v, i) => signature.params[i] === undefined || conforms(v, signature.params[i].type)));
    return { cases, skipped: h.skipped + h.cases.length - cases.length };
  };
  return source;
}
