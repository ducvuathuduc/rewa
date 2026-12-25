// Experimental typescript->rattle and python->rattle pairs, unverified on a
// real Rattle toolchain. They use the Rust pairs' Type_Map and Error_Map: a
// port is a Rust-dialect port.rs (see ../lang/rattle.ts).
import { NodeSourceAdapter, nodeToolchain } from "../lang/node.js";
import { createPythonSource, pythonToolchain } from "../lang/python.js";
import { RATTLE_EXPERIMENTAL_NOTE, createRattleTarget, rattleToolchain } from "../lang/rattle.js";
import type { AdapterPair } from "../types.js";
import { PY_GO_TYPE_MAP } from "./py-go.js";
import { checked, errors, rustMap } from "./rust.js";
import { nodeScanner, pythonScanner } from "./shared.js";
import { TS_GO_TYPE_MAP } from "./ts-go.js";

export const TS_RATTLE_PAIR = "typescript->rattle";
export const PY_RATTLE_PAIR = "python->rattle";

export function tsRattlePair(): AdapterPair {
  return {
    pair: TS_RATTLE_PAIR, sourceLang: "typescript", targetLang: "rattle",
    source: () => checked(new NodeSourceAdapter()), target: createRattleTarget,
    typeMap: rustMap(TS_GO_TYPE_MAP), errorMap: errors("Error", "RangeError", "TypeError"),
    toolchains: [nodeToolchain("source"), rattleToolchain()], scanner: nodeScanner,
    experimental: RATTLE_EXPERIMENTAL_NOTE,
  };
}

export function pyRattlePair(): AdapterPair {
  return {
    pair: PY_RATTLE_PAIR, sourceLang: "python", targetLang: "rattle",
    source: () => checked(createPythonSource()), target: createRattleTarget,
    typeMap: rustMap(PY_GO_TYPE_MAP), errorMap: errors("ValueError", "TypeError", "KeyError", "ZeroDivisionError"),
    toolchains: [pythonToolchain(), rattleToolchain()], scanner: pythonScanner,
    experimental: RATTLE_EXPERIMENTAL_NOTE,
  };
}
