import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type DefaultRegistry, createDefaultRegistry } from "../../src/adapters/index.js";
import { KitBuildError } from "../../src/adapters/lang/kit.js";
import type { AdapterPair, SourceAdapter } from "../../src/adapters/types.js";
import { type PlannedPackage, type Rewrite, HOME, writeJson } from "../../src/rewrite/state.js";
import { assignUnits, asksToRun, declarations, findLater, findUnits, plainReason } from "../../src/rewrite/units.js";
import { pythonAvailable } from "../helpers/toolchains.js";
import { project } from "./project.js";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })));

/** A rewrite whose packages have one file each, called like the file; every one uses the ones after it. */
function rewrite(to: string, language: string, files: Record<string, string>, target = (f: string): string => f): Rewrite {
  const root = project(files);
  made.push(root);
  mkdirSync(join(root, HOME), { recursive: true });
  const names = Object.keys(files);
  const packages = names.map((f, i): PlannedPackage => ({ id: f, language, part: "code", files: [{ path: f, to: `${to}/${target(f)}`, lines: 1 }], uses: names.slice(i + 1), usedBy: [] }) as unknown as PlannedPackage);
  const plan = { schema: "rewa.rewrite/1", to, out: to, name: "shop", packages, unread: [] } as unknown as Rewrite["plan"];
  writeJson(join(root, HOME, "plan.json"), plan);
  return { root, dir: join(root, HOME), port: join(root, to), plan };
}

/** A pair whose original is read without a compiler: every function takes a text and gives a number. */
const pair = (source: Partial<SourceAdapter> = {}): AdapterPair =>
  ({ source: () => ({ readSignature: async (_root: string, unit: object) => ({ unit, params: [{ name: "x", type: { t: "str" } }], returns: { t: "int" } }), ...source }) }) as unknown as AdapterPair;
const registry = (source: Partial<SourceAdapter>, pairs = ["typescript->go"]): DefaultRegistry => ({ has: (id: string) => pairs.includes(id), get: () => pair(source) }) as unknown as DefaultRegistry;

/** What REWA says about the function `f` of the first file. */
async function about(files: Record<string, string>, language = "typescript"): Promise<string | undefined> {
  const r = rewrite("go", language, files);
  const [p] = r.plan.packages;
  p!.units = [{ file: p!.id, symbol: /\.(?:go|cs)$/.test(p!.id) ? "F" : "f" }];
  const [row] = await declarations(pair(), r, p!, false);
  return row!.error;
}

describe("functions that no check calls", () => {
  it.each([
    ["a.ts", 'import { rmSync } from "node:fs";\nexport function f(x: string) { rmSync(x); }'],
    ["a.ts", 'import { rm } from "node:fs/promises";\nexport async function f(x: string) { await rm(x, { recursive: true }); }'],
    ["a.ts", "export function f(x: string) { fs.mkdirSync(x, { recursive: true }); }"],
    ["a.ts", "export const f = (x: string) => fetch(x);"],
    ["a.js", 'const fs = require("fs");\nexports.f = function f(x) { fs.promises.writeFile(x, ""); };'],
    ["a.js", 'const { exec } = require("child_process");\nfunction f(x) { exec(x); }\nmodule.exports = { f };'],
    ["a.js", "async function f(x) { await User.deleteMany({ name: x }); }"],
    ["a.py", "import os\ndef f(x):\n    os.remove(x)\n"],
    ["a.py", 'def f(x):\n    with open(x, "w") as out:\n        out.write("")\n'],
    ["a.py", "def f(x):\n    Path(x).mkdir(parents=True)\n"],
    ["a.py", "def f(x):\n    db.session.add(x)\n    db.session.commit()\n"],
    ["a.py", 'def f(x):\n    cursor.execute("DELETE FROM users WHERE name = ?", (x,))\n'],
    ["a.py", "def f(x):\n    Path(x).touch()\n"],
    ["a.go", "package a\n\nfunc F(x string) error { return os.RemoveAll(x) }\n"],
    ["a.go", "package a\n\nfunc F(x string) error { return os.MkdirAll(x, 0o755) }\n"],
    ["a.go", "package a\n\nfunc F(x string) error { _, err := db.Exec(x); return err }\n"],
    ["a.go", "package a\n\nfunc F(x string) error { return exec.Command(x).Run() }\n"],
    ["A.java", "class A { static void f(String x) { new java.io.File(x).delete(); } }"],
    ["A.java", "class A { static void f(String x) throws Exception { Files.deleteIfExists(Path.of(x)); } }"],
    ["A.kt", 'fun f(x: String) { File(x).writeText("") }'],
    ["A.cs", "class A { static void F(string x) { Directory.Delete(x, true); } }"],
    ["a.php", "<?php\nfunction f($x) { unlink($x); }"],
    ["a.php", "<?php\nfunction f($x) { rename($x, $x . '.old'); }"],
    ["a.php", "<?php\nfunction f($x) { global $db; $db->query($x); }"],
    ["a.rb", "def f(x)\n  FileUtils.rm_rf(x)\nend\n"],
    ["a.rb", "def f(x)\n  User.create!(name: x)\nend\n"],
    ["a.rb", 'def f(x)\n  system "rm #{x}"\nend\n'],
    ["a.rs", "pub fn f(x: &str) { std::fs::remove_dir_all(x).unwrap(); }"],
    ["a.cpp", "void f(std::string x) { std::filesystem::remove_all(x); }"],
    ["a.cpp", "void f(std::string x) { std::remove(x.c_str()); }"],
    ["a.cpp", "void f(const char* x) { FILE* out = fopen(x, \"w\"); fclose(out); }"],
    ["a.dart", "void f(String x) { File(x).deleteSync(); }"],
  ])("changes something: %s %s", async (file, text) => {
    expect(await about({ [file]: text })).toBe("it changes files or a database, starts programs or uses the network, and REWA calls no such function");
  });

  it.each([
    ["a.ts", 'export function f(x: string) { return x.replace("a", "b"); }'],
    ["a.ts", 'export function f(x: Map<string, number>) { x.delete("a"); return x.size; }'],
    ["a.ts", 'import { readFileSync } from "node:fs";\nexport function f(x: string) { return readFileSync(x, "utf8"); }'],
    ["a.ts", "export function f(x: string) { return x.length; }\nexport function clean(x: string) { unlinkSync(x); }"],
    ["a.ts", "export function f(x: string) { return /a/.exec(x)?.index ?? 0; }"],
    ["a.ts", 'export function f(x: object) { return Reflect.get(x, "system"); }'],
    ["a.ts", "// A same-origin fetch() sends it too.\nexport const f = (x: string) => x;"],
    ["a.ts", "export function f(x: string) { return { exec(input: string): string { return input + x; } }.exec(x); }"],
    ["a.py", 'def f(path):\n    return path.replace("a", "b")\n'],
    ["a.py", "def f(files):\n    files.append(1)\n    return files\n"],
    ["a.go", "package a\n\nfunc F(x string) string { return path.Join(x, \"..\") }\n"],
    ["a.go", "package a\n\nfunc F(m map[string]int, x string) { delete(m, x) }\n"],
    ["a.rb", 'def f(x)\n  x.delete("a")\nend\n'],
    ["a.php", "<?php\nfunction f(array $x) { $copy = $x; return count($copy); }"],
    ["a.cpp", "int f(std::vector<int> x) { x.erase(std::remove(x.begin(), x.end(), 1), x.end()); return x.size(); }"],
    ["A.java", "class A { static int f(java.util.Set<String> x) { x.remove(\"a\"); return Runtime.getRuntime().availableProcessors() > 0 ? x.size() : 0; } }"],
    ["A.cs", "class A { static int F(string x) => x.Replace(\"a\", \"b\").Length; }"],
    ["a.rs", "pub fn f(x: &str) -> String { x.replace(\"a\", \"b\") }"],
  ])("changes nothing: %s %s", async (file, text) => {
    expect(await about({ [file]: text })).toBeUndefined();
  });

  it("does not refuse a pure function that raises a class, when another class of the file writes a file", async () => {
    const py = `import shutil
class Problem(Exception):
    def __init__(self, msg):
        super().__init__(msg)
class Store:
    def __init__(self, path):
        shutil.copy("a", path)
def f(x):
    if x:
        raise Problem(x)
    return x
`;
    expect(await about({ "a.py": py }, "python")).toBeUndefined();
  });

  it("follows the functions that one calls or hands on, also into other files", async () => {
    const save = "export function save(x: string) { writeFileSync(x, x); }";
    const no = /^it changes files/;
    expect(await about({ "a.ts": "export function f(x: string) { return tidy(x); }\nfunction tidy(x: string) { return save(x); }", "b.ts": save })).toMatch(no);
    expect(await about({ "a.ts": "export function f(x: string[]) { return x.map(save); }", "b.ts": "export const other = 1;", "c.ts": save })).toMatch(no);
    expect(await about({ "a.ts": "export function f(x: string) { return tidy(x); }", "b.ts": `export function tidy(x: string) { return x; }\n${save}` })).toBeUndefined();
  });
});

describe("the functions of a package", () => {
  const unit = (file: string, symbol: string) => ({ file, symbol });

  it("come from the files of the plan, and a language that cannot be read is named with the reason", async () => {
    const r = rewrite("go", "typescript", { "src/a.ts": "", "src/b.ts": "", "all.ts": "" });
    r.plan.packages[2]!.part = "outline";
    const list = (root: string) => [unit("a.ts", "one"), unit("b.ts", "two"), unit("c.test.ts", "three"), unit("../all.ts", "four")].filter(() => root.endsWith("src"));
    const reads = { discoverUnits: async (root: string) => list(root), leftOut: async () => [{ ...unit("b.ts", "handle"), reason: "x is a function" }] };
    expect(await findUnits(registry(reads), r.root, "go", r.plan.packages, { approved: false, from: "src" })).toEqual({
      units: [unit("src/a.ts", "one"), unit("src/b.ts", "two")], uncalled: [{ ...unit("src/b.ts", "handle"), reason: "x is a function" }], unread: [], modules: new Map(),
    });
    const why = async (source: Partial<SourceAdapter>, approved = false, pairs?: string[]) => (await findUnits(registry(source, pairs), r.root, "go", r.plan.packages, { approved })).unread.map((u) => u.why);
    expect(await why(reads, false, [])).toEqual(["REWA cannot call TypeScript functions yet"]);
    expect(await why({ ...reads, listingRuns: true })).toEqual(["listing them loads the files, which runs code in them. Allow it with --approve"]);
    expect(await why({ ...reads, listingRuns: true }, true)).toEqual([]);
    expect(await why({ discoverUnits: async () => { throw new Error(`compiling\n${join(r.root, "src/a.ts")}:3: error: no such thing\n1 error`); } })).toEqual(["src/a.ts:3: error: no such thing"]);
  });

  it("get a name in the port where theirs is not enough", () => {
    const files = { "cart/a.ts": "export default function total() {}", "cart/b.ts": "export default (x: number) => x;", "cart/c.ts": "", "other/total.ts": "" };
    const names = (to: string, language = "typescript"): unknown => {
      const r = rewrite(to, language, files);
      assignUnits(r.plan, r.root, { units: [unit("cart/a.ts", "default"), unit("cart/b.ts", "default"), unit("cart/c.ts", "total"), unit("cart/c.ts", "Cart.total"), unit("cart/c.ts", "Item.total"), unit("other/total.ts", "total")], uncalled: [{ ...unit("cart/b.ts", "run"), reason: "it is a class" }] }, r.plan.packages);
      return r.plan.packages.map((p) => [...p.units!.map((u) => u.name ?? u.symbol), ...(p.uncalled ?? []).map((u) => `${u.name}: ${u.reason}`)]);
    };
    // In Go all files of a folder share their names; elsewhere a file has its own.
    expect(names("go", "java")).toEqual([["total"], ["b", "run: it is a class"], ["cTotal", "cartTotal", "itemTotal"], ["total"]]);
    expect(names("rust", "java")).toEqual([["total"], ["b", "run: it is a class"], ["total", "cartTotal", "itemTotal"], ["total"]]);
    // A method of an object belongs to its class in the port too.
    expect(names("rust")).toEqual([["total"], ["b", "run: it is a class"], ["total", "Cart.total", "Item.total"], ["total"]]);
  });

  it("are looked for again when `start` could not read them, and the first names stay", async () => {
    const r = rewrite("go", "typescript", { "a.ts": "", "b.ts": "" });
    const [a, b] = r.plan.packages as [PlannedPackage, PlannedPackage];
    expect(await findLater(registry({ discoverUnits: async () => { throw new Error("no compiler"); } }), r, a, false)).toBe("no compiler");
    expect(a.units).toBeUndefined();
    expect(await findLater(registry({ discoverUnits: async () => [unit("a.ts", "one"), unit("b.ts", "two")] }), r, a, false)).toBeUndefined();
    expect([a.units, b.units]).toEqual([[unit("a.ts", "one")], undefined]);
    // Another agent reads the plan as `start` wrote it, and finds what the first one stored.
    const again = rewrite("go", "typescript", { "a.ts": "", "b.ts": "" });
    Object.assign(again, { root: r.root, dir: r.dir });
    expect(await findLater(registry({ discoverUnits: async () => [unit("b.ts", "two")] }), again, again.plan.packages[1]!, false)).toBeUndefined();
    expect(again.plan.packages.map((p) => p.units)).toEqual([[unit("a.ts", "one")], [unit("b.ts", "two")]]);
  });
});

describe("declarations", () => {
  const open = { t: "union", of: [{ t: "int" }, { t: "str" }], open: true };
  const names = (p: PlannedPackage, ...symbols: string[]): void => void (p.units = symbols.map((symbol) => ({ file: p.id, symbol })));

  it("are read once, and again when the original may be called and a type is unknown without that", async () => {
    const r = rewrite("go", "javascript", { "a.js": "function one(x) {}\nfunction two(x) {}\nfunction three(x) {}\n" });
    const p = r.plan.packages[0]!;
    names(p, "one", "two", "three");
    const reads: string[] = [];
    const reader = pair({
      readSignature: (async (_root: string, u: { symbol: string }, _evidence: unknown, run: boolean) => {
        reads.push(`${u.symbol}${run ? " by calling" : ""}`);
        if (u.symbol === "three" && !run) throw new Error("a.js#three: nothing in the code or its tests shows what x is; give it a type");
        return { unit: u, params: [{ name: "x", type: u.symbol === "one" || run ? { t: "str" } : open }], returns: { t: "int" }, ...(run ? { inferred: ["x"] } : {}) };
      }) as unknown as SourceAdapter["readSignature"],
    });
    expect(asksToRun(r, p)).toBe(true);
    expect((await declarations(reader, r, p, false)).map((d) => [d.name, d.undeclared, d.found])).toEqual([["one", undefined, undefined], ["two", ["x"], undefined], ["three", ["x"], undefined]]);
    expect(asksToRun(r, p)).toBe(true);
    await declarations(reader, r, p, false);
    expect(reads.splice(0)).toEqual(["one", "two", "three"]);
    expect((await declarations(reader, r, p, true)).map((d) => [d.name, d.undeclared, d.found])).toEqual([["one", undefined, undefined], ["two", undefined, ["x"]], ["three", undefined, ["x"]]]);
    expect(asksToRun(r, p)).toBe(false);
    await declarations(reader, r, p, true);
    expect(reads).toEqual(["two by calling", "three by calling"]);
  });

  it("are left for the next command when the time is over, and a missing compiler is no property of a function", async () => {
    const r = rewrite("go", "typescript", { "a.ts": "function one(x) {}\nfunction two(x) {}\n" });
    const p = r.plan.packages[0]!;
    names(p, "one", "two");
    expect(await declarations(pair(), r, p, false, Date.now() - 1)).toEqual([]);
    const missing = pair({ readSignature: async () => { throw new KitBuildError(3, "no javac"); } });
    await expect(declarations(missing, r, p, false)).rejects.toThrow("no javac");
    expect((await declarations(pair(), r, p, false)).map((d) => d.name)).toEqual(["one", "two"]);
  });

  it("say why a function cannot be called", async () => {
    const r = rewrite("go", "typescript", { "a.ts": "" });
    const p = r.plan.packages[0]!;
    names(p, "one", "two", "three");
    const sig = { one: { params: [], returns: { t: "null" } }, two: { params: [], omitted: ["req"], returns: { t: "int" } }, three: { params: [{ name: "x", type: { t: "str" } }], omitted: ["log", "x.y"], returns: { t: "null" } } } as Record<string, object>;
    const rows = await declarations(pair({ readSignature: (async (_: string, u: { symbol: string }) => ({ unit: u, ...sig[u.symbol] })) as unknown as SourceAdapter["readSignature"] }), r, p, false);
    expect(rows.map((d) => d.error ?? d.never)).toEqual(["it takes nothing and returns nothing that REWA could compare", "req has no declared type", ["log"]]);
  });

  it.each([
    ["parameter handler: type () => void is a function, which REWA cannot hand from one language to another", "handler is a function"],
    ["parameter x: type any says nothing about its values: declare a type, or a JSDoc @param type in JavaScript", "x has no declared type"],
    ["return: type unknown says nothing about its values: declare a type", "its result has no declared type"],
    ["return: type Map<string, Foo> cannot be compared across languages", "its result has the type Map<string, Foo>, which REWA cannot compare"],
    [`parameter x: type ${"A".repeat(80)} has too many parts`, `x has the type ${"A".repeat(57)}..., which has too many parts`],
    [": nothing declares what a and b are, and total failed with everything REWA passed; declare their types", "nothing declares what a and b are, and it failed with every value REWA tried"],
    [": nothing declares what  are, and total failed with everything REWA passed", "it failed with every value REWA tried"],
    ["the type Foo has no value form REWA knows", "the type Foo has no value form REWA knows"],
  ])("says %s in plain words", (message, words) => expect(plainReason(message)).toBe(words));

  it.runIf(pythonAvailable())("finds what Python functions without types take", async () => {
    const r = rewrite("typescript", "python", { "cart.py": "def total(prices, rate):\n    return sum(prices) * rate\n\n\ndef wipe(path):\n    import os\n    os.remove(path)\n" }, (f) => f.replace(".py", ".ts"));
    const p = r.plan.packages[0]!;
    const real = createDefaultRegistry();
    try {
      assignUnits(r.plan, r.root, await findUnits(real, r.root, "typescript", r.plan.packages, { approved: false }), r.plan.packages);
      const python = real.get("python->typescript");
      const [total, wipe] = await declarations(python, r, p, false);
      expect(total).toMatchObject({ name: "total", undeclared: expect.arrayContaining(["prices"]) });
      expect(wipe!.error).toMatch(/^it changes files/);
      const [found] = await declarations(python, r, p, true);
      expect(found).toMatchObject({ name: "total", port: expect.stringMatching(/^export function total\(prices: bigint\[\], rate: bigint\): bigint/m), found: expect.arrayContaining(["prices", "rate"]) });
    } finally {
      real.disposeAll();
    }
  });
});
