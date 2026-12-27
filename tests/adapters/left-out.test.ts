// A parameter that a call may leave out and that has no form in another
// language, such as a callback, a stream or a compiled pattern: no call gives
// it, the rest is compared, and the signature names it.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter, NodeTargetAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource } from "../../src/adapters/lang/python.js";
import type { CaseEnv, SourceAdapter } from "../../src/adapters/types.js";
import { type Canonical, bool, float, int, list, object, str, undef } from "../../src/engine/canonical.js";
import type { UnitSignature } from "../../src/engine/types.js";
import { removeTemp } from "../../src/temp.js";

const ENV: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-left-out-"));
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

const names = (s: UnitSignature): string[] => s.params.map((p) => p.name);
/** What the original answers, or its error. */
async function answers(a: SourceAdapter, root: string, s: UnitSignature, ...calls: Canonical[][]): Promise<unknown[]> {
  const seen = await a.runCases!(root, s, calls.map((args) => ({ origin: "generated" as const, args })), ENV);
  return seen.map((o) => (o?.kind === "return" ? (o.value as { v?: unknown }).v : o?.kind === "throw" ? o.error : o));
}

describe("an optional parameter of Python without a form", () => {
  const MD = `
import re
from dataclasses import dataclass
from typing import IO, Callable, Iterable, NotRequired, Optional, TypedDict


class Options(TypedDict):
    width: int
    on_error: NotRequired[Callable[[str], None]]


class Markdown:
    def __init__(self, tab_width: int = 4, link_patterns: Optional[Iterable[tuple[re.Pattern, str]]] = None, safe: bool = False, *, log: Optional[IO[str]] = None):
        self.tab_width = tab_width
        self.safe = safe
        self._links = link_patterns
        self._log = log

    def tab(self, width: int, hook: Optional[Callable[[str], str]] = None, twice: bool = False) -> None:
        self.tab_width = width * 2 if twice else width

    def convert(self, text: str, hook: Optional[Callable[[str], str]] = None, upper: bool = False) -> str:
        out = text.replace("\\t", "." * self.tab_width)
        out = out.replace("<", "&lt;") if self.safe else out
        return out.upper() if upper else out

    def every(self, visit: Callable[[str], None]) -> int:
        return 0


@dataclass
class Table:
    width: int = 2
    key: Optional[Callable[[str], int]] = None
    fill: str = " "

    def pad(self, text: str) -> str:
        return text.ljust(self.width, self.fill)


def render(text: str, hook: Optional[Callable[[str], str]] = None, width: int = 4, /, *, log: IO[str] = None, end: str = "") -> str:
    return text.replace("\\t", "." * width) + end


def fit(text: str, options: Options) -> "Html":
    return Html(text.ljust(options["width"], "."))


class Html(str):
    toc: Optional[str] = None


def each(items: list[int], visit: Callable[[int], None]) -> int:
    return len(items)
`;
  const TESTS = `
from md import Markdown, render

def test_render():
    assert render("a\\tb", None, 2) == "a..b"
    assert render("a\\tb") == "a....b"
    assert render("a", str.upper, 3) == "a"
    assert Markdown(2, None, True).convert("<\\t", None, True) == "&LT;.."
`;
  const root = project({ "md.py": MD, "tests/test_md.py": TESTS });
  const signature = (symbol: string): Promise<UnitSignature> => python.readSignature(root, { file: "md.py", symbol }, undefined, true);

  it("keeps its default in every call, and the parameters after it get their values", async () => {
    const s = await signature("render");
    expect(names(s)).toEqual(["text", "width", "end"]);
    expect(s.omitted).toEqual(["hook (Callable has no form in another language)", "log (IO has no form in another language)"]);
    expect(await answers(python, root, s, [str("a\tb"), int(1), str("!")], [str("\t"), undef, undef])).toEqual(["a.b!", "...."]);
  });

  it("is no reason to skip a class: the constructor, a method and the calls before go without it", async () => {
    const s = await signature("Markdown.convert");
    expect(names(s)).toEqual(["new tab_width", "new safe", "calls", "text", "upper"]);
    expect(s.omitted).toEqual(["new link_patterns (Pattern has no form in another language)", "new log (IO has no form in another language)", "hook (Callable has no form in another language)"]);
    const before = list([object([[".", str("tab")], ["width", int(1)], ["twice", bool(true)]])]);
    expect(await answers(python, root, s, [int(3), bool(true), list([]), str("<\t"), bool(true)], [int(3), bool(false), before, str("a\t"), undef])).toEqual(["&LT;...", "a.."]);
    expect(await answers(python, root, await signature("Table.pad"), [int(4), str("-"), list([]), str("ab")])).toEqual(["ab--"]);
  });

  it("is named when it is a key that a dict may lack", async () => {
    const s = await signature("fit");
    expect(s.omitted).toEqual(["options.on_error"]);
    expect(s.returns).toEqual({ t: "str" });
    expect(await answers(python, root, s, [str("ab"), object([["width", int(4)]])])).toEqual(["ab.."]);
  });

  it("is left out of the calls in tests too, whose other values are used", async () => {
    const calls = await python.harvestRealInputs(root, await signature("render"));
    expect(calls.cases.map((c) => c.args)).toEqual([[str("a\tb"), int(2), undef], [str("a\tb"), undef, undef], [str("a"), int(3), undef]]);
    const { cases } = await python.harvestRealInputs(root, await signature("Markdown.convert"));
    expect(cases[0]!.args).toEqual([int(2), bool(true), list([]), str("<\t"), bool(true)]);
  });

  it("still keeps a function from being compared when every call has to give it", async () => {
    await expect(signature("each")).rejects.toThrow("visit (Callable[[int], None]): Callable[[int], None] cannot be compared across languages");
    expect((await python.discoverUnits(root)).map((u) => u.symbol)).toEqual(["Markdown.tab", "Markdown.convert", "Table.pad", "render", "fit", "each"]);
    expect((await python.leftOut!(root)).map((u) => `${u.symbol}: ${u.reason}`)).toEqual(["Markdown.every: visit: Callable[[str], None] cannot be compared across languages"]);
  });
});

describe("an optional parameter of TypeScript and JavaScript without a form", () => {
  const TEXT = `
import type { Writable } from "node:stream";
export type Visit = (word: string) => string;
export class Log { private lines: string[] = []; add(line: string): void { this.lines.push(line); } }
export interface Options { width?: number; signal?: AbortSignal; onWord?: Visit }

export function pad(text: string, visit?: Visit, width = 4, log?: Log): string {
  return (visit === undefined ? text : visit(text)).padEnd(width, ".");
}
export function fit(text: string, options: Options = {}): string {
  return (options.onWord ?? ((w: string) => w))(text).padEnd(options.width ?? 3, "-");
}
export function each(words: string[], visit: Visit): string[] { return words.map(visit); }

export class Page {
  private out = "";
  constructor(readonly width = 3, private readonly to?: Writable, readonly fill = ".") {}
  add(text: string, visit?: Visit): void { this.out += visit === undefined ? text : visit(text); }
  line(text: string, visit?: Visit, twice = false): string { return (this.out + text + (twice ? text : "")).padEnd(this.width, this.fill); }
}
`;
  const root = project({
    "text.ts": TEXT,
    "text.test.ts": 'import { Page, pad } from "./text";\npad("a", undefined, 2);\npad("b", (w) => w, 3);\nnew Page(5, undefined, "*").line("a", undefined, true);\n',
    "old.js": "/**\n * @param {string} text\n * @param {(s: string) => string} [visit]\n * @param {number} [width]\n * @returns {string}\n */\nexports.pad = function (text, visit, width) { return (visit ? visit(text) : text).padEnd(width || 2, '.') }\n",
  });
  const signature = (file: string, symbol: string): Promise<UnitSignature> => node.readSignature(root, { file, symbol }, undefined, true);

  it("keeps its place with nothing in it, and the parameters after it get their values", async () => {
    const s = await signature("text.ts", "pad");
    expect(names(s)).toEqual(["text", "width"]);
    expect(s.omitted).toEqual(["visit (a function has no form in another language)", "log (Log has no form in another language)"]);
    expect(await answers(node, root, s, [str("a"), float(3)], [str("a"), undef])).toEqual(["a..", "a..."]);
    const js = await signature("old.js", "pad");
    expect(names(js)).toEqual(["text", "width"]);
    expect(await answers(node, root, js, [str("a"), float(3)], [str("a"), undef])).toEqual(["a..", "a."]);
    expect((await node.harvestRealInputs(root, s)).cases.map((c) => c.args)).toEqual([[str("a"), float(2)], [str("b"), float(3)]]);
  });

  it("is named when it is a property that an options object may lack", async () => {
    const s = await signature("text.ts", "fit");
    expect(s.omitted).toEqual(["options.signal", "options.onWord"]);
    expect(await answers(node, root, s, [str("a"), object([["width", float(2)]])], [str("a"), undef])).toEqual(["a-", "a--"]);
  });

  it("is no reason to skip a class", async () => {
    const s = await signature("text.ts", "Page.line");
    expect(names(s)).toEqual(["new width", "new fill", "calls", "text", "twice"]);
    expect(s.omitted).toEqual(["new to (Writable has no form in another language)", "visit (a function has no form in another language)"]);
    const before = list([object([[".", str("add")], ["text", str("<")]])]);
    expect(await answers(node, root, s, [float(6), str("*"), before, str("ab"), bool(true)], [undef, undef, list([]), str("a"), undef])).toEqual(["<abab*", "a.."]);
    expect((await node.harvestRealInputs(root, s)).cases[0]!.args).toEqual([float(5), str("*"), list([]), str("a"), bool(true)]);
    expect((await node.discoverUnits(root)).map((u) => u.symbol)).toEqual(["pad", "each", "fit", "pad", "Log.add", "Page.add", "Page.line"]);
  });

  it("still keeps a function from being compared when every call has to give it", async () => {
    await expect(signature("text.ts", "each")).rejects.toThrow("text.ts#each parameter visit: type Visit is a function");
  });

  it("may stand in the port as well, and need not", async () => {
    const s = await signature("text.ts", "pad");
    const port = new NodeTargetAdapter();
    const said = async (text: string): Promise<unknown> => {
      const dir = project({ "text.ts": text });
      expect(await port.build(dir, s)).toMatchObject({ exitCode: 0 });
      return ((await port.runCases(dir, s, [{ origin: "generated", args: [str("a"), float(3)] }], ENV))[0] as { value?: { v: string } }).value?.v;
    };
    try {
      expect(await said('export function pad(text: string, visit?: (w: string) => string, width = 4): string { return text.padEnd(width, "."); }')).toBe("a..");
      expect(await said('export function pad(text: string, width = 4): string { return text.padEnd(width, "."); }')).toBe("a..");
      expect(await said('export function pad(text: string, width = 4): string { return text.padEnd(4, "."); }')).toBe("a...");
    } finally {
      port.dispose();
    }
  });
});
