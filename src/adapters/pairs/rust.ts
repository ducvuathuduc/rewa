// The two Rust pairs with a source adapter of their own language. The Rust side
// is the language kit (../lang/rust-kit.ts).

import type { AdapterPair } from "../types.js";
import { kitPair } from "./kits.js";

export const TS_RUST_PAIR = "typescript->rust";
export const PY_RUST_PAIR = "python->rust";

export const tsRustPair = (): AdapterPair => kitPair("typescript", "rust");
export const pyRustPair = (): AdapterPair => kitPair("python", "rust");
