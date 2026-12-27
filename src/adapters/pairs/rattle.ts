// Experimental typescript->rattle and python->rattle pairs, unverified on a
// real Rattle toolchain. A port is a Rust-dialect port.rs that takes and
// returns numbers, text and lists of them (see ../lang/rattle.ts).
import { NodeSourceAdapter, nodeToolchain } from "../lang/node.js";
import { createPythonSource, pythonToolchain } from "../lang/python.js";
import { RATTLE_EXPERIMENTAL_NOTE, createRattleTarget, rattleToolchain } from "../lang/rattle.js";
import { rustTypes, validateRustSignature } from "../lang/rust.js";
import type { AdapterPair, SourceAdapter, TypeMapRow } from "../types.js";
import { PY_GO_TYPE_MAP } from "./py-go.js";
import { GO_INT64_RANGE, nodeScanner, pythonScanner, typedInputs } from "./shared.js";
import { TS_GO_TYPE_MAP } from "./ts-go.js";

export const TS_RATTLE_PAIR = "typescript->rattle";
export const PY_RATTLE_PAIR = "python->rattle";

const errors = (...kinds: string[]) => [...kinds, "timeout"].map((source) => ({ source, target: source }));

const rustMap = (rows: readonly TypeMapRow[]): TypeMapRow[] => rows.map(({ canonical, source }) => ({
  canonical, source,
  target: rustTypes[canonical] ?? "unsupported",
  ...(canonical === "int" ? { targetIntRange: GO_INT64_RANGE } : {}),
}));

/** Reject incompatible declarations in plan and record, even when sampled values all look compatible. */
function checked(untyped: SourceAdapter): SourceAdapter {
  const source = typedInputs(untyped);
  const readSignature = source.readSignature.bind(source);
  source.readSignature = async (...args) => {
    const sig = await readSignature(...args);
    validateRustSignature(sig);
    return sig;
  };
  return source;
}

export function tsRattlePair(): AdapterPair {
  return {
    pair: TS_RATTLE_PAIR, sourceLang: "typescript", targetLang: "rattle",
    source: () => checked(new NodeSourceAdapter()), target: createRattleTarget,
    utf8Text: true, sortedTables: true, typeMap: rustMap(TS_GO_TYPE_MAP), errorMap: errors("Error", "RangeError", "TypeError"),
    toolchains: [nodeToolchain("source"), rattleToolchain()], scanner: nodeScanner,
    experimental: RATTLE_EXPERIMENTAL_NOTE,
  };
}

export function pyRattlePair(): AdapterPair {
  return {
    pair: PY_RATTLE_PAIR, sourceLang: "python", targetLang: "rattle",
    source: () => checked(createPythonSource()), target: createRattleTarget,
    utf8Text: true, sortedTables: true, typeMap: rustMap(PY_GO_TYPE_MAP), errorMap: errors("ValueError", "TypeError", "KeyError", "ZeroDivisionError"),
    toolchains: [pythonToolchain(), rattleToolchain()], scanner: pythonScanner,
    experimental: RATTLE_EXPERIMENTAL_NOTE,
  };
}
