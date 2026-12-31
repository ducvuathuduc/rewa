// Default string edges include combining vowel signs and decomposed text (src/engine/edge-set.ts).
import { describe, expect, it } from "vitest";
import { edgeValues } from "../../src/engine/edge-set.js";

describe("string edges with combining marks", () => {
  it("holds vowel signs and decomposed text", () => {
    const values = edgeValues({ t: "str" }).map((c) => (c as { v: string }).v);
    for (const text of ["कि", "स्त्री", "สรุป", "น้ำ", "e\u0301"]) expect(values).toContain(text);
    expect(values).toContain("e\u0301".normalize("NFD"));
    expect(values.some((t) => /[\u093f\u094d\u0e38\u0e49\u0301]/.test(t))).toBe(true);
  });
});
