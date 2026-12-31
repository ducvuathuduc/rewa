import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../../src/rewrite/scan.js";
import { project } from "./project.js";

const made: string[] = [];
const scan = (files: Record<string, string>, except?: string[]) => {
  const root = project(files);
  made.push(root);
  return scanProject(root, except);
};
afterEach(() => made.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

/** `path: files it uses / packages from outside` for each source file. */
const links = async (files: Record<string, string>): Promise<Record<string, string>> =>
  Object.fromEntries((await scan(files)).files.map((f) => [f.path, [f.uses.join(" "), f.packages.join(" ")].join(" / ").replace(/ \/ $/, "")]));

describe("a program of Python", () => {
  const commands = async (files: Record<string, string>): Promise<string[]> => (await scan(files)).parts.filter((p) => p.kind === "command").map((p) => `${p.name} ${p.file}${p.calls === undefined ? "" : `:${p.calls}`}`);
  const MAIN = 'def main(): pass\nif __name__ == "__main__":\n    main()\n';

  it("is one command, whichever file it is started with", async () => {
    // pyfiglet: a script of setup.py, __main__.py and __init__.py.
    const files = { "fig/__init__.py": MAIN, "fig/__main__.py": "from . import main\nmain()\n", "fig/test.py": MAIN };
    expect(await commands({ ...files, "setup.py": "from setuptools import setup\nsetup(\n    name='fig',\n    entry_points={\n        'console_scripts': [\n            'fig = fig:main',\n        ],\n    }\n)\n" })).toEqual(["fig fig/__main__.py", "test fig/test.py"]);
    expect(await commands(files)).toEqual(["fig fig/__main__.py", "test fig/test.py"]);
    expect(await commands({ "shop/__init__.py": MAIN })).toEqual(["shop shop/__init__.py"]);
    // Another name is another command.
    expect(await commands({ ...files, "setup.cfg": "[options.entry_points]\nconsole_scripts =\n    draw = fig:main\n    font = fig.test:main\n" })).toEqual(["draw fig/__init__.py:main", "font fig/test.py:main", "fig fig/__main__.py"]);
  });
});

describe("what is only there for some", () => {
  it("knows a library that the code goes on without", async () => {
    const p = await scan({
      "a.py": "import sys\ntry:\n    import wcwidth\nexcept ImportError:\n    wcwidth = None\n\ntry:\n    from fast import go\nexcept (ImportError, OSError):\n    go = None\nimport needed\ntry:\n    import both\nexcept ImportError:\n    pass\nimport both\ntry:\n    import work\n    work.run()\nexcept ValueError:\n    pass\n",
      "b.js": 'let color;\ntry { color = require("chalk"); } catch { color = null; }\ntry { const { a } = require("deep"); } catch (e) {}\nconst x = require("always");\n',
    });
    expect(p.files.map((f) => [f.path, f.packages, f.optional])).toEqual([["a.py", ["both", "fast", "needed", "wcwidth", "work"], ["fast", "wcwidth"]], ["b.js", ["always", "chalk", "deep"], ["chalk", "deep"]]]);
  });

  it("reads a long try in a file with Windows line ends at once", async () => {
    const body = Array.from({ length: 60 }, (_, i) => (i % 5 === 0 ? "" : `    step(${i})`));
    const p = await scan({ "a.py": ["try:", ...body, "except ValueError:", "    pass", "try:", "    import fast", "", "except ImportError:", "    fast = None", ""].join("\r\n") });
    expect(p.files.map((f) => [f.packages, f.optional])).toEqual([[["fast"], ["fast"]]]);
  }, 10_000);

  it("leaves out a file that only the settings of a test tool name", async () => {
    const files = { "package.json": JSON.stringify({ name: "x", main: "index.js", tap: { "coverage-map": "map.js" }, jest: { setupFiles: ["<rootDir>/setup.js"], roots: ["used.js"] } }), "index.js": 'module.exports = require("./used");\n', "map.js": "module.exports = (f) => f;\n", "setup.js": "1;\n", "used.js": "module.exports = 1;\n" };
    const p = await scan(files);
    expect(p.files.map((f) => f.path)).toEqual(["index.js", "used.js"]);
    expect(p.leftOut.map((l) => `${l.path}: ${l.why}`)).toEqual(["map.js: these help the developers of the project, users do not get them", "setup.js: these help the developers of the project, users do not get them"]);
  });
});

describe("what a file uses", () => {
  it("follows imports of TypeScript and JavaScript, also over tsconfig names, workspaces and index files", async () => {
    expect(await links({
      "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@lib/*": ["src/lib/*"], }, } } // names',
      "packages/money/package.json": '{ "name": "@shop/money" }',
      "packages/money/src/index.ts": "export const cents = 1;",
      "src/app.ts": 'import { a } from "@lib/a";\nimport "./util";\nimport { cents } from "@shop/money";\nimport { readFileSync } from "node:fs";\nimport path from "path";\nimport chalk from "chalk";\n// import "./never";\n',
      "src/lib/a.ts": 'export * from "../util/index.js";',
      "src/util/index.ts": "export const u = 1;",
      "src/old.js": 'const u = require("./util"); const x = require("lodash/get");',
    })).toEqual({
      "packages/money/src/index.ts": "",
      "src/app.ts": "packages/money/src/index.ts src/lib/a.ts src/util/index.ts / chalk",
      "src/lib/a.ts": "src/util/index.ts",
      "src/old.js": "src/util/index.ts / lodash",
      "src/util/index.ts": "",
    });
  });

  it("follows imports of Python, relative ones and names of modules", async () => {
    expect(await links({
      "shop/__init__.py": "",
      "shop/money.py": "import decimal\n",
      "shop/cart.py": "from . import money\nfrom .money import total\nimport requests\n",
      "shop/api/views.py": "from ..cart import (\n  Cart,\n  empty,\n)\nfrom shop import money\n",
    })).toMatchObject({ "shop/cart.py": "shop/money.py / requests", "shop/api/views.py": "shop/cart.py shop/money.py" });
  });

  it("knows the types of a package in Java, Go, C#, PHP and Ruby without a path", async () => {
    expect(await links({ "src/Money.java": "package shop;\nclass Money {}", "src/Cart.java": 'package shop;\nimport com.acme.log.Log;\nclass Cart { Money m; String s = "Order"; }', "src/Order.java": "package shop;\nclass Order {}" })).toMatchObject({ "src/Cart.java": "src/Money.java / com.acme.log" });
    expect(await links({ "go.mod": "module acme/shop\n", "money/money.go": "package money\nfunc Total() int { return 1 }\n", "money/tax.go": "package money\nfunc Tax() int { return Total() }\n", "main.go": 'package main\nimport (\n\t"fmt"\n\t"acme/shop/money"\n)\nfunc main() { fmt.Println(money.Tax()) }\n' })).toEqual({ "main.go": "money/tax.go", "money/money.go": "", "money/tax.go": "money/money.go" });
    expect(await links({ "Money.cs": "namespace Shop;\npublic class Money {}", "Web/Page.cs": "using Shop;\nnamespace Shop.Web;\nclass Page { Money m; }" })).toMatchObject({ "Web/Page.cs": "Money.cs" });
    expect(await links({ "src/Money.php": "<?php\nnamespace Shop;\nclass Money {}", "src/Cart.php": "<?php\nnamespace Shop\\Cart;\nuse Shop\\Money;\nclass Cart {}" })).toMatchObject({ "src/Cart.php": "src/Money.php" });
    expect(await links({ "lib/money.rb": "module Money\nend", "lib/cart.rb": "require_relative 'money'\nrequire 'json'\n" })).toMatchObject({ "lib/cart.rb": "lib/money.rb / json" });
  });

  it("follows modules of Rust and headers of C", async () => {
    expect(await links({ "Cargo.toml": '[package]\nname = "shop"', "src/lib.rs": "pub mod money;\npub mod cart;", "src/money.rs": "pub fn total() {}", "src/cart.rs": "use crate::money::total;\nuse serde::Serialize;" })).toMatchObject({ "src/cart.rs": "src/money.rs / serde" });
    // Another crate of the workspace needs no `use` line.
    expect(await links({ "money/Cargo.toml": '[package]\nname = "my-money"', "money/src/lib.rs": "pub fn total() {}", "cart/Cargo.toml": '[package]\nname = "cart"', "cart/src/lib.rs": "pub fn sum() { my_money::total() }", "cart/src/main.rs": "fn main() { cart::sum() }" })).toEqual({ "cart/src/lib.rs": "money/src/lib.rs", "cart/src/main.rs": "cart/src/lib.rs", "money/src/lib.rs": "" });
    expect(await links({ "money.c": '#include "money.h"\n#include <stdio.h>', "money.h": "int total(void);", "cart.c": '#include "money.h"' })).toEqual({ "cart.c": "money.h", "money.c": "money.h", "money.h": "money.c" });
  });
});

describe("two services that use the same names", () => {
  it("are not linked: a name means the declaration in its own module, else the nearest one", async () => {
    const twice = (files: Record<string, string>): Record<string, string> => Object.fromEntries(["a", "b"].flatMap((s) => Object.entries(files).map(([path, text]) => [`${s}/${path}`, text])));
    expect(await links(twice({ "composer.json": "{}", "src/Money.php": "<?php\nnamespace Shop;\nclass Money {}", "src/Cart.php": "<?php\nnamespace Shop;\nclass Cart { public Money $sum; }" }))).toEqual({ "a/src/Cart.php": "a/src/Money.php", "a/src/Money.php": "", "b/src/Cart.php": "b/src/Money.php", "b/src/Money.php": "" });
    expect(await links(twice({ "pom.xml": "", "Money.java": "package shop;\nclass Money {}", "Cart.java": "package shop;\nclass Cart { Money sum; }" }))).toEqual({ "a/Cart.java": "a/Money.java", "a/Money.java": "", "b/Cart.java": "b/Money.java", "b/Money.java": "" });
    expect(await links(twice({ "requirements.txt": "", "app.py": "import tools\nfrom shop.money import cents\n", "tools.py": "x = 1\n", "shop/__init__.py": "y = 1\n", "shop/money.py": "def cents(): pass\n" }))).toMatchObject({ "a/app.py": "a/shop/money.py a/tools.py", "b/app.py": "b/shop/money.py b/tools.py" });
    // The module of a project that several others copy: the nearest one is meant.
    expect(await links({ "x/core/pom.xml": "", "x/core/Money.java": "package core;\nclass Money {}", "x/web/pom.xml": "", "x/web/Page.java": "package web;\nimport core.Money;\nclass Page { Money sum; }", "y/core/pom.xml": "", "y/core/Money.java": "package core;\nclass Money {}" })).toMatchObject({ "x/web/Page.java": "x/core/Money.java" });
  });
});

describe("what is no source of the program", () => {
  it("leaves out what a build made from src and what Git ignores, and still finds the program", async () => {
    const files = {
      "package.json": JSON.stringify({ name: "serve", bin: { serve: "./lib/cli/run.js" }, main: "./lib/index.js" }),
      "src/cli/run.js": "import { a } from '../a';\nconsole.log(a);\n",
      "src/a.js": "export const a = 1;\n",
      "src/index.js": "export * from './a';\n",
      "lib/cli/run.js": "const { a } = require('../a');\nconsole.log(a);\n",
      "lib/a.js": "exports.a = 1;\n",
      "lib/index.js": "module.exports = require('./a');\n",
    };
    const compiled = await scan(files);
    expect(compiled.files.map((f) => [f.path, f.starts])).toEqual([["src/a.js", undefined], ["src/cli/run.js", true], ["src/index.js", undefined]]);
    expect(compiled.leftOut.map((l) => l.why)).toContain("these are compiled from the files in src");
    // A lib folder of its own has other names than src.
    const own = await scan({ "package.json": "{}", "src/a.js": "export const a = 1;\n", "lib/b.js": "exports.b = 1;\n", "lib/c.js": "exports.c = 1;\n" });
    expect(own.files.map((f) => f.path)).toEqual(["lib/b.js", "lib/c.js", "src/a.js"]);
    const root = project({ ".gitignore": "gen/\n", "package.json": "{}", "index.js": "exports.a = 1;\n", "gen/b.js": "exports.b = 1;\n" });
    made.push(root);
    execFileSync("git", ["init", "-q", "."], { cwd: root });
    const ignored = await scanProject(root);
    expect(ignored.files.map((f) => f.path)).toEqual(["index.js"]);
    expect(ignored.leftOut).toEqual([{ path: "gen/b.js", files: 1, why: "Git ignores these files: they are built from others or belong to this computer" }]);
  });

  it("sorts tests, pages, tools, settings and generated code out", async () => {
    const p = await scan({
      "package.json": '{ "name": "shop" }',
      "src/cart.ts": "export const a = 1;",
      "src/build/plan.ts": "export const b = 1;",
      "tests/cart.test.ts": 'import { a } from "../src/cart";',
      "src/cart.spec.ts": 'import { a } from "./cart";',
      "public/index.html": "<p>",
      "public/js/page.js": "let x = 1;",
      "templates/mail/order.html": "<p>",
      "scripts/release.js": "run();",
      "vite.config.ts": "export default {};",
      "src/schema.ts": "// @generated by a tool\nexport const s = 1;",
      "types.d.ts": "declare const x: number;",
      "dist/cart.js": "exports.a = 1;",
      "node_modules/x/index.js": "x",
      ".cache/y.js": "y",
      "go/cart.go": "package shop",
    }, ["go"]);
    expect(p.files.map((f) => f.path)).toEqual(["src/build/plan.ts", "src/cart.ts"]);
    expect(p.tests).toEqual([{ path: "src/cart.spec.ts", uses: ["src/cart.ts"] }, { path: "tests/cart.test.ts", uses: ["src/cart.ts"] }]);
    expect(p.assets).toEqual([{ dir: "public", files: 1 }, { dir: "public/js", files: 1 }, { dir: "templates/mail", files: 1 }]);
    expect(p.leftOut.map((l) => `${l.path}: ${l.why}`)).toEqual([
      "src/schema.ts: generated by a tool: generate it again for the new code",
      "scripts/release.js: these help the developers of the project, users do not get them",
      "vite.config.ts: these help the developers of the project, users do not get them",
    ]);
  });

  it("counts only source files for its limit, and names files of a kind it does not know", async () => {
    const root = project({ "a.js": "x", "b.js": "x", "logo.svg": "<svg/>", "README.md": "# Shop", "batch/CLOSE.jcl": "//CLOSE JOB", "batch/night.sh": "python a.py", "web/report.jsp": "<%= 1 %>" });
    made.push(root);
    expect((await scanProject(root, [], 2)).unknown).toEqual(["batch/CLOSE.jcl", "batch/night.sh", "web/report.jsp"]);
    await expect(scanProject(root, [], 1)).rejects.toThrow("the project has more than 1 source files. Begin with one of its folders: --only <folder>");
  });

  it("reads the commands in bin/ of a Node project, not what .NET builds into bin/", async () => {
    expect((await scan({ "package.json": "{}", "bin/shop.js": "#!/usr/bin/env node\nrun();", "lib/run.js": "exports.run = () => 1;" })).files.map((f) => f.path)).toEqual(["bin/shop.js", "lib/run.js"]);
    expect((await scan({ "Shop.csproj": "<Project/>", "bin/Debug/Made.cs": "class Made {}", "Shop.cs": "class Shop {}" })).files.map((f) => f.path)).toEqual(["Shop.cs"]);
  });
});

it("knows the module of each file: the nearest folder with a manifest", async () => {
  const files = { "package.json": "{}", "a.js": "x", "stock/go.mod": "module stock", "stock/cmd/main.go": "package main", "web/tsconfig.json": "{}", "web/b.ts": "export {};" };
  expect((await scan(files)).files.map((f) => [f.path, f.home])).toEqual([["a.js", undefined], ["stock/cmd/main.go", "stock"], ["web/b.ts", undefined]]);
});

it.each([
  [{ "package.json": '{"name":"@me/shop"}', "go.mod": "module x" }, "@me/shop"],
  [{ "Cargo.toml": '[workspace]\nmembers = ["a"]\n', "a/Cargo.toml": '[package]\nname = "a"' }, undefined],
  [{ "pyproject.toml": '[project]\nname = "shop"\n' }, "shop"],
  [{ "go.mod": "module example.org/acme/shop\n" }, "shop"],
])("takes the name of the project from its own manifest: %j", async (files, name) => expect((await scan(files as Record<string, string>)).name).toBe(name));

describe("what a project ships", () => {
  const parts = async (files: Record<string, string>): Promise<string[]> => (await scan(files)).parts.map((p) => `${p.kind} ${p.name}`);
  it.each([
    ["a library", { "package.json": '{ "name": "shop", "main": "index.js" }', "index.js": "exports.a = 1;" }, ["library shop"]],
    ["a command and a library", { "package.json": '{ "name": "shop", "main": "a.js", "bin": { "shop": "bin/shop.js" } }', "a.js": "exports.a = 1;" }, ["command shop", "library shop"]],
    ["a service", { "package.json": '{ "name": "shop", "private": true, "dependencies": { "express": "4" } }', "app.js": "app.listen(1)" }, ["service shop"]],
    ["pages", { "package.json": '{ "name": "site", "dependencies": { "react-dom": "18" } }', "src/a.tsx": "export const A = 1;" }, ["web site"]],
    ["a desktop app", { "package.json": '{ "name": "desk", "devDependencies": { "electron": "30" } }', "main.js": "x" }, ["desktop desk"]],
    ["a Go service", { "go.mod": "module shop", "main.go": 'package main\n\nfunc main() { http.ListenAndServe(":1", nil) }' }, ["service the project"]],
    ["a Java command", { "pom.xml": "<project/>", "src/App.java": "class App { public static void main(String[] a) {} }" }, ["command src"]],
    ["a script of Python", { "pyproject.toml": '[project]\nname = "shop"\n[project.scripts]\nshop = "shop:main"\n', "shop.py": "x = 1" }, ["command shop"]],
    ["nothing that starts", { "a.py": "x = 1" }, ["library the project"]],
  ] as [string, Record<string, string>, string[]][])("finds %s", async (_, files, wanted) => expect(await parts(files)).toEqual(wanted));

  it("names a service without a manifest after its folder, beside other parts", async () => {
    const app = "app = Flask(__name__)\n";
    expect(await parts({ "web/package.json": '{"name":"web","dependencies":{"express":"4"}}', "web/s.js": "app.listen(1)", "pricing/app.py": app })).toEqual(["service web", "service pricing"]);
    // Alone it is the project.
    expect(await parts({ "pricing/app.py": app })).toEqual(["service the project"]);
    expect(await parts({ "web/package.json": '{"name":"web","dependencies":{"express":"4"}}', "web/s.js": "app.listen(1)", "src/app.py": app })).toEqual(["service web", "service the project"]);
  });

  it("marks the files a program begins in, unless another file uses them", async () => {
    const starts = async (files: Record<string, string>): Promise<string[]> => (await scan(files)).files.filter((f) => f.starts).map((f) => f.path);
    expect(await starts({ "a.ts": "#!/usr/bin/env node\nrun();", "b.ts": "app.listen(80);", "c.ts": 'import "./d";', "d.ts": "app.listen(80);" })).toEqual(["a.ts", "b.ts"]);
    expect(await starts({ "app/__main__.py": "run()", "app/run.py": 'if __name__ == "__main__":\n    run()\n', "app/site.py": "app = Flask(__name__)\n", "app/other.py": "x = 1\n" })).toEqual(["app/__main__.py", "app/run.py", "app/site.py"]);
    expect(await starts({ "App.java": "class App { public static void main(String[] a) {} }", "Page.java": "@RestController class Page {}" })).toEqual(["App.java"]);
    // The line `package main` in the other files of a Go program does not use its function main.
    expect(await starts({ "go.mod": "module shop\n", "cmd/tool/main.go": "package main\n\nfunc main() { run() }\n", "cmd/tool/run.go": "package main\n\nfunc run() {}\n" })).toEqual(["cmd/tool/main.go"]);
  });
});
