// `start`: what it plans, creates, refuses and says, before anything is written.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ToolchainMissingError } from "../../src/adapters/registry.js";
import type { Answer } from "../../src/rewrite/answer.js";
import { HOME } from "../../src/rewrite/state.js";
import { pythonAvailable } from "../helpers/toolchains.js";
import { lines } from "./project.js";
import { FIVE } from "./five.js";
import { type Place, QUICK, answering, context, opened, place } from "./run.js";

type Json = Record<string, any>;
const json = (a: Answer): Json => a.json as Json;
const ADD = "export function add(a: number, b: number): number {\n  return a + b;\n}\n";
const below = (at: Place, dir: string): string[] => (existsSync(join(at.root, dir)) ? readdirSync(join(at.root, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(at.root.length + 1).replaceAll("\\", "/")).sort() : []);

describe("a plan that is made again", () => {
  it("leaves out what was written for REWA meanwhile, and keeps what the project had before", async () => {
    const at = place({ "package.json": '{"name":"shop","bin":"cli.js"}', "cli.js": 'console.log(require("./add.js")(1, 2));\n', "add.js": "module.exports = (a, b) => a + b;\n", "data/db.json": "{}" });
    await at.rewa("start", { to: "rust" }, QUICK);
    const planned = (): string[] => (JSON.parse(at.read(`${HOME}/plan.json`)) as Json).packages.flatMap((p: Json) => p.files.map((f: Json) => f.path)).sort();
    const first = planned();
    at.write("rewa.app.json", JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "launch.js", "cli.js"] }, candidate: { run: ["rust/target/release/shop"] }, fresh: ["data", "cli-data"], cases: "tried/cases.js" }));
    at.write("launch.js", "require('./cli.js');\n");
    at.write("tried/cases.js", "// cases\n");
    at.write("cli-data/static/a.csv", "1\n");
    at.write("runs/app-20261227-072834-6034a2/old.js", "x;\n");
    const again = await at.rewa("start", { to: "rust", again: true, continue: true }, QUICK);
    expect(again.exitCode, again.text).toBe(0);
    expect(planned()).toEqual(first);
    expect(again.text).toContain("  data/   1 file");
    expect(again.text).not.toMatch(/cli-data|launch|tried|runs/);
  });
});

describe("start", () => {
  it("plans the project, makes the empty new one and says what comes next", async () => {
    const at = place("shop");
    const a = await at.rewa("start", { to: "rust" }, QUICK);
    expect(a.exitCode).toBe(0);
    expect(a.text).toContain("shop in Rust: 5 packages in 4 waves.");
    expect(a.text).toContain("TypeScript 6 files, 57 lines");
    expect(a.text).toContain("REWA found 8 functions and compares each of them with the port.");
    expect(a.text).toContain("2 packages have no function to call");
    // How the finished program is compared: the file to write, and how the port is started in it.
    expect(a.text).toContain("shop (command): rewa.app.json is missing");
    expect(a.text).toContain('"build":["cargo","build","--release","--manifest-path","rust/Cargo.toml"]');
    expect(a.text).toContain("rewa app record --config rewa.app.json");
    expect(a.text.trimEnd().split("\n").at(-1)).toBe("Next: rewa rewrite next");
    // No source file of the port: a stub would look like something written.
    expect(below(at, "rust")).toEqual(["rust/Cargo.toml"]);
    expect(at.read(".rewa/.gitignore")).toBe("*\n");
    const plan = JSON.parse(at.read(`${HOME}/plan.json`)) as Json;
    expect(plan.packages.map((p: Json) => [p.id, p.wave, p.units.map((u: Json) => u.symbol).join(" ")])).toEqual([["round", 1, "cents money"], ["labels", 1, ""], ["cart", 2, expect.stringContaining("total")], ["report", 3, expect.any(String)], ["main", 4, ""]]);
    expect(Object.values(at.state()).every((s) => s.status === "open" && s.tries === 0)).toBe(true);
    expect(json(a)).toMatchObject({ schema: "rewa.rewrite-start/1", packages: 5, waves: 4, functions: 8, created: ["rust/Cargo.toml"], next: "rewa rewrite next", parts: [{ name: "shop", check: "app", file: "rewa.app.json", exists: false }] });
  });

  it.each([
    ["rust", { "Cargo.toml": /name = "my-shop"[\s\S]*edition = "2021"/ }],
    ["go", { "go.mod": /^module my-shop\n\ngo 9\.8\n$/ }],
    ["typescript", { "package.json": /"name": "my-shop"[\s\S]*"start": "node dist\/cli\.js"/, "tsconfig.json": /"strict": true/ }],
    ["csharp", { "MyShop.csproj": /<OutputType>Exe<[\s\S]*net9\.8</ }],
    ["php", { "composer.json": /"MyShop\\\\": "src\/"/ }],
    ["dart", { "pubspec.yaml": /^name: my_shop\n[\s\S]*sdk: \^9\.8\.0/ }],
    ["python", {}],
    ["java", {}],
    ["kotlin", {}],
    ["ruby", {}],
    ["cpp", {}],
  ] as [string, Record<string, RegExp>][])("creates for %s only what its build needs", async (to, wanted) => {
    const at = place({ "package.json": '{"name":"@me/my-shop","version":"1.0.0","bin":"cli.js"}', "cli.js": 'console.log(require("./lib/add.js")(1, 2));\n', "lib/add.js": "module.exports = (a, b) => a + b;\n" });
    const a = await at.rewa("start", { to, out: "new" }, QUICK);
    expect(a.exitCode, a.text).toBe(0);
    expect(below(at, "new")).toEqual(Object.keys(wanted).map((f) => `new/${f}`));
    for (const [file, text] of Object.entries(wanted)) expect(at.read(`new/${file}`)).toMatch(text);
  });

  it("refuses what cannot work, says why and leaves nothing behind", async () => {
    const at = place({ "a.ts": ADD });
    const no = async (args: Json): Promise<string> => {
      const a = await at.rewa("start", args as { to: string }, QUICK);
      expect(a.exitCode).toBe(2);
      return a.text;
    };
    expect(await no({ to: "rst" })).toMatch(/cannot write a project in "rst"\. Did you mean rust\? It can write: .*\bgo\b.*\brust\b/);
    expect(await no({ to: "cobol" })).not.toContain("Did you mean");
    expect(await no({ to: "go", out: "." })).toContain("a folder of its own");
    expect(await no({ to: "go", only: "src" })).toContain("--only has to be a folder of the project: src");
    expect(await no({ to: "go", repo: "nowhere" })).toContain("there is no folder");
    expect(existsSync(join(at.root, ".rewa")) || existsSync(join(at.root, "go"))).toBe(false);
  });

  it("says when there is nothing to rewrite, and why", async () => {
    const no = async (files: Record<string, string>, to: string): Promise<string> => {
      const a = await place(files).rewa("start", { to }, QUICK);
      expect(a.exitCode).toBe(2);
      return a.text;
    };
    expect(await no({ "README.md": "# Notes\n" }, "go")).toContain("there is no source file to rewrite in");
    expect(await no({ "go.mod": "module x\n", "main.go": "package main\n\nfunc main() {}\n" }, "go")).toContain("there is nothing to rewrite in Go: main.go (1 file) already go");
    expect(await no({ "package.json": '{"name":"site","dependencies":{"react":"19.0.0"}}', "src/App.tsx": "export const App = () => <p>Hello</p>;\n" }, "rust")).toContain("--pages rewrites pages too.");
  });

  it("does not mix with other files in its folder, unless it is told to", async () => {
    const at = place({ "a.ts": ADD, "go/old/thing.go": "package old\n" });
    const no = await at.rewa("start", { to: "go" }, QUICK);
    expect([no.exitCode, no.text]).toEqual([2, expect.stringContaining("go holds files that are not part of this rewrite: old/thing.go. Choose another folder with --out, or keep them there with --continue.")]);
    expect((await at.rewa("start", { to: "go", continue: true }, QUICK)).exitCode).toBe(0);
    expect(below(at, "go")).toEqual(["go/go.mod", "go/old/thing.go"]);
  });

  it("keeps an open rewrite, and starts over with --again without touching what is written", async () => {
    const at = await opened("shop");
    at.write("rust/src/names/labels.rs", "// mine\n");
    at.state((s) => Object.assign(s.labels!, { status: "built" }));
    const no = await at.rewa("start", { to: "go" }, QUICK);
    expect([no.exitCode, no.text]).toEqual([2, expect.stringMatching(/a rewrite in Rust is open here already, 1 of 5 packages done\. Go on with it: rewa rewrite status\. .*--again/)]);
    expect((await at.rewa("start", { to: "rust", again: true }, QUICK)).exitCode).toBe(0);
    expect(at.read("rust/src/names/labels.rs")).toBe("// mine\n");
    expect(at.state().labels!.status).toBe("open");
    // The brief says that there is something to begin with.
    expect((await at.rewa("brief", { package: "labels" })).text).toContain("rust/src/names/labels.rs (there already: read it first)");
  });

  it("also starts when the compilers are missing, and reads the functions later", async () => {
    const at = place({ "a.ts": ADD });
    const real = context(at.root).registry();
    const missing = answering({
      checkToolchains: async () => {
        throw new ToolchainMissingError([{ adapter: "target", language: "rust", toolchain: "rustc", detail: "not found", installHint: "Install Rust from rustup.rs." } as never]);
      },
      get: (pair: string) => ({ ...real.get(pair), source: () => ({ discoverUnits: async () => Promise.reject(new Error("reading a.ts\na.ts:1: error: package tax does not exist\n")) }) }),
    });
    const a = await at.rewa("start", { to: "rust" }, missing);
    expect(a.exitCode).toBe(0);
    expect(a.text).toContain("Missing on this computer: rustc. Install Rust from rustup.rs.");
    expect(a.text).toContain("REWA cannot read the TypeScript functions now: a.ts:1: error: package tax does not exist");
    expect(json(await at.rewa("next")).packages).toMatchObject([{ package: "a", functions: null }]);
    expect((await at.rewa("brief", { package: "a" }, missing)).text).toContain("REWA cannot read the TypeScript functions now: a.ts:1: error: package tax does not exist.");
    const later = await at.rewa("brief", { package: "a", again: true });
    expect(later.text).toContain("pub fn add(a: f64, b: f64) -> f64");
    // The plan stays as it is: what was found later is beside it.
    expect(JSON.parse(at.read(`${HOME}/plan.json`)).packages[0].units).toBeUndefined();
    expect(JSON.parse(at.read(`${HOME}/units.json`)).a.units).toEqual([{ file: "a.ts", symbol: "add" }]);
  });

  it("names the libraries the original lacks, and reads it again once they are there", async () => {
    const at = place({ "package.json": '{"name":"x","main":"a.js"}', "a.js": 'const { double } = require("double-it");\nexports.twice = (n) => double(n);\n' });
    const a = await at.rewa("start", { to: "typescript" }, QUICK);
    expect(a.text).toContain("Not installed: double-it. REWA runs the original to compare it, so install its libraries before the first brief: `npm install`");
    const tried = await place({ "a.js": 'let x;\ntry { x = require("maybe-there"); } catch {}\nexports.a = () => x;\n' }).rewa("start", { to: "typescript" }, QUICK);
    expect(tried.text).toContain("Optional and not installed: maybe-there. The original behaves differently with it. Install it only when the port has to do the same as with it.");
    expect(tried.text).not.toContain("Not installed:");
    // Each command is a process of its own: one process remembers for good what it found out about a function.
    const brief = () => at.apart("brief", { package: "a", by: "me", approve: true });
    expect((await brief()).text).toContain("  twice: the original does not run without double-it, which is not installed\nInstall the libraries with `npm install`, and this brief shows what REWA compares: rewa rewrite brief a --again --approve\n");
    at.write("node_modules/double-it/index.js", "exports.double = (n) => n * 2;\n");
    expect((await brief()).text).toContain("export function twice(n: number): number");
    expect(json(await at.rewa("start", { to: "typescript", again: true }, QUICK)).notInstalled).toEqual([]);
  });

  it.runIf(pythonAvailable())("asks Python which of its libraries are there", async () => {
    const at = place({ "shop/__init__.py": "", "shop/price.py": "import decimal\nimport no_such_library\nfrom shop.tax import tax\n", "shop/tax.py": "def tax(x: float) -> float:\n    return x * 0.2\n" });
    expect((await at.rewa("start", { to: "go" }, QUICK)).text).toContain("Not installed: no_such_library. REWA runs the original to compare it, so install its libraries before the first brief: `python -m pip install no_such_library`");
  });

  it("recommends a small part with tests that needs no other one, when the project is large", async () => {
    const at = place({
      "package.json": '{"name":"big","workspaces":["packages/*"]}',
      "packages/core/package.json": '{"name":"@big/core"}',
      "packages/core/src/a.ts": lines(25_000, ADD),
      "packages/app/package.json": '{"name":"@big/app"}',
      "packages/app/src/b.ts": lines(40_000, 'import { add } from "../../core/src/a";\nexport const sum = (a: number): number => add(a, a);'),
      "packages/text/package.json": '{"name":"@big/text"}',
      "packages/text/src/c.ts": lines(2_000),
      "packages/dates/package.json": '{"name":"@big/dates"}',
      "packages/dates/src/d.ts": lines(3_000),
      "packages/dates/tests/d.test.ts": 'import "../src/d";\n',
      "packages/tiny/package.json": '{"name":"@big/tiny"}',
      "packages/tiny/src/e.ts": lines(20),
      "packages/tiny/tests/e.test.ts": 'import "../src/e";\n',
    });
    const a = await at.rewa("start", { to: "go" }, QUICK);
    expect(a.text).toContain("This is a large project. Begin with one small part: it shows how long the work takes and which rules the others need.");
    expect(a.text).toMatch(/ {2}packages\/app {3}[\d,]+ lines, no tests, uses 1 other part\n {2}packages\/core {3}[\d,]+ lines, no tests, uses no other part\n {2}packages\/dates {3}3,000 lines, 1 test file, uses no other part/);
    expect(a.text).toContain("packages/dates is a good first one: it uses no other part, has 3,000 lines and 1 test file. To rewrite everything at once nevertheless: rewa rewrite next");
    expect(a.text.trimEnd().split("\n").at(-1)).toBe("Next: rewa rewrite start --to go --only packages/dates");
    // Nobody has begun with the plan for everything, so it gives way without --again.
    const part = await at.rewa("start", { to: "go", only: "packages/core" }, QUICK);
    expect(part.text).toContain("big in Go, only packages/core: 1 package.");
    expect(json(part)).toMatchObject({ functions: 1, folders: ["packages/core"], next: "rewa rewrite next" });
  });
});

describe("a system of several services in several languages", () => {
  it("gives each service its own program and check, puts what others call first, and says what no import shows", async () => {
    const at = place(FIVE);
    const a = await at.rewa("start", { to: "rust" }, QUICK);
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toMatch(/3 programs, one after the other: stock \(Go, 1 package\), pricing \(Python, 1 package\), gateway \(TypeScript, 1 package\)\./);
    expect(a.text).toContain("When the packages of one are done, start its new program in place of the old one. The others stay as they are.");
    expect(a.text).toContain("  gateway (service): rewa.http.gateway.json is missing");
    expect(a.text).toMatch(/gateway: .*release\/gateway[."]/);
    expect(a.text).toMatch(/pricing: .*release\/pricing[."]/);
    expect(a.text).toMatch(/links? between the parts that no import shows, such as gateway\/src\/server\.ts:6 -> pricing\/app\.py:5 \(GET \/quote\)/);
    expect(a.text).toContain("Not rewritten, because REWA does not know their language: batch/CLOSE.jcl, batch/nightly.sh.");
    const brief = await at.rewa("brief", { package: "server" });
    expect(brief.text).toContain("  gateway/src/server.ts:6 sends GET /quote to pricing/app.py:5\n");
    expect(brief.text).toContain("  gateway/src/server.ts:7 writes orders.jsonl, read by stock/main.go:6\n");
    const map = JSON.parse(at.read(`${HOME}/map.json`)) as Json;
    expect(map.links).toHaveLength(8);
  });
});

describe("a project that is rewritten folder by folder", () => {
  const TWO = {
    "package.json": '{"name":"two"}',
    "core/money.ts": "export function cents(value: number): number {\n  return Math.round(value * 100) / 100;\n}\n",
    "api/cart.ts": 'import { cents } from "../core/money";\nexport function total(prices: number[]): number {\n  return cents(prices.reduce((a, b) => a + b, 0));\n}\n',
    "jobs/night.ts": 'import { total } from "../api/cart";\nexport const night = (prices: number[]): number => total(prices) * 2;\n',
  };
  const add = (at: Place, only: string, more = {}) => at.rewa("start", { to: "go", only, ...more }, QUICK);

  it("keeps the finished folder, and the brief of the next one names its code", async () => {
    const at = place(TWO);
    const first = await add(at, "core");
    expect(first.text).toContain("two in Go, only core: 1 package.");
    at.write("go/core/money.go", "package core\n");
    at.write(`${HOME}/good/money/core/money.go`, "package core\n");
    at.state((s) => Object.assign(s.money!, { status: "passed", functions: 1, cases: 326 }));
    await at.rewa("note", { text: "Prices are float64" });
    const second = await add(at, "api");
    expect(second.exitCode, second.text).toBe(0);
    expect(second.text).toContain("Added api: 1 package. What was written and checked before stays, 1 of 2 packages done.\ntwo in Go, only core, api: 2 packages in 2 waves.");
    expect(second.text).toContain("REWA found 1 function and compares it with the port.");
    expect(json(second)).toMatchObject({ folders: ["core", "api"], added: 1, packages: 2 });
    expect(at.state()).toMatchObject({ money: { status: "passed", cases: 326 }, cart: { status: "open" } });
    expect(at.read(`${HOME}/good/money/core/money.go`)).toBe("package core\n");
    const brief = await at.rewa("brief", { package: "cart" });
    expect(brief.text).toContain("It uses these packages. Read what they declare and call it, never write it again:\n  money: go/core/money.go\n");
    expect(brief.text).toContain("  - Prices are float64\n");
    expect((await at.rewa("status")).text).toContain("two in Go, folder go: 1 of 2 packages done");
    // Everything that is left.
    const rest = await add(at, ".");
    expect(rest.text).toContain("Added the rest of the project: 1 package.");
    expect(rest.text).toContain("two in Go: 3 packages in 3 waves.");
    expect(at.state()).toMatchObject({ money: { status: "passed" }, cart: { status: "taken" }, night: { status: "open" } });
  });

  it("says what a folder needs from one that is not planned yet, and links both when that is added", async () => {
    const at = place(TWO);
    const words = "code that is not part of this rewrite yet: core/money.ts\n  Add its folder first, so that the new code can call it: rewa rewrite start --to go --only core\n";
    expect((await add(at, "api")).text).toContain(`It uses ${words}`);
    const alone = await at.rewa("brief", { package: "cart" });
    expect(alone.text).toContain(`It uses ${words}`);
    expect(alone.text).not.toContain("It uses no other package.");
    await add(at, "core");
    expect((await at.rewa("brief", { package: "cart", again: true })).text).toContain("  money: go/core/money.go\n".replace(": ", " (in work. Its last version compiles): "));
    expect((await at.rewa("next")).text).toContain("rewa rewrite brief money");
  });

  it("refuses what would be another rewrite", async () => {
    const at = place(TWO);
    await add(at, "core");
    const no = async (args: Json): Promise<string> => ((a) => (expect(a.exitCode).toBe(2), a.text))(await at.rewa("start", args as { to: string }, QUICK));
    expect(await no({ to: "go", only: "core" })).toContain("core is part of this rewrite already");
    const same = await at.rewa("start", { to: "go" }, QUICK);
    expect([same.exitCode, same.text]).toEqual([0, expect.stringMatching(/The rewrite in Go is open, 0 of 1 package done\. It has one folder so far: core\. To add another one: rewa rewrite start --to go --only <folder>\./)]);
    expect(await no({ to: "rust", only: "api" })).toContain("a rewrite in Go is open here already");
    expect(await no({ to: "go", only: "api", out: "other" })).toContain("a rewrite in Go is open here already");
    expect(await no({ to: "go", only: "../x" })).toContain("--only has to be a folder of the project: ../x");
  });
});
