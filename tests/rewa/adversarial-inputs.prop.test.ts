// Adversarial inputs to the JSON parsers that read files a user or a target
// can write: contracts, traces, exact-number observation files and project
// manifests. Every parser must return its own result or throw its own error
// (never a RangeError from deep nesting or a TypeError), and no input may
// pollute Object.prototype.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/rewa/canonical.js";
import { parseContract } from "../../src/rewa/contract.js";
import { MAX_EXACT_DEPTH, parseExact, sameExact, unrepresentable } from "../../src/rewa/exact-json.js";
import { projectPin } from "../../src/rewa/project.js";
import { parseTrace } from "../../src/engine/trace-codec.js";

const ROOT = join(__dirname, "..", "..");
const TRACE_HEADER = readFileSync(join(ROOT, "examples", "date-fns-isvalid", "range.trace"), "utf8").split("\n")[0];
const RUNS = { numRuns: 200, seed: 1225 };

const deep = (open: string, inner: string, close: string, n = 10000) => open.repeat(n) + inner + close.repeat(n);
const ADVERSARIAL = [
  deep("[", "", "]"),
  deep('{"a":', "1", "}"),
  deep('{"t":"list","v":[', "", "]}"),
  deep('{"__proto__":', "{}", "}", 2000),
  '"' + "x".repeat(1 << 20) + '"',
  '{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}',
  '{"t":"str","v":"\\ud800"}',
  '"\\udc00\\ud800"',
  '"\ud800"',
  "[1e999,-0,9007199254740993,-1e-400,1.0000000000000001]",
  '{"t":"float","v":"1e999"}',
  '{"t":"int","v":"9007199254740993"}',
  "",
  "{",
  "nul\u0000l",
];

/** Keys that have tripped prototype pollution and hasOwn bugs elsewhere. */
const key = fc.oneof(fc.constantFrom("__proto__", "constructor", "prototype", "polluted", "toString", "t", "v", "schema"), fc.string({ maxLength: 6 }));
const value = fc.letrec((tie) => ({
  json: fc.oneof(
    { depthSize: "small" },
    fc.constantFrom(null, true, false, -0, 0, 1e308, 5e-324),
    fc.double(),
    fc.string({ maxLength: 8 }),
    fc.array(tie("json"), { maxLength: 4 }),
    fc.dictionary(key, tie("json"), { maxKeys: 4 }),
  ),
})).json;

/** JSON text, including raw adversarial text and generated values whose keys include __proto__. */
const text = fc.oneof(
  fc.constantFrom(...ADVERSARIAL),
  value.map((v) => JSON.stringify(v) ?? "null"),
  fc.json(),
  fc.string({ maxLength: 40 }),
);

/** The result of run(), or the error it threw after checking that the error is a domain error. */
function domainOnly(run: () => unknown): unknown {
  let out: unknown;
  try {
    out = run();
  } catch (e) {
    expect(e).not.toBeInstanceOf(RangeError);
    expect(e).not.toBeInstanceOf(TypeError);
    expect(e).toBeInstanceOf(Error);
    out = e;
  }
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  expect(Object.prototype).not.toHaveProperty("polluted");
  return out;
}

function parsed(t: string): unknown {
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

describe("adversarial parser inputs", () => {
  it("parseContract returns a result for any JSON value", () => {
    fc.assert(
      fc.property(text, (t) => {
        const v = parsed(t);
        expect(domainOnly(() => parseContract(v))).toHaveProperty("ok");
        expect(domainOnly(() => parseContract({ schema: "rewa.contract/1", id: v, source: v, target: v, obligations: [v], policy: v }))).toHaveProperty("ok");
      }),
      RUNS,
    );
  });

  it("parseTrace returns a result for any text, alone or after a valid header", () => {
    fc.assert(
      fc.property(text, (t) => {
        expect(domainOnly(() => parseTrace(t))).toHaveProperty("ok");
        expect(domainOnly(() => parseTrace(TRACE_HEADER + "\n" + t + "\n"))).toHaveProperty("ok");
        expect(domainOnly(() => parseTrace(Buffer.from(TRACE_HEADER + "\n" + t + "\n")))).toHaveProperty("ok");
      }),
      RUNS,
    );
  });

  it("parseExact returns or throws a SyntaxError, and its results compare without overflowing the stack", () => {
    fc.assert(
      fc.property(text, (t) => {
        let v: unknown;
        try {
          v = parseExact(t);
        } catch (e) {
          expect(e).toBeInstanceOf(SyntaxError);
          return;
        }
        domainOnly(() => unrepresentable(v));
        expect(sameExact(v, v)).toBe(true);
      }),
      RUNS,
    );
  });

  it("parseExact reads nesting up to its limit and refuses one level more as a SyntaxError", () => {
    const ok = parseExact(deep("[", '"a[{\\"b"', "]", MAX_EXACT_DEPTH));
    expect(sameExact(ok, ok)).toBe(true);
    expect(() => parseExact(deep("[", "", "]", MAX_EXACT_DEPTH + 1))).toThrow(SyntaxError);
  });

  it("projectPin returns pins or throws its own error for any manifest bytes", () => {
    fc.assert(
      fc.property(text, (t) => {
        for (const doc of [t, `{"schema":"rewa.project/1","contracts":[${t}]}`]) {
          const bytes = Buffer.from(doc);
          domainOnly(() => projectPin(bytes, sha256Hex(bytes)));
        }
      }),
      RUNS,
    );
  });
});
