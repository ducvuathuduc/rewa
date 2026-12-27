// Parameters that a caller may leave out: a port that lost a default is stopped, a right one passes.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { createKitSource, createKitTarget } from "../../src/adapters/lang/kit.js";
import { kitOf, kotlinLib } from "../../src/adapters/lang/kits.js";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { bool, type Canonical, float, int, list, nul, str, undef } from "../../src/engine/canonical.js";
import type { CanonicalType, ObservationView, UnitSignature } from "../../src/engine/types.js";
import { pythonAvailable, rustLinks } from "../helpers/toolchains.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const work = mkdtempSync(join(tmpdir(), "rewa-defaults-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const put = (name: string, files: Record<string, string>): string => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, name, file)), { recursive: true });
    writeFileSync(join(work, name, file), text);
  }
  return join(work, name);
};
const installed = (id: string): boolean => {
  const { command, args } = kitOf(id)!.toolchain().versionQuery;
  return spawnSync(command, args).status === 0;
};

interface Row {
  api: string;
  verdict: string;
  examples?: { call: string; original: string; port: string }[];
}
interface Gated {
  units: Row[];
  notChecked: { api: string; reason: string }[];
}
const gated = (pair: string, repo: string, port: string): [number | null, Gated] => {
  const r = spawnSync(process.execPath, ["--import", TSX, join(ROOT, "src", "rewa-cli.ts"), "gate", "--pair", pair, "--repo", repo, "--port-dir", port, "--approve", "--json"], { cwd: put("cwd", { "empty.txt": "" }), encoding: "utf8" });
  return [r.status, JSON.parse(r.stdout) as Gated];
};
/** What a gate says: its exit code, the functions that match, those that differ only where a call leaves something out, and what was not checked. */
const gate = (pair: string, repo: string, port: string): unknown => {
  const [status, r] = gated(pair, repo, port);
  const lost = r.units.filter((u) => u.verdict === "failed" && u.examples!.every((e) => /undefined/.test(e.call)));
  return { status, match: r.units.filter((u) => u.verdict === "parity").map((u) => u.api).sort(), lost: lost.map((u) => u.api).sort(), other: [...r.units.filter((u) => u.verdict !== "parity" && !lost.includes(u)), ...r.notChecked] };
};

const ENV = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const STR: CanonicalType = { t: "str" };
const LEFT: CanonicalType = { t: "undefined" };
const either = (...of: CanonicalType[]): CanonicalType => ({ t: "union", of });

/** An original in a kit language: its signatures, the calls in its tests, and what it answers. */
function original(id: string, root: string, file: string) {
  const source = createKitSource(kitOf(id)!);
  const signature = (symbol: string): Promise<UnitSignature> => source.readSignature(root, { file, symbol }, undefined, true);
  return {
    types: async (symbol: string): Promise<CanonicalType[]> => (await signature(symbol)).params.map((p) => p.type),
    calls: async (symbol: string): Promise<Canonical[][]> => (await source.harvestRealInputs(root, await signature(symbol))).cases.map((c) => c.args),
    answers: async (symbol: string, ...calls: Canonical[][]): Promise<unknown[]> =>
      (await source.runCases!(root, await signature(symbol), calls.map((args) => ({ origin: "generated", args })), ENV)).map((o) => said(o!)),
  };
}
const said = (o: ObservationView): unknown => (o.kind === "return" ? ("v" in o.value ? o.value.v : null) : o.kind === "throw" ? `${o.error.kind}: ${o.error.message}` : o.reason);

/** Every function twice; the port has the first one right, and the one called ...Lost without its default. */
const twice = (code: (end: string) => string, end = "Lost"): string => `${code("")}\n${code(end)}\n`;
const portOf = (name: string, ...functions: { right: string; wrong: string }[]): string => put(`${name}-port`, { "shop.ts": functions.map((f) => `${f.right}\n${f.wrong.replace(/function (\w+)/, "function $1Lost")}`).join("\n") });
const GREET = { right: 'export function greet(name: string, greeting = "Hi"): string { return `${greeting} ${name}`; }', wrong: "export function greet(name: string, greeting: string): string { return `${greeting} ${name}`; }" };
const ADD = { right: "export function add(n: bigint, by = 1n): bigint { return n % 1000n + by % 10n; }", wrong: "export function add(n: bigint, by = 2n): bigint { return n % 1000n + by % 10n; }" };

describe.runIf(installed("php"))("PHP", () => {
  const root = put("php", {
    "shop.php": `<?php
function greet(string $name, string $greeting = "Hi"): string { return "$greeting $name"; }
function price(float $amount, float $tax = 0.25, bool $whole = false): float { $total = $amount * (1 + $tax); return $whole ? floor($total) : $total; }
function join_up($name, $sep = "-") { return $name . $sep . strtoupper($name); }
/** @param list<string> $log */
function note(string $text, array &$log = [], ?string $by = null): string { $log[] = $text; return count($log) . ($by ?? "nobody") . func_num_args(); }
function late(int $a = 1, int $b): int { return $a + $b; }
function many(string $sep = ",", string ...$parts): string { return implode($sep, $parts); }
final class Cart { public function add(int $n, int $by = 1): int { return $n % 1000 + $by % 10; } }
`,
    "tests/ShopTest.php": `<?php
greet("Ann");
greet("Ann", "Yo");
price(10.0, whole: true);
join_up("Ann");
note("a", by: "Bo");
`,
  });

  it("leaves arguments out as a caller does, and names those behind them", async () => {
    const php = original("php", root, "shop.php");
    expect(await php.types("greet")).toEqual([STR, either(STR, LEFT)]);
    expect((await php.types("note"))[2]).toEqual(either(STR, { t: "null" }, LEFT));
    expect(await php.types("join_up")).toEqual([STR, either(STR, LEFT)]);
    // PHP itself ignores a default in front of a parameter that has none.
    expect((await php.types("late")).map((t) => t.t)).toEqual(["int", "int"]);
    await expect(php.types("many")).rejects.toThrow(/variadic/);
    expect(await php.calls("greet")).toEqual([[str("Ann"), undef], [str("Ann"), str("Yo")]]);
    expect(await php.calls("price")).toEqual([[float(10), undef, bool(true)]]);
    expect(await php.calls("note")).toEqual([[str("a"), undef, str("Bo")]]);
    expect(await php.answers("price", [float(10), undef, bool(true)], [float(10), float(0), undef], [float(10), undef, undef])).toEqual(["12", "10", "12.5"]);
    expect(await php.answers("note", [str("a"), undef, undef], [str("a"), undef, str("Bo")], [str("a"), list([str("b")]), nul], [str("a"), undef, nul])).toEqual(["1nobody1", "1Bo3", "2nobody3", "1nobody3"]);
  });

  it("stops a port that lost a default, and passes one that has it", () => {
    const joined = (sep: string): string => `export function joinUp(name: string, sep = "${sep}"): string { return name + sep + name.replace(/[a-z]+/g, (s) => s.toUpperCase()); }`;
    const repo = put("php-gate", { "shop.php": `<?php
${twice((end) => `function greet${end}(string $name, string $greeting = "Hi"): string { return "$greeting $name"; }`)}
${twice((end) => `function join_up${end}($name, $sep = "-") { return $name . $sep . strtoupper($name); }`, "_lost")}
final class Cart { ${twice((end) => `public function add${end}(int $n, int $by = 1): int { return $n % 1000 + $by % 10; }`)} }
` });
    expect(gate("php->typescript", repo, portOf("php", GREET, { right: joined("-"), wrong: joined("") }, ADD))).toEqual({ status: 1, match: ["Cart::add", "greet", "join_up"], lost: ["Cart::addLost", "greetLost", "join_up_lost"], other: [] });
  }, 120_000);
});

describe.runIf(installed("ruby"))("Ruby", () => {
  const root = put("ruby", {
    "shop.rb": `def greet(name, greeting = "Hi", mark: "!")
  "#{greeting} #{name}#{mark}"
end

# @param text [String]
# @param mark [String]
def sign(text, mark:) = text + mark

# @param text [String]
# @param width [Integer]
# @param fill [String]
def pad(text, width = 4, fill = "-") = text + fill * width

# @param text [String]
# @param from [Integer, nil]
# @param to [Integer, nil]
def clip(text, from = nil,
         to = nil) = "#{text}#{from.inspect}#{to.inspect}"

# @param first [String]
# @param middle [String]
# @param last [String]
def full(first, middle = "J.", last) = "#{first} #{middle} #{last}"
`,
    "test/shop_test.rb": `greet("Ann")
greet("Ann", mark: "?")
sign("a", mark: "?")
pad("a", 2)
`,
  });

  it("leaves out optional and keyword arguments, and knows the calls that Ruby has no way to write", async () => {
    const ruby = original("ruby", root, "shop.rb");
    expect(await ruby.types("greet")).toEqual([STR, either(STR, LEFT), either(STR, LEFT)]);
    expect(await ruby.types("sign")).toEqual([STR, STR]);
    expect(await ruby.calls("greet")).toEqual([[str("Ann"), undef, undef], [str("Ann"), undef, str("?")]]);
    expect(await ruby.calls("sign")).toEqual([[str("a"), str("?")]]);
    expect(await ruby.calls("pad")).toEqual([[str("a"), int(2), undef]]);
    expect(await ruby.answers("greet", [str("Ann"), undef, undef], [str("Ann"), undef, str("?")], [str("Ann"), str("Yo"), undef])).toEqual(["Hi Ann!", "Hi Ann?", "Yo Ann!"]);
    expect(await ruby.answers("full", [str("A"), undef, str("B")])).toEqual(["A J. B"]);
    // "x" would become the width.
    expect(await ruby.answers("pad", [str("a"), undef, undef], [str("a"), int(1), str("x")], [str("a"), undef, str("x")])).toEqual(["a----", "ax", "input cannot be built: Ruby cannot leave out width and give fill"]);
    // nil says the same as nothing here.
    expect(await ruby.answers("clip", [str("a"), undef, int(3)])).toEqual(["anil3"]);
  });

  it("stops a port that lost a default or a keyword, and passes one that has both", () => {
    const greet = (mark: string): string => `export function greet(name: string, greeting = "Hi", mark = "${mark}"): string { return \`\${greeting} \${name}\${mark}\`; }`;
    const pad = (width: number): string => `export function pad(text: string, width = ${width}n, fill = "-"): string { return text + fill.repeat(Number(((width % 7n) + 7n) % 7n)); }`;
    const repo = put("ruby-gate", { "shop.rb": `${twice((end) => `def greet${end}(name, greeting = "Hi", mark: "!")
  "#{greeting} #{name}#{mark}"
end
`, "_lost")}
${twice((end) => `# @param text [String]
# @param width [Integer]
# @param fill [String]
def pad${end}(text, width = 4, fill = "-") = text + fill * (width % 7)
`, "_lost")}` });
    expect(gate("ruby->typescript", repo, portOf("ruby", { right: greet("!"), wrong: greet("") }, { right: pad(4), wrong: pad(3) }))).toEqual({ status: 1, match: ["greet", "pad"], lost: ["greet_lost", "pad_lost"], other: [] });
  }, 120_000);

  it("does not blame a port for a call that Ruby cannot write", async () => {
    const target = createKitTarget(kitOf("ruby")!);
    const dir = put("ruby-port", { "shop.rb": "def clip(text, from = nil, to = nil) = \"#{text}#{from || 0}#{to || 9}\"\n" });
    const number = either({ t: "int" }, LEFT);
    const signature: UnitSignature = { unit: { file: "shop.ts", symbol: "clip" }, params: [{ name: "text", type: STR }, { name: "from", type: number }, { name: "to", type: number }], returns: STR };
    expect((await target.build(dir, signature)).output).toBe("");
    expect(said(await target.runCase(dir, signature, { origin: "generated", args: [str("a"), undef, int(3)] }, ENV))).toBe("a03");
  });
});

describe.runIf(installed("csharp"))("C#", () => {
  const root = put("csharp", {
    "Shop.cs": `public enum Kind { Plain, Loud }
public static class Shop
{
    public static string Greet(string name, string greeting = "Hi") => greeting + " " + name;
    public static double Price(double amount, double tax = 0.25, bool whole = false) { double total = amount * (1 + tax); return whole ? System.Math.Floor(total) : total; }
    public static string Say(string text, Kind kind = Kind.Loud, Kind? other = Kind.Loud, decimal rate = 1.5m, int? n = null) => $"{text}{kind}{other}{rate}{n}";
    public static int Sum(int start = 5, params int[] more) { foreach (int x in more) start += x; return start; }
}
`,
    "tests/ShopTests.cs": `public class ShopTests { public void Works() { Shop.Greet("Ann"); Shop.Price(10, whole: true); Shop.Greet(greeting: "Yo", name: "Bo"); } }\n`,
  });

  it("leaves out optional parameters, and keeps params arrays", async () => {
    const cs = original("csharp", root, "Shop.cs");
    expect(await cs.types("Shop.Greet")).toEqual([STR, either(STR, LEFT)]);
    expect((await cs.types("Shop.Sum")).map((t) => t.t)).toEqual(["union", "list"]);
    expect(await cs.calls("Shop.Greet")).toEqual([[str("Ann"), undef], [str("Bo"), str("Yo")]]);
    expect(await cs.calls("Shop.Price")).toEqual([[float(10), undef, bool(true)]]);
    expect(await cs.answers("Shop.Price", [float(10), undef, bool(true)], [float(10), undef, undef])).toEqual(["12", "12.5"]);
    expect(await cs.answers("Shop.Say", [str("a"), undef, undef, undef, undef], [str("a"), str("Plain"), nul, undef, int(3)])).toEqual(["aLoudLoud1.5", "aPlain1.53"]);
    expect(await cs.answers("Shop.Sum", [undef, list([int(1), int(2)])])).toEqual(["8"]);
  }, 60_000);

  it("stops a port that lost a default, and passes one that has it", () => {
    const repo = put("csharp-gate", { "Shop.cs": `public static class Shop { ${twice((end) => `public static string Greet${end}(string name, string greeting = "Hi") => greeting + " " + name;`)} }
public class Cart { ${twice((end) => `public int Add${end}(int n, int by = 1) => n % 1000 + by % 10;`)} }
` });
    expect(gate("csharp->typescript", repo, portOf("csharp", GREET, ADD))).toEqual({ status: 1, match: ["Cart.Add", "Shop.Greet"], lost: ["Cart.AddLost", "Shop.GreetLost"], other: [] });
  }, 120_000);
});

describe.runIf(installed("kotlin") && kotlinLib() !== undefined)("Kotlin", () => {
  const root = put("kotlin", {
    "Shop.kt": `fun greet(name: String, greeting: String = "Hi"): String = "$greeting $name"
fun price(amount: Double, tax: Double = 0.25, whole: Boolean = false): Double { val total = amount * (1 + tax); return if (whole) Math.floor(total) else total }
fun String?.shout(times: Int = 2, end: String? = "!"): String = (this ?: "none").repeat(times) + end
fun fail(code: Int = 7): Int = throw IllegalStateException("code $code")
open class Base { open fun add(n: Int, by: Int = 1): Int = n * 2 + by }
class Cart : Base() { override fun add(n: Int, by: Int): Int = n * 2 + by }
object Till {
  fun open(at: Long = 9L, note: String? = null): String = "$at$note"
  @JvmStatic fun close(at: Char = 'z', first: Int): String = "$at$first"
}
class Desk { companion object { @JvmStatic fun name(s: String = "desk"): String = s } }
private object Safe { fun code(n: Int = 5): Int = n }
`,
    "test/ShopTest.kt": `fun works() { greet("Ann"); price(10.0, whole = true); greet(greeting = "Yo", name = "Bo") }\n`,
  });

  it("leaves arguments out of functions, methods and extension functions", async () => {
    const kt = original("kotlin", root, "Shop.kt");
    expect(await kt.types("ShopKt.greet")).toEqual([STR, either(STR, LEFT)]);
    expect((await kt.types("ShopKt.shout")).map((t) => (t.t === "union" ? t.of.map((m) => m.t) : t.t))).toEqual([["str", "null"], ["int", "undefined"], ["str", "null", "undefined"]]);
    expect(await kt.calls("ShopKt.greet")).toEqual([[str("Ann"), undef], [str("Bo"), str("Yo")]]);
    expect(await kt.calls("ShopKt.price")).toEqual([[float(10), undef, bool(true)]]);
    expect(await kt.answers("ShopKt.price", [float(10), undef, bool(true)], [float(10), undef, undef], [float(10), float(1), undef])).toEqual(["12", "12.5", "20"]);
    expect(await kt.answers("ShopKt.shout", [nul, undef, undef], [str("a"), undef, nul], [str("a"), int(1), undef])).toEqual(["nonenone!", "aanull", "a!"]);
    expect(await kt.answers("ShopKt.fail", [undef], [int(3)])).toEqual(["IllegalStateException: code 7", "IllegalStateException: code 3"]);
    expect(await kt.answers("Cart.add", [int(3), undef], [int(3), int(5)])).toEqual(["7", "11"]);
    expect(await kt.answers("Till.open", [undef, undef], [undef, str("x")], [int(1), undef])).toEqual(["9null", "9x", "1null"]);
    expect(await kt.answers("Till.close", [undef, int(4)])).toEqual(["z4"]);
    expect(await kt.answers("Desk.name", [undef], [str("b")])).toEqual(["desk", "b"]);
    expect(await kt.answers("Safe.code", [undef], [int(6)])).toEqual(["5", "6"]);
  }, 60_000);

  it("stops a port that lost a default, and passes one that has it", () => {
    const repo = put("kotlin-gate", { "Shop.kt": `${twice((end) => `fun greet${end}(name: String, greeting: String = "Hi"): String = "$greeting $name"`)}
object Cart { ${twice((end) => `fun add${end}(n: Int, by: Int = 1): Int = n % 1000 + by % 10`)} }
` });
    expect(gate("kotlin->typescript", repo, portOf("kotlin", GREET, ADD))).toEqual({ status: 1, match: ["Cart.add", "ShopKt.greet"], lost: ["Cart.addLost", "ShopKt.greetLost"], other: [] });
  }, 180_000);

  it("uses the default of a port for an argument that the original leaves out", async () => {
    const target = createKitTarget(kitOf("kotlin")!);
    const dir = put("kotlin-port", { "Shop.kt": 'fun greet(name: String, greeting: String = "Hi"): String = "$greeting $name"\n' });
    const signature: UnitSignature = { unit: { file: "shop.ts", symbol: "greet" }, params: [{ name: "name", type: STR }, { name: "greeting", type: either(STR, LEFT) }], returns: STR };
    expect((await target.build(dir, signature)).output).toBe("");
    expect(said(await target.runCase(dir, signature, { origin: "generated", args: [str("Ann"), undef] }, ENV))).toBe("Hi Ann");
  }, 60_000);
});

it.runIf(pythonAvailable())("leaves out the arguments of a Python original without types, whatever its tests give, and has no state for them afterwards", () => {
  const label = (sep: string): string => `export function label(text: string, sep${sep}: string): string { return text + sep + text; }`;
  const total = (extra: number): string => `export function total(xs: number[], extra: number[] = [${extra}], more: number[] | null = null): number { return xs.length * 100 + extra.reduce((n) => n + 10, 0) + (more ?? []).length; }`;
  const repo = put("python", {
    "shop.py": twice((end) => `def greet${end}(name, greeting="Hi"):
    return greeting + " " + name


def label${end}(text, sep="-"):
    return text + sep + text


def total${end}(xs: list[float], extra: list[float] = [1.0], more: list[float] | None = None) -> float:
    return float(len(xs) * 100 + len(extra) * 10 + len(more or []))

`, "_lost"),
    "tests/test_shop.py": 'from shop import label, label_lost\n\n\ndef test_label():\n    assert label("a") == "a-a"\n    assert label_lost("a") == "a-a"\n',
  });
  const port = portOf("python", GREET, { right: label("").replace("sep: string", 'sep = "-"'), wrong: label("") }, { right: total(1), wrong: total(1).replace("[1]", "[]") });
  expect(gate("python->typescript", repo, port)).toEqual({ status: 1, match: ["greet", "label", "total"], lost: ["greet_lost", "label_lost", "total_lost"], other: [] });
}, 120_000);

it.runIf(pythonAvailable())("does not blame a port for the default that it fills in itself", () => {
  const repo = put("ts", { "shop.ts": 'export function tag(name: string, tags: string[] = ["a", "b"]): string { return `${name}:${tags.join(",")}`; }\n' });
  const dir = put("ts-port", { "shop.py": 'def tag(name: str, tags: list[str] = ["a", "b"]) -> str:\n    return f"{name}:{\',\'.join(tags)}"\n' });
  expect(gate("typescript->python", repo, dir)).toEqual({ status: 0, match: ["tag"], lost: [], other: [] });
}, 60_000);

it("gives a JavaScript option without a default a value, though the compiler drops it beside one that has a default", async () => {
  const root = put("javascript", { "shop.mjs": "export function show({ size = 1, note } = {}) { return `${size}|${(note ?? '-').toUpperCase()}`; }\nexport function name({ first, last } = {}) { return `${last}, ${first}`.trim(); }\n" });
  const source = new NodeSourceAdapter();
  const fields = async (symbol: string): Promise<unknown> => {
    const type = (await source.readSignature(root, { file: "shop.mjs", symbol }, undefined, true)).params[0]!.type;
    return type.t === "union" ? type.of.map((m) => (m.t === "map" ? m.fields!.map((f) => f.name) : m.t)) : type;
  };
  expect(await fields("show")).toEqual([["size", "note"], "undefined"]);
  expect(await fields("name")).toEqual([["first", "last"], "undefined"]);
  source.dispose();
}, 60_000);

it.runIf(installed("ruby") && rustLinks())("checks a Rust port although Ruby cannot write every call", () => {
  const repo = put("ruby-rust", { "shop.rb": "# @param a [Integer]\n# @param b [Integer]\n# @param c [Integer]\n# @return [Integer]\ndef mix(a, b = 1, c = 2) = (a % 100) + (b % 100) * 10 + (c % 100) * 1000\n" });
  const crate = (name: string, c: number): string => put(name, {
    "Cargo.toml": '[package]\nname = "shop"\nversion = "0.1.0"\nedition = "2021"\n',
    "src/lib.rs": `pub fn mix(a: i64, b: Option<i64>, c: Option<i64>) -> i64 { a.rem_euclid(100) + b.unwrap_or(1).rem_euclid(100) * 10 + c.unwrap_or(${c}).rem_euclid(100) * 1000 }\n`,
  });
  expect(gate("ruby->rust", repo, crate("rust-right", 2))).toEqual({ status: 0, match: ["mix"], lost: [], other: [] });
  expect(gate("ruby->rust", repo, crate("rust-wrong", 3))).toEqual({ status: 1, match: [], lost: ["mix"], other: [] });
}, 180_000);

it("prints a parameter that a call may leave out as optional in every language of a port", () => {
  const registry = createDefaultRegistry();
  const params = [{ name: "name", type: STR }, { name: "greeting", type: either(STR, LEFT) }];
  const signature: UnitSignature = { unit: { file: "shop.rb", symbol: "greet" }, params, returns: STR };
  const shown = (target: string, more: UnitSignature["params"] = []): string => registry.get(`ruby->${target}`).style!.signatures()({ ...signature, params: [...params, ...more] }, false).split("\n").at(-1)!;
  expect(Object.fromEntries(["typescript", "go", "rust", "java", "kotlin", "csharp", "php", "cpp", "dart", "python"].map((t) => [t, shown(t)]))).toEqual({
    typescript: "export function greet(name: string, greeting?: string): string",
    go: "func Greet(name string, greeting *string) string",
    rust: "pub fn greet(name: &str, greeting: Option<&str>) -> String",
    java: "public static String greet(String name, String /* or null */ greeting)",
    kotlin: "fun greet(name: String, greeting: String? = null): String",
    csharp: "public static string Greet(string name, string? greeting = null)",
    php: "function greet(string $name, ?string $greeting = null): string",
    cpp: "std::string greet(const std::string& name, const std::optional<std::string>& greeting = std::nullopt)",
    dart: "String greet(String name, [String? greeting])",
    python: "def greet(name: str, greeting: str | None = None) -> str:",
  });
  expect(registry.get("php->ruby").style!.signatures()(signature, false)).toBe("def greet(name, greeting = nil)  # name [String], greeting [String, nil] -> [String]");
  const source = (id: string): string => registry.get(`${id}->typescript`).typeMap.find((r) => r.canonical === "undefined")!.source;
  expect(["php", "ruby", "csharp", "kotlin", "java", "go"].map(source)).toEqual(["left out", "left out", "left out", "left out", "unsupported", "unsupported"]);
  // TypeScript has no `?` in front of a parameter that is always given.
  expect(shown("typescript", [{ name: "mark", type: STR }])).toBe("export function greet(name: string, greeting: string | undefined, mark: string): string");
});
