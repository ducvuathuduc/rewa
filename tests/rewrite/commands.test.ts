// What the commands say and store before anything is built. `check` has tests of its own.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type DefaultRegistry, createDefaultRegistry } from "../../src/adapters/index.js";
import { ToolchainMissingError } from "../../src/adapters/registry.js";
import { REWA } from "../../src/product.js";
import type { Answer } from "../../src/rewrite/answer.js";
import { HOME } from "../../src/rewrite/state.js";
import { REWRITE_COMMANDS } from "../../src/toolkit-cli/commands/rewrite.js";
import { run } from "../../src/toolkit-cli.js";
import { pythonAvailable } from "../helpers/toolchains.js";
import { lines } from "./project.js";
import { type Place, context, place } from "./run.js";

type Json = Record<string, any>;
const json = (a: Answer): Json => a.json as Json;
const ago = (hours: number): string => new Date(Date.now() - hours * 60 * 60_000).toISOString();
const ADD = "export function add(a: number, b: number): number {\n  return a + b;\n}\n";

/** The default registry with other answers to some questions. */
const registry = (other: Partial<Record<keyof DefaultRegistry, unknown>>) => ({ registry: () => Object.assign(Object.create(createDefaultRegistry()), other) as DefaultRegistry });
/** No question to a compiler, so a start takes no time and gives the same everywhere. */
const QUICK = registry({ checkToolchains: async () => [{ adapter: "target", version: "tool 9.8.7" }] });

/** A project whose rewrite is open. */
async function opened(files: Record<string, string> | string, to = "rust"): Promise<Place> {
  const at = place(files);
  const { exitCode, text } = await at.rewa("start", { to }, QUICK);
  expect(exitCode, text).toBe(0);
  return at;
}
const below = (at: Place, dir: string): string[] => (existsSync(join(at.root, dir)) ? readdirSync(join(at.root, dir), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(at.root.length + 1).replaceAll("\\", "/")).sort() : []);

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
    const real = createDefaultRegistry();
    const missing = registry({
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
    // Each command is a process of its own: one process remembers for good what it found out about a function.
    const brief = () => at.apart("brief", { package: "a", by: "me", approve: true });
    expect((await brief()).text).toContain("  twice: the original does not run without double-it, which is not installed\nInstall the libraries with `npm install`, and this brief shows what REWA compares: rewa rewrite brief a --again --approve\n");
    at.write("node_modules/double-it/index.js", "exports.double = (n) => n * 2;\n");
    expect((await brief()).text).toContain("export function twice(n: number): number");
    expect(json(await at.rewa("start", { to: "typescript", again: true }, QUICK)).notInstalled).toEqual([]);
  });

  it.runIf(pythonAvailable())("asks Python which of its libraries are there", async () => {
    const at = place({ "shop/__init__.py": "", "shop/price.py": "import decimal\nimport no_such_library\nfrom shop.tax import tax\n", "shop/tax.py": "def tax(x: float) -> float:\n    return x * 0.2\n" });
    expect((await at.rewa("start", { to: "go" }, QUICK)).text).toContain("Not installed: no_such_library. REWA runs the original to compare it, so install its libraries before the first brief: `python -m pip install <name>`");
  });

  it("recommends one part of a project that is many days of work", async () => {
    const at = place({
      "package.json": '{"name":"big","workspaces":["packages/*"]}',
      "packages/core/package.json": '{"name":"@big/core"}',
      "packages/core/src/a.ts": lines(25_000, ADD),
      "packages/app/package.json": '{"name":"@big/app"}',
      "packages/app/src/b.ts": lines(40_000, 'import { add } from "../../core/src/a";\nexport const sum = (a: number): number => add(a, a);'),
    });
    const a = await at.rewa("start", { to: "go" }, QUICK);
    expect(a.text).toContain("many days of work for coding agents");
    expect(a.text).toMatch(/ {2}packages\/app {3}[\d,]+ lines, uses 1 other part\n {2}packages\/core {3}[\d,]+ lines, uses no other part/);
    expect(a.text.trimEnd().split("\n").at(-1)).toBe("Next: rewa rewrite start --to go --only packages/core --again");
    const part = await at.rewa("start", { to: "go", only: "packages/core", again: true }, QUICK);
    expect(part.text).toContain("core-app in Go: 1 package.");
    expect(json(part)).toMatchObject({ functions: 1, next: "rewa rewrite next" });
  });
});

describe("next, brief and status", () => {
  it("offers what can be written now, in the order of work", async () => {
    const at = await opened("shop");
    const all = await at.rewa("next");
    expect(all.text).toContain("0 of 5 packages done. 2 can be written now:\n  rewa rewrite brief round   # 1 file, 8 lines, 2 functions\n  rewa rewrite brief labels  # 1 file, 3 lines, no function to call\n");
    expect(all.text).toContain("Waiting for others: cart, report, main");
    expect(json(await at.rewa("next", { count: 1 }))).toMatchObject({ free: 2, packages: [{ package: "round", command: "rewa rewrite brief round" }] });
    expect(await at.rewa("next", { count: 0 })).toMatchObject({ exitCode: 2, text: expect.stringContaining("--count has to be 1 or more") });
    at.state((s) => Object.assign(s.round!, { status: "passed" }));
    expect(json(await at.rewa("next")).packages.map((p: Json) => p.package)).toEqual(["labels", "cart"]);
  });

  it("gives a writer everything, in the order it is needed", async () => {
    const at = await opened("shop");
    await at.rewa("note", { text: "Money is f64,\n  never a decimal type" });
    at.write(`${HOME}/good/round/src/money/round.rs`, "");
    at.state((s) => Object.assign(s.round!, { status: "blocked", reason: "no idea" }));
    const { text, json: data } = await at.rewa("brief", { package: "cart", by: "writer-1" });
    const parts = [
      "cart: package 3 of 5, wave 2. TypeScript to Rust, 2 files,",
      "Read and write:\n",
      "cart/item.ts (",
      "-> rust/src/cart/item.rs",
      "It uses these packages. Read what they declare and call it, never write it again:\n",
      "round (blocked: no idea. Its last version compiles): rust/src/money/round.rs",
      "These use it: report\n",
      "REWA calls 5 functions and compares each with the original.",
      "pub fn ",
      "Decisions that hold for every package:\n  - Money is f64, never a decimal type\n",
      "Rules:\n",
      "Calls in this code that behave differently in Rust:\n",
      "When the files are written:\n",
      "1. rewa rewrite check cart --approve",
      "two repairs",
      '3. When six checks failed: rewa rewrite block cart --why "',
    ];
    const places = parts.map((p) => text.indexOf(p));
    expect(parts.filter((_, i) => places[i] === -1)).toEqual([]);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(data).toMatchObject({ package: "cart", part: "code", status: "taken", usedBy: ["report"], uses: [{ package: "round", status: "blocked" }], notes: ["Money is f64, never a decimal type"], check: "rewa rewrite check cart --approve" });
    expect((data as Json).functions).toHaveLength(5);
    expect((data as Json).functions[0]).toMatchObject({ file: expect.stringMatching(/^cart\//), port: expect.stringContaining("pub fn ") });
  });

  it("shows a declaration as it is, also one that looks like a header with a key", async () => {
    const at = await opened({ "a.ts": "export const signed = (authorization: string): string => authorization.trim();\n" });
    expect((await at.rewa("brief", { package: "a" })).text).toMatch(/pub fn signed\(authorization: &?\w+\) -> String/);
  });

  it("gives a package to one writer only, and not before what it uses", async () => {
    const at = await opened("shop");
    expect((await at.rewa("brief", { package: "labels", by: "a" })).exitCode).toBe(0);
    expect(await at.rewa("brief", { package: "labels", by: "b" })).toMatchObject({ exitCode: 3, text: expect.stringMatching(/somebody works on labels: taken less than a minute ago by a\. Take another one: rewa rewrite next\./) });
    // Its own writer, and somebody who knows that this one is gone.
    expect((await at.rewa("brief", { package: "labels", by: "a" })).exitCode).toBe(0);
    expect((await at.rewa("brief", { package: "labels", by: "c", again: true })).exitCode).toBe(0);
    expect(at.state().labels).toMatchObject({ status: "taken", by: "c" });
    expect(await at.rewa("brief", { package: "report" })).toMatchObject({ exitCode: 3, text: expect.stringContaining("report uses round, labels, cart, which have no version that compiles yet.") });
    expect(at.state().report!.status).toBe("open");
    expect(await at.rewa("brief", { package: "crt" })).toMatchObject({ exitCode: 2, text: expect.stringContaining('this rewrite has no package "crt". Did you mean cart?') });
    expect(await at.rewa("brief")).toMatchObject({ exitCode: 2, text: expect.stringContaining("name a package of this rewrite, for example round") });
  });

  it("offers a package again that somebody took two hours ago and did not check", async () => {
    const at = await opened("shop");
    at.state((s) => {
      Object.assign(s.round!, { status: "taken", by: "gone", since: ago(3), at: ago(3) });
      // A check within the two hours shows that its writer is still there.
      Object.assign(s.labels!, { status: "differs", by: "slow", since: ago(5), at: ago(1), tries: 2, reason: "does not build" });
    });
    const { text } = await at.rewa("next");
    expect(text).toMatch(/1 can be written now:\n {2}rewa rewrite brief round {2}# .*, begun 3 hours ago and left\n/);
    expect(text).toContain("In work: labels: taken 5 hours ago by slow, 2 failed checks (does not build), last one 60 minutes ago");
    expect((await at.rewa("brief", { package: "round", by: "new" })).exitCode).toBe(0);
    expect(at.state().round).toMatchObject({ status: "taken", by: "new", tries: 0 });
  });

  it("tells a new session how far everything is and what comes next", async () => {
    const at = await opened("shop");
    at.write("rust/src/names/labels.rs", "// new\n");
    at.state((s) => {
      Object.assign(s.round!, { status: "passed", functions: 2, cases: 400, unchecked: [{ name: "spread", reason: "x is a function" }] });
      Object.assign(s.labels!, { status: "built", hash: "of the old file", stamp: { "src/names/labels.rs": "1:1" } });
      Object.assign(s.cart!, { status: "blocked", reason: "needs a decimal type" });
    });
    await at.rewa("note", { text: "Use anyhow" });
    // A path is one from the folder of the command, not from the one this process runs in.
    const { text, json: data } = await at.rewa("status", { repo: "." });
    expect(text).toContain("shop in Rust, folder rust: 1 of 5 packages done, 8 of 57 lines.");
    expect(text).toMatch(/done +1 +2 functions compared/);
    expect(text).toMatch(/waiting +2 +report, main/);
    expect(text).toContain("Changed since its check: labels. Check it again: rewa rewrite check labels --approve");
    expect(text).toContain("Blocked: cart: needs a decimal type");
    expect(text).toContain("Not compared: spread.");
    expect(text).toContain("shop (command): not checked yet: rewa.app.json is missing");
    expect(text).toContain("1 decision for every writer: .rewa/rewrite/notes.md");
    expect(text.trimEnd().split("\n").at(-1)).toBe("Next: rewa rewrite check labels --approve");
    expect((data as Json).packages.map((p: Json) => p.standing)).toEqual(["done", "changed", "blocked", "waiting", "waiting"]);
  });

  it("blocks a package with a reason, and gives it to the next one who asks for it", async () => {
    const at = await opened("shop");
    expect(await at.rewa("block", { package: "round" })).toMatchObject({ exitCode: 2, text: expect.stringContaining("say what is in the way") });
    const a = await at.rewa("block", { package: "round", why: "no\n idea" });
    expect(a.exitCode).toBe(0);
    expect(a.text).toContain("cart, report need it and cannot start without a version that compiles.");
    expect(json(a)).toMatchObject({ why: "no idea", waiting: ["cart", "report"], free: ["labels"] });
    const { text } = await at.rewa("next");
    expect(text).toContain("Blocked: round: no idea");
    expect(text).toContain("1 can be written now");
    await at.rewa("brief", { package: "round" });
    expect(at.state().round).toMatchObject({ status: "taken" });
    expect(at.state().round!.reason).toBeUndefined();
  });

  it("tells whoever notes a decision who has not seen it", async () => {
    const at = await opened("shop");
    await at.rewa("brief", { package: "round" });
    at.state((s) => Object.assign(s.labels!, { status: "built" }));
    expect(await at.rewa("note", { text: "  " })).toMatchObject({ exitCode: 2, text: expect.stringContaining("there is no text to note") });
    const { text } = await at.rewa("note", { text: "Use anyhow" });
    expect(text).toContain("round is in work and has not seen it.");
    expect(text).toContain("1 package is done already.");
    expect(at.read(`${HOME}/notes.md`)).toBe("- Use anyhow\n");
  });

  it("logs every command with its result", async () => {
    const at = await opened("shop");
    await at.rewa("brief", { package: "labels" });
    await at.rewa("brief", { package: "labels" });
    const log = at.read(`${HOME}/log.jsonl`).trim().split("\n").map((l) => JSON.parse(l) as Json);
    expect(log.map((l) => [l.command, l.exit])).toEqual([["start", 0], ["brief labels", 0], ["brief labels", 3]]);
    expect(log[2]).toMatchObject({ at: expect.stringMatching(/^\d{4}-/), ms: expect.any(Number), result: expect.stringContaining("somebody works on labels") });
  });
});

describe("briefs of large packages", () => {
  const functions = (n: number, from = 0): string => Array.from({ length: n }, (_, i) => `export function f${i + from}(a: number, b: string): string {\n  return b.repeat(a);\n}`).join("\n");

  it("stays under 150 lines with 200 functions, and says where the others are", async () => {
    const at = await opened({ "many.ts": `${functions(200)}\n` });
    const { text, json: data } = await at.rewa("brief", { package: "many" });
    expect(text.split("\n").length).toBeLessThanOrEqual(151);
    expect(text).toMatch(/REWA calls 200 functions/);
    expect(text).toMatch(/and \d+ more: "port" in \.rewa\/rewrite\/briefs\/many\.json/);
    expect((data as Json).functions).toHaveLength(200);
    expect(JSON.parse(at.read(`${HOME}/briefs/many.json`))).toHaveLength(200);
  });

  it("asks for the declarations of a long file first, then for its functions one by one", async () => {
    const at = await opened({ "long.ts": lines(1600, functions(3)) });
    const { text } = await at.rewa("brief", { package: "long" });
    expect(text).toContain("written in two steps. First all its types and signatures, each body `todo!()`. Then the bodies, function by function");
  });

  it("lets one writer declare a large circle, and the others fill it at the same time", async () => {
    const at = await opened({
      "m/a.ts": lines(700, `import { b0 } from "./b";\nexport const a0 = (n: number): number => (n > 0 ? b0(n - 1) : 0);`),
      "m/b.ts": lines(700, `import { c0 } from "./c";\nexport const b0 = (n: number): number => (n > 0 ? c0(n - 1) : 1);`),
      "m/c.ts": lines(700, `import { a0 } from "./a";\nexport const c0 = (n: number): number => (n > 0 ? a0(n - 1) : 2);`),
    });
    const outline = await at.rewa("brief", { package: "m-outline" });
    expect(outline.text).toContain("This is an outline: these files all use each other. Write every type, constant and signature in them and no logic: the body of each function is `todo!()`. a, b, c fill the bodies in afterwards");
    expect(outline.text).toContain("pub fn a0(n: f64) -> f64");
    expect(outline.text).toContain("pub fn c0(n: f64) -> f64");
    at.state((s) => Object.assign(s["m-outline"]!, { status: "built" }));
    expect(json(await at.rewa("next")).packages.map((p: Json) => p.package)).toEqual(["a", "b", "c"]);
    const body = await at.rewa("brief", { package: "b" });
    expect(body.text).toContain("All declarations of these files are there, with bodies that fail. Write the bodies and keep the declarations");
    expect(body.text).toContain("pub fn b0(n: f64) -> f64");
    expect(body.text).not.toContain("pub fn a0(n: f64) -> f64");
  });

  it("answers at once in a project of a thousand packages", async () => {
    const files = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`d${i}/part${i}.ts`, lines(45, i % 10 === 0 ? "" : `import { v1 } from "../d${i - (i % 10)}/part${i - (i % 10)}";\nexport const own = v1;`)]));
    const at = await opened(files, "go");
    expect(Object.keys(at.state())).toHaveLength(1000);
    at.state((s) => {
      for (const [i, id] of Object.keys(s).entries()) if (i % 3 === 0) Object.assign(s[id]!, { status: "built", hash: "h", stamp: { [`d${i}/part${i}.go`]: "" } });
    });
    for (const action of ["next", "status", "brief"] as const) {
      const from = Date.now();
      const a = await at.rewa(action, action === "brief" ? { package: json(await at.rewa("next")).packages[0].package } : {});
      expect(a.exitCode).toBe(0);
      // A tenth of it on an idle computer.
      expect(Date.now() - from).toBeLessThan(3000);
    }
  });
});

describe("the command line", () => {
  async function rewa(cwd: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
    const [out, err] = [[] as string[], [] as string[]];
    const code = await run(["rewrite", ...argv], { out: (t) => void out.push(t), err: (t) => void err.push(t) }, REWA, () => "1.0.0", { commands: REWRITE_COMMANDS, context: { ...context(cwd), ...QUICK } });
    return { code, out: out.join(""), err: err.join("") };
  }

  it("prints answers to one stream, problems and progress to the other", async () => {
    const at = place("shop");
    expect(await rewa(at.root, "next")).toEqual({ code: 3, out: "", err: expect.stringContaining("no rewrite is open in") });
    expect(await rewa(at.root, "start")).toMatchObject({ code: 2, out: "", err: expect.stringContaining("missing --to") });
    const started = await rewa(at.root, "start", "--to", "rust");
    expect(started).toMatchObject({ code: 0, out: expect.stringContaining("Next: rewa rewrite next") });
    expect(started.err).toContain("Reading the project");
    expect(await rewa(at.root, "brief", "cart")).toEqual({ code: 3, out: "", err: expect.stringContaining("rewa rewrite brief: cart uses round") });
    expect(await rewa(at.root, "note", "Use anyhow")).toMatchObject({ code: 0, err: "" });
  });

  it("prints nothing but JSON with --json, also for a problem", async () => {
    const at = place("shop");
    const started = await rewa(at.root, "start", "--to", "rust", "--json");
    expect(started.err).toBe("");
    expect(JSON.parse(started.out)).toMatchObject({ schema: "rewa.rewrite-start/1", to: "rust" });
    const no = await rewa(at.root, "brief", "cart", "--json");
    expect([no.code, no.err, JSON.parse(no.out)]).toEqual([3, "", { error: expect.stringContaining("cart uses round") }]);
  });

  it("works from a folder of the project, and from anywhere with --repo", async () => {
    const at = await opened("shop");
    expect((await rewa(join(at.root, "cart"), "next")).out).toContain("  rewa rewrite brief round ");
    const other = place({ "x.txt": "" });
    const { code, out } = await rewa(other.root, "next", "--repo", at.root);
    expect(code).toBe(0);
    // Every command it prints works in the folder where it was asked.
    const [, line] = /^ {2}rewa rewrite (brief round --repo \S+)/m.exec(out)!;
    expect((await rewa(other.root, ...line!.split(" "))).code).toBe(0);
    expect(at.state().round!.status).toBe("taken");
  });
});
