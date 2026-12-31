// Functions of Python that a call reaches only by a rule of the language: those
// of a class, those with `**options`, and those with a random salt inside.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { defaultPairs } from "../../src/adapters/index.js";
import { resolveGoSymbol } from "../../src/adapters/lang/go.js";
import { SignatureCache } from "../../src/adapters/lang/node.js";
import { createPythonSource } from "../../src/adapters/lang/python.js";
import { goStyle, rustStyle, typescriptStyle } from "../../src/adapters/pairs/style.js";
import { kitPair } from "../../src/adapters/pairs/kits.js";
import type { CaseEnv } from "../../src/adapters/types.js";
import { type Canonical, bool, int, list, str, undef } from "../../src/engine/canonical.js";
import type { UnitSignature } from "../../src/engine/types.js";
import { FIXTURES, type Gated, first, gated, work } from "../helpers/class-gate.js";
import { rustLinks } from "../helpers/toolchains.js";

const root = join(FIXTURES, "printer");
const ENV: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const python = createPythonSource({ methods: true });
const signature = (symbol: string): Promise<UnitSignature> => python.readSignature(root, { file: "printer.py", symbol }, undefined, true);
const names = (s: UnitSignature): string[] => s.params.map((p) => p.name);
async function answers(s: UnitSignature, ...calls: Canonical[][]): Promise<unknown[]> {
  const seen = await python.runCases!(root, s, calls.map((args) => ({ origin: "generated" as const, args })), ENV);
  return seen.map((o) => (o?.kind === "return" ? (o.value as { v?: unknown }).v : o));
}

describe("a class of Python with several bases", () => {
  it("is made as the first class with a constructor says, not as a mixin before it", async () => {
    const s = await signature("Shelf.size");
    expect(names(s)).toEqual(["new words", "calls"]);
    expect(await answers(s, [list([str("a"), str("b")]), list([])])).toEqual(["2"]);
  });
});

describe("a class that extends a generic class of the program", () => {
  it("is made as that class says", async () => {
    const s = await signature("Pile.top");
    expect(names(s)).toEqual(["new words", "calls"]);
    expect(await answers(s, [list([str("a"), str("b")]), list([])])).toEqual(["b"]);
  });
});

describe("a function that belongs to a class of Python", () => {
  it("is a function with the name of the class in front, also where a port has no objects", async () => {
    const listed = async (methods: boolean): Promise<string[]> => (await createPythonSource({ methods }).discoverUnits(root)).map((u) => u.symbol);
    expect(await listed(true)).toEqual(expect.arrayContaining(["Font.info", "Font.height", "Shelf.size", "label"]));
    expect(await listed(false)).toEqual(["Page.height", "Font.info", "Font.height", "framed", "draw", "label", "quoted", "ticket", "coupon", "marked", "merged"]);
    expect((await python.leftOut!(root)).map((u) => u.symbol)).toEqual(["Titled"]);
  });

  it("has the parameters that a caller writes, and the calls of the tests", async () => {
    const info = await signature("Font.info");
    expect([names(info), info.calls]).toEqual([["name", "short"], undefined]);
    expect(await answers(info, [str("slant"), bool(true)], [str("slant"), undef])).toEqual(["SLA", "SLANT"]);
    expect((await python.harvestRealInputs(root, info)).cases.map((c) => c.args)).toEqual([[str("slant"), bool(true)]]);
    expect((await python.harvestRealInputs(root, await signature("Font.height"))).cases.map((c) => c.args)).toEqual([[str("big")]]);
  });
});

describe("a port of a function that belongs to a class", () => {
  it("is planned with its class, because another class of the file may have one of the same name", async () => {
    const s = await signature("Page.height");
    expect([typescriptStyle, goStyle, rustStyle].map((style) => style.signatures()(s, false))).toEqual([
      "export function pageHeight(rows: bigint): bigint",
      "func PageHeight(rows int64) int64",
      "impl Page { pub fn height(rows: i64) -> i64 }",
    ]);
    expect(["java", "csharp", "php", "ruby"].map((t) => kitPair("python", t).style!.signatures()(s, false))).toEqual([
      "public static long pageHeight(long rows)",
      "public static long PageHeight(long rows)",
      "function pageHeight(int $rows): int",
      "def page_height(rows)  # rows [Integer] -> [Integer]",
    ]);
    expect([["FontHeight", "PageHeight", "Height"], ["Height"], ["FontHeight"]].map((names) => resolveGoSymbol("Page.height", names))).toEqual(["PageHeight", "Height", undefined]);
  });

  it("shows the return type of a method that gives a new object of its class", () => {
    const dir = join(work, "m5-point");
    mkdirSync(dir);
    writeFileSync(join(dir, "point.ts"), "export class Point {\n  constructor(readonly x: number) {}\n  shift(dx: number): Point { return new Point(this.x + dx); }\n  me(): this { return this; }\n  set(x: number): void { void x; }\n}\n");
    const cache = new SignatureCache();
    const s = cache.read(join(dir, "point.ts"), { file: "point.ts", symbol: "Point.shift" });
    expect(rustStyle.signatures()(s, false)).toBe("impl Point { pub fn new(x: f64) -> Point; pub fn x(&self) -> f64; pub fn shift(&mut self, dx: f64) -> Self }");
    expect(rustStyle.signatures()(cache.read(join(dir, "point.ts"), { file: "point.ts", symbol: "Point.me" }), false)).not.toContain("-> Self");
    expect(rustStyle.signatures()(cache.read(join(dir, "point.ts"), { file: "point.ts", symbol: "Point.set" }), false)).toContain("pub fn set(&mut self, x: f64) }");
    cache.clear();
  });

  it("is found in TypeScript as a static method and as a function with the class in its name", { timeout: 60_000 }, async () => {
    const forms = { static: "export class Font { static height(name: string): bigint { return 1n; } }\nexport class Page { static height(rows: bigint): bigint { return rows * 12n; } }\n", plain: "export function fontHeight(name: string): bigint { return 1n; }\nexport function pageHeight(rows: bigint): bigint { return rows * 12n; }\n" };
    const s = await signature("Page.height");
    for (const [form, text] of Object.entries(forms)) {
      const port = join(work, `page-${form}`);
      mkdirSync(port);
      writeFileSync(join(port, "font.ts"), text);
      const target = defaultPairs().find((p) => p.pair === "python->typescript")!.target();
      expect(await target.build(port, s)).toMatchObject({ exitCode: 0 });
      expect(await target.runCase(port, s, { origin: "generated", args: [int(2)] }, ENV)).toMatchObject({ kind: "return", value: { v: "24" } });
    }
  });
});

describe("a class with a text form and operators", () => {
  const BOX = `class Box:
    def __init__(self, n: int) -> None:
        self.n = n

    def __str__(self) -> str:
        return "<" + str(self.n) + ">"

    def __eq__(self, other: "Box") -> bool:
        return self.n == other.n

    def __len__(self) -> int:
        return self.n

    def twice(self) -> int:
        return self.n * 2
`;

  it("lists __str__ as a method and names the operators as not compared", async () => {
    const dir = join(work, "box-py");
    mkdirSync(dir);
    writeFileSync(join(dir, "box.py"), BOX);
    expect((await python.discoverUnits(dir)).map((u) => u.symbol)).toEqual(["Box.__str__", "Box.twice"]);
    const s = await python.readSignature(dir, { file: "box.py", symbol: "Box.__str__" });
    expect([names(s), s.calls, s.returns]).toEqual([["new n", "calls"], 1, { t: "str" }]);
    const out = await python.leftOut!(dir);
    expect(out.map((u) => u.symbol)).toEqual(["Box.__eq__", "Box.__len__"]);
    expect(out.map((u) => u.reason)).toEqual([
      "__eq__ is an operator of the class. REWA compares methods and __str__, but not operators. Compare it through a small program that calls it, once in each language: rewa app replay --help",
      "__len__ is an operator of the class. REWA compares methods and __str__, but not operators. Compare it through a small program that calls it, once in each language: rewa app replay --help",
    ]);
  });
});

describe("options by name", () => {
  it("are parameters with the names, types and defaults of the function that takes them", async () => {
    const s = await signature("draw");
    expect(s.params).toEqual([
      { name: "text", type: { t: "str" } },
      { name: "width", type: { t: "union", of: [{ t: "int" }, { t: "undefined" }] }, default: { t: "int", v: "5" } },
      { name: "fill", type: { t: "union", of: [{ t: "str" }, { t: "undefined" }] }, default: { t: "str", v: "*" } },
    ]);
    expect(s.returns).toEqual({ t: "str" });
    expect(await answers(s, [str("ab"), int(4), str("-")], [str("ab"), undef, undef])).toEqual(["ab-", "ab*"]);
  });

  it("are what the function reads, also in a function that gets them as a whole, without what the program writes itself", async () => {
    const s = await signature("label");
    expect(names(s)).toEqual(["text", "limit", "case", "loud"]);
    expect(s.params[2]!.type).toEqual({ t: "union", of: [{ t: "null" }, { t: "str", values: ["upper", "lower"] }, { t: "undefined" }] });
    expect(await answers(s, [str("Ada Lovelace"), int(3), str("upper"), bool(true)], [str("Ada"), undef, undef, undef])).toEqual(["ADA!", "Ada"]);
    expect((await python.harvestRealInputs(root, s)).cases.map((c) => c.args)).toEqual([[str("Ada Lovelace"), int(3), str("upper"), bool(true)], [str("Ada"), undef, undef, undef]]);
  });

  it("keep a function from being compared when nothing says which names there are", async () => {
    await expect(signature("merged")).rejects.toThrow("options: the code does not say which names **options takes");
  });
});

describe.runIf(rustLinks())("a Rust port of them", () => {
  let right: [number | null, Record<string, string>, Gated];
  beforeAll(() => void (right = gated("printer", undefined, "python->rust")), 300_000);

  it("passes when it is right, and a random number that shows is named", () => {
    const [status, verdicts, r] = right;
    expect(verdicts).toEqual(Object.fromEntries(["Shelf.size", "Shelf.longest", "Pile.top", "Font.info", "Font.height", "Page.height", "framed", "draw", "label", "quoted", "marked"].map((n) => [n, "parity"])));
    expect([status, Object.fromEntries(r.notChecked.map((n) => [n.api, n.reason]))]).toEqual([3, {
      ticket: expect.stringContaining("another answer when it is called again"),
      coupon: expect.stringContaining("another answer when it is called again"),
      merged: expect.stringContaining("**options"),
      Titled: "its methods are not compared: title. Titled works only as a base of other classes, which bring words. Compare it through a class that extends it",
    }]);
  });

  it("fails for a mistake in each of them", () => {
    const wrong = (from: string, to: string, api: string) => {
      const [status, verdicts, r] = gated("printer", [from, to], "python->rust");
      expect([api, status, verdicts[api]]).toEqual([api, 1, "failed"]);
      return first(r, api);
    };
    expect(wrong("limit.unwrap_or(8)", "limit.unwrap_or(9)", "label").call).toMatch(/^label\(/);
    expect(wrong("out.push_str(&rest[from..end]);", "out.push_str(&rest[from..end].replace(' ', \"_\"));", "quoted").call).toMatch(/".* .*"/);
  }, 600_000);
});
