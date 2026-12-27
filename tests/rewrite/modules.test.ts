// Projects whose code is in several modules: each one is read and called where its own manifest is.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DefaultRegistry } from "../../src/adapters/index.js";
import type { AdapterPair, SourceAdapter } from "../../src/adapters/types.js";
import type { Case, UnitSignature } from "../../src/engine/types.js";
import { inModules } from "../../src/rewrite/modules.js";
import { HOME, type Plan, type PlannedPackage } from "../../src/rewrite/state.js";
import { assignUnits, findUnits } from "../../src/rewrite/units.js";
import { goAvailable, pythonAvailable, rustLinks } from "../helpers/toolchains.js";
import { project } from "./project.js";
import { type Place, place } from "./run.js";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })));

/** Packages of one file each, called like the file; `uses` names the files that one needs. */
function packages(language: string, files: readonly string[], uses: Record<string, string[]> = {}): PlannedPackage[] {
  return files.map((path): PlannedPackage => ({ id: path, language, part: "code", files: [{ path, to: `rust/${path}`, lines: 1 }], uses: uses[path] ?? [], usedBy: [] }) as unknown as PlannedPackage);
}
/** A reader that knows only these folders, seen from the project: any other one does not compile. */
function reader(root: string, folders: Record<string, string[]>, asked: string[] = []): DefaultRegistry {
  const source: Partial<SourceAdapter> = {
    discoverUnits: async (dir) => {
      const at = dir.slice(root.length + 1).replaceAll("\\", "/");
      asked.push(at);
      if (folders[at] === undefined) throw new Error(`${at || "."}: error: no program here`);
      return folders[at].map((file) => ({ file, symbol: "f" }));
    },
  };
  return { has: () => true, get: () => ({ source: () => source }) as unknown as AdapterPair } as unknown as DefaultRegistry;
}
const temp = (files: Record<string, string>): string => {
  const root = project(files);
  made.push(root);
  return root;
};

describe("where functions are read from", () => {
  it("is the folder of the nearest manifest for a language that finds nothing above it", async () => {
    const root = temp({ "go.mod": "", "main.go": "", "stock/go.mod": "", "stock/a.go": "", "stock/deep/b.go": "", "tax/go.mod": "", "tax/c.go": "" });
    const list = packages("go", ["main.go", "stock/a.go", "stock/deep/b.go", "tax/c.go"]);
    const found = await findUnits(reader(root, { "": ["main.go"], stock: ["a.go", "deep/b.go"] }), root, "rust", list, { approved: false });
    expect(found.units.map((u) => u.file)).toEqual(["main.go", "stock/a.go", "stock/deep/b.go"]);
    // One module that cannot be read says nothing about the others.
    expect(found.unread).toEqual([{ language: "go", dir: "tax", why: "tax: error: no program here", packages: ["tax/c.go"] }]);
    assignUnits({ to: "rust", packages: list } as unknown as Plan, root, found, list.filter((p) => p.id !== "tax/c.go"));
    expect(list.map((p) => [p.module, p.units?.length])).toEqual([[undefined, 1], ["stock", 1], ["stock", 1], [undefined, undefined]]);
  });

  it("is the whole project for a language that is compiled as one program, as long as that works", async () => {
    const files = { "a/pom.xml": "", "a/A.java": "", "b/pom.xml": "", "b/B.java": "", "shop/pom.xml": "", "shop/core/pom.xml": "", "shop/core/C.java": "", "shop/web/pom.xml": "", "shop/web/W.java": "" };
    const root = temp(files);
    const code = Object.keys(files).filter((f) => f.endsWith(".java"));
    const list = packages("java", code, { "shop/web/W.java": ["shop/core/C.java"] });
    const one: string[] = [];
    await findUnits(reader(root, { "": code }, one), root, "rust", list, { approved: false });
    expect(one).toEqual([""]);
    // Two services may have a class of the same name. Then each is read alone, and a module together with the ones it uses.
    const apart: string[] = [];
    const found = await findUnits(reader(root, { a: ["A.java"], b: ["B.java"], "shop/core": ["C.java"], shop: ["core/C.java", "web/W.java"] }, apart), root, "rust", list, { approved: false });
    expect(found.unread).toEqual([]);
    expect(found.units.map((u) => u.file).sort()).toEqual(code);
    expect(apart).not.toContain("shop/web");
    // Only the first folder was chosen: nobody waits for a build of all the others.
    const chosen: string[] = [];
    await findUnits(reader(root, { a: ["A.java"] }, chosen), root, "rust", list.slice(0, 1), { approved: false, whole: false });
    expect(chosen).toEqual(["a"]);
  });

  it("is nowhere for a module that is only a program: nothing is wrong with it, there is just nothing to call", async () => {
    const root = temp({ "tool/go.mod": "", "tool/main.go": "", "rg/Cargo.toml": "", "rg/src/main.rs": "" });
    const fails = (message: string): DefaultRegistry => ({ has: () => true, get: () => ({ source: () => ({ discoverUnits: async () => Promise.reject(new Error(message)) }) }) }) as unknown as DefaultRegistry;
    for (const [language, file, message] of [["go", "tool/main.go", "C:\\x\\tool has no package with an exported function outside main"], ["rust", "rg/src/main.rs", "expected src/lib.rs in a Cargo package, or one port.rs, with the public functions"]] as const) {
      const list = packages(language, [file]);
      const found = await findUnits(fails(message), root, "python", list, { approved: false });
      expect(found).toMatchObject({ units: [], unread: [] });
      assignUnits({ to: "python", packages: list } as unknown as Plan, root, found, list);
      expect(list[0]!.units).toEqual([]);
    }
  });

  it("is where they are called too, under their names in the project", async () => {
    const calls: unknown[] = [];
    const sig = (file: string): UnitSignature => ({ unit: { file, symbol: "f" }, params: [], returns: { t: "int" } }) as unknown as UnitSignature;
    const source = {
      discoverUnits: async () => [],
      readSignature: async (root: string, unit: { file: string }) => (calls.push([root, unit.file]), sig(unit.file)),
      runCase: async (root: string, s: UnitSignature) => (calls.push([root, s.unit.file]), { kind: "missing", reason: "" }),
      harvestRealInputs: async (root: string, s: UnitSignature) => (calls.push([root, s.unit.file]), { cases: [], skipped: 0 }),
    } as unknown as SourceAdapter;
    const list = packages("java", ["Main.java", "stock/A.java"]);
    list[1]!.module = "stock";
    const all = inModules(source, { packages: list }, "java");
    expect((await all.readSignature("root", { file: "stock/A.java", symbol: "f" })).unit.file).toBe("stock/A.java");
    await all.runCase("root", sig("stock/A.java"), {} as Case, {} as never);
    await all.runCase("root", sig("Main.java"), {} as Case, {} as never);
    // Its tests may be anywhere in the project.
    await all.harvestRealInputs("root", sig("stock/A.java"));
    expect(calls).toEqual([[join("root", "stock"), "A.java"], [join("root", "stock"), "A.java"], ["root", "Main.java"], ["root", "stock/A.java"]]);
  });
});

/** Where the plan puts a file of the original. */
const portOf = (at: Place, file: string): string => (JSON.parse(at.read(`${HOME}/plan.json`)) as Plan).packages.flatMap((p) => p.files).find((f) => f.path === file)!.to;

describe.skipIf(!goAvailable() || !pythonAvailable())("a Go module in a folder of its own", () => {
  it("is compared function by function, also when another module does not compile", async () => {
    const at = place({
      "stock/go.mod": "module acme/stock\n\ngo 1.23\n",
      "stock/left.go": "package stock\n\n// Left is what remains after a sale.\nfunc Left(have, sold int) int {\n\tif sold > have {\n\t\treturn 0\n\t}\n\treturn have - sold\n}\n",
      "stock/cmd/tool/main.go": "package main\n\nfunc main() { run() }\n",
      "stock/cmd/tool/run.go": 'package main\n\nimport "fmt"\n\nfunc run() { fmt.Println("stock") }\n',
      "tax/go.mod": "module acme/tax\n\ngo 1.23\n",
      "tax/rate.go": 'package tax\n\nimport "example.org/rates"\n\nfunc Rate() int { return rates.Rate() }\n',
    });
    const started = await at.rewa("start", { to: "python" });
    expect(started.exitCode, started.text).toBe(0);
    expect(started.text).toContain("REWA cannot read the Go functions in tax now: tax/rate.go:3:8: no required module provides package example.org/rates");
    expect(started.text).toContain("run `go mod download` in tax");
    expect(started.text).toContain("REWA found 1 function and compares it with the port.");
    expect(portOf(at, "stock/cmd/tool/main.go")).toMatch(/__main__\.py$/);
    const file = portOf(at, "stock/left.go");
    const port = (rest: string): void => at.write(file, `def left(have: int, sold: int) -> int:\n    if sold > have:\n        return 0\n    return (${rest} + 2**63) % 2**64 - 2**63\n`);
    port("have - sold + 1");
    const wrong = await at.rewa("check", { package: "left", approve: true });
    expect([wrong.exitCode, wrong.text]).toEqual([1, expect.stringMatching(/✗ Left +\d+ of \d+ cases differ/)]);
    port("have - sold");
    const right = await at.rewa("check", { package: "left", approve: true });
    expect([right.exitCode, right.text]).toEqual([0, expect.stringContaining("✓ left passed: Left matches the original in ")]);
  });
});

describe.skipIf(!rustLinks() || !pythonAvailable())("a Cargo workspace", () => {
  it("has the functions of every crate, also of one that uses another and takes its edition from the workspace", async () => {
    const at = place({
      "Cargo.toml": '[workspace]\nmembers = [\n  "crates/money",\n  "crates/cart",\n]\n\n[workspace.package]\nedition = "2021"\n\n[workspace.dependencies]\nmoney = { path = "crates/money" }\n',
      "crates/money/Cargo.toml": '[package]\nname = "money"\nversion = "0.1.0"\nedition.workspace = true\n\n[[bench]]\nname = "speed"\nharness = false\n',
      "crates/money/benches/speed.rs": "fn main() {}\n",
      // The alias has the name of the type that it stands for.
      "crates/money/src/lib.rs": "pub type Result<T> = std::result::Result<T, String>;\n\npub fn cents(euros: i32) -> i32 {\n    euros.wrapping_mul(100)\n}\n\npub fn half(euros: i32) -> Result<i32> {\n    if euros % 2 == 0 { Ok(euros / 2) } else { Err(format!(\"odd: {euros}\")) }\n}\n",
      "crates/cart/Cargo.toml": '[package]\nname = "cart"\nversion = "0.1.0"\nedition.workspace = true\n\n[dependencies]\nmoney.workspace = true\n',
      "crates/cart/src/lib.rs": "pub fn total(euros: i32, count: i32) -> i32 {\n    money::cents(euros).wrapping_mul(count)\n}\n",
    });
    const started = await at.rewa("start", { to: "python" });
    expect(started.exitCode, started.text).toBe(0);
    expect(started.text).toContain("REWA found 3 functions and compares each of them with the port.");
    const plan = JSON.parse(at.read(`${HOME}/plan.json`)) as Plan;
    expect(plan.packages.map((p) => [p.files[0]!.path, p.module, p.uses.length])).toEqual([["crates/money/src/lib.rs", "crates/money", 0], ["crates/cart/src/lib.rs", "crates/cart", 1]]);
    const [money, cart] = plan.packages as [PlannedPackage, PlannedPackage];
    const wrap = "def _i32(n: int) -> int:\n    return (n + 2**31) % 2**32 - 2**31\n\n\n";
    at.write(money.files[0]!.to, `${wrap}def cents(euros: int) -> int:\n    return _i32(euros * 100)\n\n\ndef half(euros: int) -> int:\n    if euros % 2 != 0:\n        raise ValueError(f"odd: {euros}")\n    return euros // 2\n`);
    const first = await at.rewa("check", { package: money.id, approve: true });
    expect([first.exitCode, first.text]).toEqual([0, expect.stringContaining("2 of 2 functions match the original")]);
    at.write(cart.files[0]!.to, `${wrap}def total(euros: int, count: int) -> int:\n    return _i32(euros * count)\n`);
    const wrong = await at.rewa("check", { package: cart.id, approve: true });
    expect([wrong.exitCode, wrong.text]).toEqual([1, expect.stringMatching(/✗ total +\d+ of \d+ cases differ/)]);
  });
});
