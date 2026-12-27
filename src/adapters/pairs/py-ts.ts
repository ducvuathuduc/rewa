// Python -> TypeScript Adapter_Pair (task 13.1; Requirements 2.6, 9.1, 11.1;
// design "Type_Map and Error_Map for the four P0 pairs").
//
// Source: the Python adapter. Target: the Node adapter (`tsc --noEmit`, then
// harness/node).
//
// The Python runner names an exception by its class name. The Node runner names
// an Error by its `name`, or by its constructor name when `name` is left as
// "Error", so `class KeyError extends Error {}` reports "KeyError".

import { NodeTargetAdapter, nodeToolchain, tscToolchain } from "../lang/node.js";
import { createPythonSource, pythonToolchain } from "../lang/python.js";
import type { AdapterPair, ErrorMapRow, TypeMapRow } from "../types.js";
import { TYPESCRIPT_STYLE, byExportName, withOtherErrors } from "./kits.js";
import { pythonScanner, watchArguments } from "./shared.js";

export const PY_TS_PAIR = "python->typescript";

/** One row per Canonical_Value type, in CANONICAL_TAGS order. */
export const PY_TS_TYPE_MAP: readonly TypeMapRow[] = [
  { canonical: "null", source: "None", target: "null" },
  { canonical: "undefined", source: "left out", target: "undefined" },
  { canonical: "bool", source: "bool", target: "boolean" },
  { canonical: "int", source: "int", target: "number/bigint", targetIntRange: "unbounded" },
  { canonical: "float", source: "float", target: "number" },
  { canonical: "decimal", source: "decimal.Decimal", target: "string" },
  { canonical: "str", source: "str", target: "string" },
  { canonical: "bytes", source: "bytes", target: "Uint8Array" },
  { canonical: "datetime", source: "datetime.datetime", target: "Date (+ zone)" },
  { canonical: "list", source: "list[T]", target: "T[]" },
  { canonical: "set", source: "set[T]", target: "Set<T>" },
  { canonical: "map", source: "dict[K, V]", target: "Map<K, V>" },
];

export const PY_TS_ERROR_MAP: readonly ErrorMapRow[] = [
  { source: "ValueError", target: "RangeError", accepts: ["RangeError", "Error", "SyntaxError"] },
  { source: "TypeError", target: "TypeError" },
  { source: "KeyError", target: "KeyError" },
  { source: "ZeroDivisionError", target: "RangeError" },
  { source: "timeout", target: "timeout" },
];

/** A fresh Python -> TypeScript Adapter_Pair; toolchain paths are read now (TWINPORT_PYTHON). */
export function pyTsPair(): AdapterPair {
  return {
    pair: PY_TS_PAIR,
    sourceLang: "python",
    targetLang: "typescript",
    source: () => watchArguments(createPythonSource()),
    // parse_range in pkg/ranges.py is parseRange in whatever file the port keeps it.
    target: () => byExportName(new NodeTargetAdapter()),
    typeMap: PY_TS_TYPE_MAP.map((r) => ({ ...r })),
    errorMap: withOtherErrors(PY_TS_PAIR, PY_TS_ERROR_MAP),
    toolchains: [pythonToolchain(), nodeToolchain("target"), tscToolchain("target")],
    style: TYPESCRIPT_STYLE,
    scanner: pythonScanner,
  };
}
