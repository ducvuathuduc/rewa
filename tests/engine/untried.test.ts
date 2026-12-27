// A form of input that no recorded case has must be told, or a port that is wrong for just that form passes without a word.

import { describe, expect, it } from "vitest";
import { type Canonical, float, list, str } from "../../src/engine/canonical.js";
import type { TraceEntry } from "../../src/engine/types.js";
import { untriedForms } from "../../src/engine/untried.js";

const record = (key: string, v: Canonical): Canonical => ({ t: "map", v: [[str(key), v]], object: true });
const ran = (...args: Canonical[]): TraceEntry => ({ origin: "generated", seed: 1, args, zone: "UTC", locale: "en-US", obs: { kind: "return", value: float(1), stdout: "", mutated: [] } });
const lost = (...args: Canonical[]): TraceEntry => ({ origin: "generated", seed: 1, args, zone: "UTC", locale: "en-US", unrecordable: { reason: "input cannot be built: no such variant" } });

describe("forms of input that never ran", () => {
  it("names a form that was made several times and never recorded", () => {
    const circle = record("r", float(2));
    expect(untriedForms(["s"], [ran(float(1)), lost(circle), lost(circle), lost(record("r", float(0)))])).toEqual([{ place: "s", form: "{r}", inputs: 3, reason: "input cannot be built: no such variant" }]);
  });

  it("says nothing about a form that ran once, was made only twice, or stands inside another one that is named", () => {
    expect(untriedForms(["s"], [ran(str("a")), lost(str("b")), lost(str("c")), lost(str("d"))])).toEqual([]);
    expect(untriedForms(["s"], [ran(str("a")), lost(float(1)), lost(float(2))])).toEqual([]);
    const nested = (n: number): Canonical => list([record("r", float(n))]);
    expect(untriedForms(["xs"], [ran(list([])), lost(nested(1)), lost(nested(2)), lost(nested(3))]).map((u) => [u.place, u.form])).toEqual([["xs[]", "{r}"]]);
  });
});
