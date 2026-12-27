// Whole numbers of Python and Ruby have no limit. Where the port's own end, a
// call that REWA made up says nothing against a port that stops there.

import { describe, expect, it } from "vitest";
import { type Canonical, int, list, str } from "../../src/engine/canonical.js";
import { type CaseComparison, type DifferOptions, compareCase, notForPort, pastTheEnd } from "../../src/engine/differ.js";
import type { ObservationView } from "../../src/engine/types.js";

const MAX = (1n << 63n) - 1n;
const OPTS: DifferOptions = { errorMap: [{ source: "ValueError", target: "ValueError" }], policy: { intBounds: { min: -MAX - 1n, max: MAX, targetType: "i64" } }, messageMatching: true, endlessInts: true };
const gives = (value: Canonical): ObservationView => ({ kind: "return", value, stdout: "", mutated: [] });
const throws = (kind: string, message: string): ObservationView => ({ kind: "throw", error: { kind, message }, stdout: "", mutated: [] });
const panics = throws("panic", "attempt to add with overflow");
const call = (args: Canonical[], source: ObservationView, target: ObservationView, origin: "real" | "generated" = "generated"): CaseComparison =>
  ({ case: args, origin, zone: "UTC", locale: "en-US", source: source as CaseComparison["source"], target });
const judged = (c: CaseComparison, opts = OPTS) => [pastTheEnd(c, opts), compareCase(c, opts)?.kind];

describe("an answer that the port's whole numbers cannot hold", () => {
  const large = gives(int(MAX + 1n));

  it("counts neither for nor against a port that stops with an error", () => {
    expect(judged(call([int(25)], large, panics))).toEqual(["stops", undefined]);
    expect(judged(call([int(25)], gives(list([int(1), int(MAX + 1n)])), throws("TooLarge", "no")))).toEqual(["stops", undefined]);
  });

  it("is a mistake of a port that answers another number for a small input", () => {
    expect(judged(call([int(25)], large, gives(int(-5))))).toEqual([undefined, "overflow"]);
    expect(judged(call([int(1n << 53n)], large, gives(int(-5))))).toEqual(["goes on", undefined]);
    expect(judged(call([list([str("a"), int(-(1n << 60n))])], large, gives(int(-5))))).toEqual(["goes on", undefined]);
  });

  it("counts in full for a call of the original's own tests and in a pair whose original has a limit too", () => {
    expect(judged(call([int(25)], large, panics, "real"))).toEqual([undefined, "outcome"]);
    expect(judged(call([int(25)], large, panics), { ...OPTS, endlessInts: undefined })).toEqual([undefined, "outcome"]);
  });

  it("agrees with a port that has larger numbers", () => {
    expect(judged(call([int(25)], large, large))).toEqual([undefined, undefined]);
  });
});

describe("an input at the end of 64 bits", () => {
  it("may make the port leave its numbers on the way to a small answer", () => {
    // (a + b) // 2
    expect(judged(call([int(MAX), int(MAX)], gives(int(MAX)), gives(int(-1))))).toEqual(["goes on", undefined]);
    expect(judged(call([int(MAX), int(MAX)], gives(int(MAX)), panics))).toEqual(["stops", undefined]);
    expect(judged(call([int(MAX)], throws("ValueError", "too many"), panics))).toEqual(["stops", undefined]);
    expect(judged(call([int((1n << 62n) - 1n)], gives(int(3)), gives(int(4))))).toEqual([undefined, "value"]);
  });

  it("does not excuse another error", () => {
    expect(judged(call([int(MAX)], throws("ValueError", "too many"), throws("ValueError", "too much")))).toEqual([undefined, "error message"]);
  });
});

describe("an input that the port cannot be given", () => {
  const refused = (reason: string): ObservationView => ({ kind: "missing", reason });
  const wrongType = call([list([])], gives(int(1)), refused("input cannot be built: parameter text: a list does not fit text"));

  it("counts when the types of the original are declared, and when a test of the original makes that call", () => {
    expect([notForPort(wrongType, OPTS), compareCase(wrongType, OPTS)?.kind]).toEqual([undefined, "outcome"]);
    expect(notForPort({ ...wrongType, origin: "real" }, { ...OPTS, undeclared: true })).toBeUndefined();
  });

  it("does not count when nobody declared what the function takes, or when JSON cannot hold the value", () => {
    expect([notForPort(wrongType, { ...OPTS, undeclared: true }), compareCase(wrongType, { ...OPTS, undeclared: true })]).toEqual(["another type", undefined]);
    expect(notForPort(call([int(1)], gives(int(1)), refused("input cannot be built: argument 1: port.Field[float64] reads JSON, which has no text for this float")), OPTS)).toBe("no text");
  });

  it("is no excuse for a port that gives no result for another reason", () => {
    expect(notForPort(call([int(1)], gives(int(1)), refused("the runner ended")), { ...OPTS, undeclared: true })).toBeUndefined();
  });
});
