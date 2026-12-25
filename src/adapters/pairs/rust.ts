import { NodeSourceAdapter, nodeToolchain } from "../lang/node.js";
import { createRustTarget, rustToolchain, rustTypes, validateRustSignature } from "../lang/rust.js";
import type { AdapterPair, SourceAdapter, TypeMapRow } from "../types.js";
import { nodeScanner, pythonScanner } from "./shared.js";
import { createPythonSource, pythonToolchain } from "../lang/python.js";
import { PY_GO_TYPE_MAP } from "./py-go.js";
import { TS_GO_TYPE_MAP } from "./ts-go.js";

export const TS_RUST_PAIR = "typescript->rust";
export const PY_RUST_PAIR = "python->rust";

export const errors = (...kinds: string[]) => [...kinds, "timeout"].map(source => ({ source, target: source }));

export function rustMap(rows: readonly TypeMapRow[]): TypeMapRow[] {
  return rows.map(({ canonical, source }) => ({
    canonical, source,
    target: rustTypes[canonical] ?? "unsupported",
    ...(canonical === "int" ? { targetIntRange: { min: "-9223372036854775808", max: "9223372036854775807" } } : {}),
  }));
}

// Reject incompatible declarations in plan and record, even when sampled values all look compatible.
export function checked(source: SourceAdapter): SourceAdapter {
  return {
    discoverUnits: root => source.discoverUnits(root),
    async readSignature(...args) {
      const sig = await source.readSignature(...args);
      validateRustSignature(sig);
      return sig;
    },
    harvestRealInputs: (...args) => source.harvestRealInputs(...args),
    runCase: (...args) => source.runCase(...args),
    dispose: () => source.dispose?.(),
  };
}

export function tsRustPair(): AdapterPair {
  return {
    pair: TS_RUST_PAIR, sourceLang: "typescript", targetLang: "rust",
    source: () => checked(new NodeSourceAdapter()), target: createRustTarget,
    typeMap: rustMap(TS_GO_TYPE_MAP), errorMap: errors("Error", "RangeError", "TypeError"),
    toolchains: [nodeToolchain("source"), rustToolchain()], scanner: nodeScanner,
  };
}

export function pyRustPair(): AdapterPair {
  return {
    pair: PY_RUST_PAIR, sourceLang: "python", targetLang: "rust",
    source: () => checked(createPythonSource()), target: createRustTarget,
    typeMap: rustMap(PY_GO_TYPE_MAP), errorMap: errors("ValueError", "TypeError", "KeyError", "ZeroDivisionError"),
    toolchains: [pythonToolchain(), rustToolchain()], scanner: pythonScanner,
  };
}
