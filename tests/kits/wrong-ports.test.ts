// Ways a wrong port once passed, or a right one failed: one check for each.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { createKitSource, inShapeOf } from "../../src/adapters/lang/kit.js";
import { kitOf } from "../../src/adapters/lang/kits.js";
import { numberLiterals } from "../../src/adapters/lang/literals.js";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource } from "../../src/adapters/lang/python.js";
import { int, list, map, str } from "../../src/engine/canonical.js";
import type { CanonicalType } from "../../src/engine/types.js";
import { requireListing } from "../../src/toolkit-cli/shared.js";
import { findPython, pythonAvailable } from "../helpers/toolchains.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const work = mkdtempSync(join(tmpdir(), "rewa-wrong-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const put = (name: string, files: Record<string, string>): string => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, name, file)), { recursive: true });
    writeFileSync(join(work, name, file), text);
  }
  return join(work, name);
};

it("makes containers and texts equal only where the language of the port has one type for both", () => {
  const set: CanonicalType = { t: "set", of: { t: "int" } };
  const items = list([int(1), int(2)]);
  expect(inShapeOf(items, set).t).toBe("list");
  expect(inShapeOf(items, set, { oneArray: true }).t).toBe("set");
  expect(inShapeOf(str("abc"), { t: "bytes" }).t).toBe("str");
  expect(inShapeOf(str("abc"), { t: "bytes" }, { text: ["bytes"] }).t).toBe("bytes");
  expect(inShapeOf(map([]), { t: "list", of: { t: "int" } }).t).toBe("map");
  expect(inShapeOf(map([]), { t: "list", of: { t: "int" } }, { oneArray: true }).t).toBe("list");
});

it("reads the numbers a program compares with", () => {
  expect(numberLiterals("if (n > 1500 || rate < 0.35 || s.length === 65_535) return 1;")).toEqual(["1500", "0.35", "65535"]);
});

it("names the public classes it leaves out", async () => {
  const js = put("js", { "calc.mjs": "export function twice(n) { return n * 2; }\nexport class Calc { add(a, b) { return a + b; } }\n" });
  expect((await new NodeSourceAdapter().leftOut!(js)).map((u) => u.symbol)).toEqual(["Calc"]);
});

it.runIf(pythonAvailable())("names the public classes of a Python original, and calls it with the defaults a test relies on", async () => {
  const py = put("py", {
    "calc.py": "def slug(title: str, sep: str = '-', most: int | None = None) -> str:\n    return title\n\n\nclass Calc:\n    def add(self, a: int, b: int) -> int:\n        return a + b\n",
    "tests/test_calc.py": "from calc import slug\n\n\ndef test_slug():\n    assert slug('a b') == 'a b'\n    assert slug('a b', '_') == 'a b'\n",
  });
  const source = createPythonSource({ python: findPython() });
  expect((await source.leftOut!(py)).map((u) => u.symbol)).toEqual(["Calc"]);
  const signature = await source.readSignature(py, { file: "calc.py", symbol: "slug" });
  expect((await source.harvestRealInputs(py, signature)).cases.map((c) => c.args)).toEqual([
    [str("a b"), str("-"), { t: "null" }],
    [str("a b"), str("_"), { t: "null" }],
  ]);
});

const javac = kitOf("java")!.toolchain().versionQuery;
it.runIf(spawnSync(javac.command, javac.args).status === 0)("tries null where a Java original answers it, not where the original only refuses it", async () => {
  const java = put("java", {
    "Names.java": `public class Names {
  public static String initials(String name, String sep) {
    if (sep == null) throw new IllegalArgumentException("sep");
    if (name == null) return "";
    return name.substring(0, 1) + sep;
  }
  public static String upper(String name) { return name.toUpperCase(); }
}
`,
  });
  const source = createKitSource(kitOf("java")!);
  const types = async (symbol: string): Promise<CanonicalType[]> => (await source.readSignature(java, { file: "Names.java", symbol })).params.map((p) => p.type);
  expect(await types("Names.initials")).toEqual([{ t: "union", of: [{ t: "str" }, { t: "null" }] }, { t: "str" }]);
  expect(await types("Names.upper")).toEqual([{ t: "str" }]);
  source.dispose?.();
}, 60_000);

it("knows how C# and Ruby check for null", () => {
  const checks = (id: string, code: string): boolean => kitOf(id)!.nullCheck!("name").test(code);
  for (const code of ["if (name is null) return x;", "name ?? \"\"", "name?.Length", "string.IsNullOrEmpty(name)", "name != null"]) expect(checks("csharp", code)).toBe(true);
  for (const code of ["name.Length", "rename == null", "other ?? name"]) expect(checks("csharp", code)).toBe(false);
  for (const code of ["return if name.nil?", "name&.upcase", "name == nil"]) expect(checks("ruby", code)).toBe(true);
  for (const code of ["name.empty?", "a && name", "@name&.x"]) expect(checks("ruby", code)).toBe(false);
});

it("asks before it lists the functions of an original whose files are loaded for that", () => {
  for (const id of ["ruby", "php", "csharp"]) {
    const source = createKitSource(kitOf(id)!);
    expect(() => requireListing(source, false)).toThrow(/approval required/);
    expect(() => requireListing(source, true)).not.toThrow();
  }
  expect(() => requireListing(createKitSource(kitOf("java")!), false)).not.toThrow();
});

it.runIf(pythonAvailable())("fails a port that keeps state, changes a buffer, or returns another container or type", () => {
  const orig = put("orig", {
    "x.ts": `export function tags(s: string): string[] { return s.split(" "); }
export function first(data: Uint8Array): number { return data.length === 0 ? 0 : data[0]!; }
export function letters(s: string): Set<string> { return new Set(s); }
export function raw(data: Uint8Array): Uint8Array { return data.slice(); }
export function lines(s: string): boolean { return /^\\d+$/.test(s); }
export function fee(total: number): number { return total >= 1500 ? 0 : 5; }
`,
  });
  const port = put("port", {
    "x.py": `import re

_seen: list[str] = []


def tags(s: str) -> list[str]:
    _seen.extend(s.split(" "))
    return list(_seen)


def first(data: bytearray) -> float:
    if len(data) == 0:
        return 0.0
    value = float(data[0])
    data[0] = 0
    return value


def letters(s: str) -> list[str]:
    return list(dict.fromkeys(s))


def raw(data: bytes) -> str:
    return data.decode("latin-1")


def lines(s: str) -> bool:
    return bool(re.match(r"^[0-9]+$", s))


def fee(total: float) -> float:
    return 0.0 if total > 1500 else 5.0
`,
  });
  const r = spawnSync(process.execPath, ["--import", TSX, join(ROOT, "src", "rewa-cli.ts"), "gate", "--pair", "typescript->python", "--repo", orig, "--port-dir", port, "--approve", "--json"], { cwd: put("cwd", { "empty.txt": "" }), encoding: "utf8" });
  const result = JSON.parse(r.stdout) as { units: { api: string; verdict: string }[] };
  expect(result.units.filter((u) => u.verdict === "parity")).toEqual([]);
  expect(result.units.map((u) => u.api).sort()).toEqual(["fee", "first", "letters", "lines", "raw", "tags"]);
  expect(r.status).toBe(1);
}, 120_000);
