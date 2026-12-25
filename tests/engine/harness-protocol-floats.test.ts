// Regression: a float payload on the harness wire must be a binary64 value.
// Before the fix "1.0000000000000001" became "1" and "1e-400" became "0", so a
// target that holds more precision than a JavaScript number could pass parity.

import { describe, expect, it } from "vitest";
import { canonicalSchema, parseObservationLine } from "../../src/engine/harness-protocol.js";

function float(v: string) {
  return canonicalSchema.safeParse({ t: "float", v });
}

describe("harness wire float payloads", () => {
  it.each(["1.0000000000000001", "1e-400", "1e400", "0.10000000000000001"])("rejects %s", (v) => {
    const r = float(v);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toContain(`float payload ${v} is not a binary64 value`);
  });

  it.each([
    ["0.1", "0.1"],
    ["1e21", "1e21"],
    ["1e+21", "1e21"],
    ["-0", "-0"],
    ["-0.0", "-0"],
    ["1.0", "1"],
    ["5e-324", "5e-324"],
    ["1.7976931348623157e308", "1.7976931348623157e308"],
    ["nan", "nan"],
    ["inf", "inf"],
    ["-inf", "-inf"],
  ])("accepts %s unchanged in value", (v, canonical) => {
    const r = float(v);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toEqual({ t: "float", v: canonical });
  });

  it("reports an Observation line with an over-precise float as a protocol error", () => {
    const r = parseObservationLine(
      JSON.stringify({ v: 1, kind: "return", value: { t: "float", v: "1e-400" }, stdout: "", mutated: [] }),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("not a binary64 value");
  });
});
