// Long inputs after everything else matched: what is given to the port, and what counts against it.

import { expect, it } from "vitest";
import type { CaseEnv, SourceAdapter, TargetAdapter } from "../../src/adapters/types.js";
import { type Canonical, float, int, list, object, str } from "../../src/engine/canonical.js";
import { timeoutObservation } from "../../src/engine/child-runner.js";
import type { CaseComparison } from "../../src/engine/differ.js";
import { compareLongInputs, longCalls } from "../../src/engine/long-inputs.js";
import type { Case, CanonicalType, Observation, ObservationView, ParamSignature, UnitSignature } from "../../src/engine/types.js";

const ENV: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const STR: CanonicalType = { t: "str" };
const signature = (...params: [string, CanonicalType][]): UnitSignature => ({ unit: { file: "a.fx", symbol: "f" }, params: params.map(([name, type]): ParamSignature => ({ name, type })), returns: { t: "int" } });
const gives = (value: Canonical): Observation => ({ kind: "return", value, stdout: "", mutated: [] });
const fails = (kind: string, message: string): Observation => ({ kind: "throw", error: { kind, message }, stdout: "", mutated: [] });
const seen = (args: Canonical[], source = gives(int(1)), origin: Case["origin"] = "real"): CaseComparison => ({ case: args, origin, zone: "UTC", locale: "en-US", source, target: source });
const textOf = (args: readonly Canonical[]): string => (args[0] as { v: string }).v;
const isLong = (c: Case): boolean => JSON.stringify(c.args).length > 50_000;

type Answer = (c: Case, together: boolean, env: CaseEnv) => ObservationView | undefined;
/** Runs both sides on one text parameter; a fixture needs no program. */
async function compared(original: Answer, port: Answer, sig = signature(["s", STR]), before = [seen([str("1.2.3")])]) {
  const given: Case[] = [];
  const limits: (CaseEnv["limits"] | undefined)[] = [];
  const side = (answer: Answer, told?: Case[]) => ({
    runCase: async (_: string, __: UnitSignature, c: Case, env: CaseEnv) => (told && limits.push(env.limits), answer(c, false, env)!),
    runCases: async (_: string, __: UnitSignature, cases: readonly Case[], env: CaseEnv) => (told?.push(...cases), cases.map((c) => answer(c, true, env))),
  });
  const differ = { errorMap: [], policy: { intBounds: { min: -(2n ** 63n), max: 2n ** 63n - 1n, targetType: "int64" } }, messageMatching: false, authored: (m: string) => m === "too long" };
  const r = await compareLongInputs({ signature: sig, source: side(original) as unknown as SourceAdapter, repoRoot: ".", target: side(port, given) as unknown as TargetAdapter, portDir: ".", comparisons: before, dictionary: { params: [], strings: ["||", "x", " "], near: { strings: ["."], numbers: [], patterns: [] } }, env: ENV, differ });
  return { r: r!, given, limits };
}
const length: Answer = (c) => gives(int(textOf(c.args).length));

it("makes long texts and lists from what the original accepted", () => {
  const texts = longCalls(signature(["s", STR]), [seen([str("x")], fails("E", "no")), seen([str("1.2.3")])], { params: [], strings: ["||"] }).map(textOf);
  expect(texts.every((t) => t.length > 99_990 && t.length < 100_020)).toBe(true);
  expect(texts.map((t) => t.slice(0, 18))).toEqual(["0".repeat(18), "1.2.31.2.31.2.31.2", "1.2.0 1.2.1 1.2.2 ", "1.2.0||1.2.1||1.2.", " ".repeat(18), "a".repeat(18), "|".repeat(18)]);

  const rows: CanonicalType = { t: "list", of: { t: "map", key: STR, value: STR, object: true, fields: [{ name: "id", type: { t: "float" } }, { name: "kind", type: { t: "str", values: ["a", "b"] } }] } };
  const [differ, same] = longCalls(signature(["rows", rows], ["size", { t: "float" }]), [seen([list([]), float(2)]), seen([list([object([["id", float(7.5)], ["kind", str("b")]])]), float(3)])], undefined).map((args) => args as [{ v: Canonical[] }, Canonical]);
  expect(differ!.at(1)).toEqual(float(3));
  expect(differ![0].v.slice(0, 2)).toEqual([0, 1].map((id) => object([["id", float(id)], ["kind", str("b")]])));
  expect(new Set(same![0].v.map((x) => JSON.stringify(x))).size).toBe(1);
  expect(longCalls(signature(["n", { t: "int" }], ["kind", { t: "str", values: ["a"] }]), [seen([int(1), str("a")])], undefined)).toEqual([]);
});

it("passes a port that answers, and gives it only what the original answered quickly", async () => {
  const { r, given } = await compared((c) => (isLong(c) && textOf(c.args).startsWith("0") ? undefined : length(c, true, ENV)), length);
  expect(r).toEqual({ compared: given.length - 1, slow: 1, divergences: [] });
  expect(given[0]!.args).toEqual([str("1.2.3")]);
  expect(given.some((c) => textOf(c.args).startsWith("0"))).toBe(false);
});

it("fails a port that does not answer alone either, with the time of both", async () => {
  const hangs: Answer = (c, together, env) => (isLong(c) && /^0+$/.test(textOf(c.args)) ? (together ? undefined : timeoutObservation(env.limits!.answerMs)) : length(c, together, env));
  const { r } = await compared(length, hangs);
  expect(r.divergences).toHaveLength(1);
  expect(r.divergences[0]).toMatchObject({ kind: "outcome", source: { kind: "return" }, target: { error: { kind: "timeout" } }, detail: { long: { limitMs: 10_000 } } });
});

it("never fails a port that was only slow beside other programs, and gives it more time when the original needs more", async () => {
  const busy: Answer = (c, together, env) => (isLong(c) && together ? undefined : length(c, together, env));
  expect((await compared(length, busy)).r.divergences).toEqual([]);
  const slow: Answer = (c, together, env) => {
    const until = Date.now() + (isLong(c) && !together ? 300 : 0);
    while (Date.now() < until);
    return length(c, together, env);
  };
  const { limits } = await compared(slow, busy);
  expect(limits.length).toBeGreaterThan(0);
  expect(limits.every((l) => l!.answerMs >= 12_000)).toBe(true);
});

it("fails a port that crashes, fills its stack or gives another answer", async () => {
  const crash: ObservationView = { kind: "missing", reason: "child exited with code 3 without reporting an outcome; stderr: stack overflow" };
  for (const bad of [crash, fails("StackOverflowError", ""), fails("RecursionError", "maximum recursion depth exceeded"), gives(int(7))]) {
    const { r } = await compared(length, (c, together, env) => (isLong(c) ? (bad.kind === "missing" && together ? undefined : bad) : length(c, together, env)));
    expect(r.divergences.length).toBeGreaterThan(0);
  }
});

it("counts nothing that only a language or its library decides", async () => {
  const long = (want: ObservationView, got: ObservationView) => compared((c) => (isLong(c) ? want : gives(int(1))), (c) => (isLong(c) ? got : gives(int(1))));
  // The original stops at a limit of its library, or has a larger number than the port can hold.
  expect((await long(fails("ValueError", "Exceeds the limit (4300 digits)"), gives(int(0)))).r.divergences).toEqual([]);
  expect((await long(gives(int(2n ** 70n)), fails("panic", "overflow"))).r.divergences).toEqual([]);
  expect((await long(gives(int(1)), { kind: "missing", reason: "input cannot be built: parameter s: too long for char[8]" })).r.divergences).toEqual([]);
  // Its own check of the length is what the program does, and the port still has to answer in every case.
  expect((await long(fails("ValueError", "too long"), gives(int(0)))).r.divergences.length).toBeGreaterThan(0);
  expect((await long(fails("ValueError", "Exceeds the limit (4300 digits)"), timeoutObservation(10_000))).r.divergences).toHaveLength(1);
  // Nothing to compare where the stack of the original itself is full.
  expect((await long(fails("RangeError", "Maximum call stack size exceeded"), gives(int(0)))).r.compared).toBe(0);
});
