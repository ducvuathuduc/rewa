// JavaScript without types whose parameters no plain value can stand for: a
// callback, or an object with methods of its own. The code says so, and REWA
// does not have to try hundreds of values first.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { formlessIn } from "../../src/adapters/lang/uses.js";
import { removeTemp } from "../../src/temp.js";

const root = mkdtempSync(join(tmpdir(), "rewa-callbacks-"));
const put = (file: string, text: string): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
put("status.js", `
exports['403'] = (res, next) => {
  res.statusCode = 403
  if (typeof next === 'function') next()
  else if (res.writable) { res.setHeader('content-type', 'text/plain'); res.end('ACCESS DENIED') }
}
exports.lines = function (text, visit) {
  const all = text.split('\\n')
  if (visit) all.forEach((l) => visit(l))
  return all.length
}
exports.each = function (text, visit) { return text.split(' ').map((w) => visit(w)).join(' ') }
exports.endless = function (n, m) { for (;;) if (n === m && n === 'nothing') return n }
`);
const node = new NodeSourceAdapter();
afterAll(() => {
  node.dispose();
  removeTemp(root);
});
const read = (symbol: string): Promise<string> => node.readSignature(root, { file: "status.js", symbol }, undefined, true).then((s) => `${s.params.map((p) => `${p.name}: ${p.type.t}`).join(", ")} -> ${s.returns.t}; ${s.omitted?.join() ?? ""}`, (e: Error) => e.message);

describe("a parameter that no plain value can stand for", () => {
  it("is an object with methods of its own, a function that is called, or neither", () => {
    const is = (scope: string): unknown => formlessIn({ expr: "x", scope });
    expect(is("x.setHeader('a', 1); x.end()")).toEqual({ methods: ["setHeader", "end"] });
    expect(is("return x(1)")).toBe("a function");
    expect(is("if (typeof x === 'function') return 1")).toBe("a function");
    for (const plain of ["return x.trim().split(',')", "x = new Range(x); return x.test('1')", "if (x instanceof Big) return x.plus(1)", "return x.toJSON ? x.toJSON() : x", "return x.map((y) => y.name)", "return max(1) + x.length", "return x.getTime()"]) expect(is(plain), plain).toBeUndefined();
  });

  it("is named at once", async () => {
    const at = Date.now();
    expect(await read("403")).toContain("res is an object with methods of its own (setHeader, end), and REWA passes only plain values");
    expect(Date.now() - at).toBeLessThan(5_000);
  });

  it("is never given when the function works without it, and is the reason when it does not", async () => {
    expect(await read("lines")).toBe("text: str, visit: undefined -> float; visit (a function has no form in another language)");
    expect(await read("each")).toContain("visit is a function, which REWA cannot hand from one language to another, and each fails without it");
  });

  it("does not hold up the others when the original never ends", async () => {
    const at = Date.now();
    expect(await read("endless")).toMatch(/nothing declares what n and m are, and (?:REWA stopped after 8 seconds of trying|endless failed)/);
    expect(Date.now() - at).toBeLessThan(25_000);
  }, 40_000);
});
