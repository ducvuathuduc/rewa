// A function that gives back a function, such as a decorator factory or the
// middleware of a web server: no port in another language can have it in that
// form, so it is named as not compared and never demanded.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource } from "../../src/adapters/lang/python.js";
import type { SourceAdapter } from "../../src/adapters/types.js";
import { removeTemp } from "../../src/temp.js";

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-gives-"));
  made.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
const node = new NodeSourceAdapter({ methods: true });
const python = createPythonSource({ methods: true });
afterAll(() => {
  node.dispose();
  made.forEach((dir) => removeTemp(dir));
});

/** The type of the result, or why there is none. */
const result = async (a: SourceAdapter, root: string, file: string, symbol: string): Promise<string> =>
  a.readSignature(root, { file, symbol }, undefined, true).then((s) => s.returns.t, (e: Error) => e.message);

const FUNCTION = /gives back a function, which has no form in another language/;

describe("a function of Python that gives back a function", () => {
  const root = project({
    "marks.py": `
import functools
from typing import Callable


def mark(stage):
    def wrapper(func):
        @functools.wraps(func)
        def inner(*args):
            return stage
        return inner
    return wrapper


def cached(func=None, size=2):
    def wrapper(f):
        return functools.partial(f, size)
    if func is None:
        return wrapper
    return wrapper(func)


def typed(stage: int) -> Callable[[str], str]:
    return str


KINDS = [len, sorted]


def pick(last: bool):
    return KINDS[1 if last else 0]


def total(numbers):
    def add(a, b):
        return a + b
    out = 0
    for n in numbers:
        out = add(out, n)
    return out


def twice(n: int):
    double = lambda x: x * 2
    return double(n)


class Tool:
    def __init__(self, size: int = 1):
        self.size = size

    def maker(self, by: int):
        return lambda x: x * by

    def grow(self, by: int):
        return self.size + by
`,
    "test_marks.py": "from marks import total\n\n\ndef test_total():\n    assert total([1, 2]) == 3\n",
  });

  it("is named with that reason, from its type, its body or its answers", async () => {
    for (const symbol of ["mark", "cached", "typed", "pick"]) expect(await result(python, root, "marks.py", symbol), symbol).toMatch(FUNCTION);
    expect((await python.leftOut!(root)).map((u) => `${u.symbol}: ${u.reason}`)).toEqual(["Tool.maker: it gives back a function, which has no form in another language"]);
  });

  it("is not one that only uses functions of its own", async () => {
    expect(await Promise.all(["total", "twice", "Tool.grow"].map((s) => result(python, root, "marks.py", s)))).toEqual(["int", "int", "int"]);
  });
});

describe("a function of JavaScript that gives back a function", () => {
  const root = project({
    "static.js": "module.exports = function (opts) {\n  const root = opts && opts.root\n  return function (req, res, next) { req.url === root ? res.end() : next() }\n}\n",
    "util.js": `const kinds = JSON.parse('[1]').concat([(x) => x, (x) => -x])
exports.pick = (last) => kinds[last ? 2 : 1]
exports.each = (list) => { const twice = (x) => x * 2; return list.map(twice) }
exports.maybe = (n) => { if (n > 2) return n * 2; return () => n }
`,
    "test/util.js": "const { each, maybe } = require('../util')\neach([1, 2])\nmaybe(3)\nmaybe(4)\n",
  });

  it("is named with that reason, from its body or its answers", async () => {
    expect(await result(node, root, "static.js", "default")).toMatch(/return: type .* is a function, which REWA cannot hand from one language to another/);
    expect(await result(node, root, "util.js", "pick")).toMatch(FUNCTION);
  });

  it("is not one that gives one only now and then, or uses functions of its own", async () => {
    expect(await result(node, root, "util.js", "each")).toBe("list");
    expect(await result(node, root, "util.js", "maybe")).toBe("float");
  });
});
