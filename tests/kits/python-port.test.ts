// A Python port of a function whose parameter it does not annotate: a whole
// 2.0 reaches it as the int 2, which must not show as a change of the argument.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { kitPair } from "../../src/adapters/pairs/kits.js";
import type { CaseEnv } from "../../src/adapters/types.js";
import type { Canonical } from "../../src/engine/canonical.js";
import type { CanonicalType, UnitSignature } from "../../src/engine/types.js";
import { findPython, requireToolchain } from "../helpers/toolchains.js";

const env: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const ANY: CanonicalType = { t: "union", of: [{ t: "null" }, { t: "bool" }, { t: "int" }, { t: "float" }, { t: "str" }] };
const float = (v: string): Canonical => ({ t: "float", v });
const list = (...v: Canonical[]): Canonical => ({ t: "list", v });

describe("Python port", () => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-py-port-"));
  writeFileSync(join(dir, "lists.py"), "def size(xs: list) -> int:\n    return len(xs)\n\n\ndef turn(xs: list) -> None:\n    xs.append(xs.pop(0))\n\n\ndef add(xs: list) -> None:\n    xs[1] += 1\n");
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  requireToolchain(() => void findPython());

  it("gives an argument back as it came, in every part the call left alone", async () => {
    const port = kitPair("kotlin", "python").target();
    const after = async (symbol: string, xs: Canonical): Promise<Canonical | undefined> => {
      const sig: UnitSignature = { unit: { file: "Lists.kt", symbol }, params: [{ name: "xs", type: { t: "list", of: ANY }, mutable: true }], returns: ANY };
      expect(await port.build(dir, sig)).toEqual({ exitCode: 0, output: "" });
      const obs = await port.runCase(dir, sig, { origin: "generated", args: [xs] }, env);
      return obs.kind === "missing" ? undefined : obs.mutated[0]?.value;
    };
    const three: Canonical = { t: "int", v: "3" };
    expect(await after("size", list(float("1"), float("2.5"), float("3"), three))).toEqual(list(float("1"), float("2.5"), float("3"), three));
    expect(await after("turn", list(float("1"), float("2.5"), float("3"), three))).toEqual(list(float("2.5"), float("3"), three, float("1")));
    expect(await after("add", list(float("1"), three))).toEqual(list(float("1"), { t: "int", v: "4" }));
  });
});
