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
const links = (files: Record<string, string>): Record<string, string> =>
  Object.fromEntries(scan(files).files.map((f) => [f.path, [f.uses.join(" "), f.packages.join(" ")].join(" / ").replace(/ \/ $/, "")]));

describe("what a file uses", () => {
  it("follows imports of TypeScript and JavaScript, also over tsconfig names, workspaces and index files", () => {
    expect(links({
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

  it("follows imports of Python, relative ones and names of modules", () => {
    expect(links({
      "shop/__init__.py": "",
      "shop/money.py": "import decimal\n",
      "shop/cart.py": "from . import money\nfrom .money import total\nimport requests\n",
      "shop/api/views.py": "from ..cart import (\n  Cart,\n  empty,\n)\nfrom shop import money\n",
    })).toMatchObject({ "shop/cart.py": "shop/money.py / requests", "shop/api/views.py": "shop/cart.py shop/money.py" });
  });

  it("knows the types of a package in Java, Go, C#, PHP and Ruby without a path", () => {
    expect(links({ "src/Money.java": "package shop;\nclass Money {}", "src/Cart.java": 'package shop;\nimport com.acme.log.Log;\nclass Cart { Money m; String s = "Order"; }', "src/Order.java": "package shop;\nclass Order {}" })).toMatchObject({ "src/Cart.java": "src/Money.java / com.acme.log" });
    expect(links({ "go.mod": "module acme/shop\n", "money/money.go": "package money\nfunc Total() int { return 1 }\n", "money/tax.go": "package money\nfunc Tax() int { return Total() }\n", "main.go": 'package main\nimport (\n\t"fmt"\n\t"acme/shop/money"\n)\nfunc main() { fmt.Println(money.Tax()) }\n' })).toEqual({ "main.go": "money/tax.go", "money/money.go": "", "money/tax.go": "money/money.go" });
    expect(links({ "Money.cs": "namespace Shop;\npublic class Money {}", "Web/Page.cs": "using Shop;\nnamespace Shop.Web;\nclass Page { Money m; }" })).toMatchObject({ "Web/Page.cs": "Money.cs" });
    expect(links({ "src/Money.php": "<?php\nnamespace Shop;\nclass Money {}", "src/Cart.php": "<?php\nnamespace Shop\\Cart;\nuse Shop\\Money;\nclass Cart {}" })).toMatchObject({ "src/Cart.php": "src/Money.php" });
    expect(links({ "lib/money.rb": "module Money\nend", "lib/cart.rb": "require_relative 'money'\nrequire 'json'\n" })).toMatchObject({ "lib/cart.rb": "lib/money.rb / json" });
  });

  it("follows modules of Rust and headers of C", () => {
    expect(links({ "Cargo.toml": '[package]\nname = "shop"', "src/lib.rs": "pub mod money;\npub mod cart;", "src/money.rs": "pub fn total() {}", "src/cart.rs": "use crate::money::total;\nuse serde::Serialize;" })).toMatchObject({ "src/cart.rs": "src/money.rs / serde" });
    expect(links({ "money.c": '#include "money.h"\n#include <stdio.h>', "money.h": "int total(void);", "cart.c": '#include "money.h"' })).toEqual({ "cart.c": "money.h", "money.c": "money.h", "money.h": "money.c" });
  });
});

describe("what is no source of the program", () => {
  it("leaves out what a build made from src and what Git ignores, and still finds the program", () => {
    const files = {
      "package.json": JSON.stringify({ name: "serve", bin: { serve: "./lib/cli/run.js" }, main: "./lib/index.js" }),
      "src/cli/run.js": "import { a } from '../a';\nconsole.log(a);\n",
      "src/a.js": "export const a = 1;\n",
      "src/index.js": "export * from './a';\n",
      "lib/cli/run.js": "const { a } = require('../a');\nconsole.log(a);\n",
      "lib/a.js": "exports.a = 1;\n",
      "lib/index.js": "module.exports = require('./a');\n",
    };
    const compiled = scan(files);
    expect(compiled.files.map((f) => [f.path, f.starts])).toEqual([["src/a.js", undefined], ["src/cli/run.js", true], ["src/index.js", undefined]]);
    expect(compiled.leftOut.map((l) => l.why)).toContain("these are compiled from the files in src");
    // A lib folder of its own has other names than src.
    const own = scan({ "package.json": "{}", "src/a.js": "export const a = 1;\n", "lib/b.js": "exports.b = 1;\n", "lib/c.js": "exports.c = 1;\n" });
    expect(own.files.map((f) => f.path)).toEqual(["lib/b.js", "lib/c.js", "src/a.js"]);
    const root = project({ ".gitignore": "gen/\n", "package.json": "{}", "index.js": "exports.a = 1;\n", "gen/b.js": "exports.b = 1;\n" });
    made.push(root);
    execFileSync("git", ["init", "-q", "."], { cwd: root });
    const ignored = scanProject(root);
    expect(ignored.files.map((f) => f.path)).toEqual(["index.js"]);
    expect(ignored.leftOut).toEqual([{ path: "gen/b.js", files: 1, why: "Git ignores these files: they are built from others or belong to this computer" }]);
  });

  it("sorts tests, pages, tools, settings and generated code out", () => {
    const p = scan({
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

  it("reads the commands in bin/ of a Node project, not what .NET builds into bin/", () => {
    expect(scan({ "package.json": "{}", "bin/shop.js": "#!/usr/bin/env node\nrun();", "lib/run.js": "exports.run = () => 1;" }).files.map((f) => f.path)).toEqual(["bin/shop.js", "lib/run.js"]);
    expect(scan({ "Shop.csproj": "<Project/>", "bin/Debug/Made.cs": "class Made {}", "Shop.cs": "class Shop {}" }).files.map((f) => f.path)).toEqual(["Shop.cs"]);
  });
});

describe("what a project ships", () => {
  const parts = (files: Record<string, string>): string[] => scan(files).parts.map((p) => `${p.kind} ${p.name}`);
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
  ] as [string, Record<string, string>, string[]][])("finds %s", (_, files, wanted) => expect(parts(files)).toEqual(wanted));

  it("marks the files a program begins in, unless another file uses them", () => {
    const starts = (files: Record<string, string>): string[] => scan(files).files.filter((f) => f.starts).map((f) => f.path);
    expect(starts({ "a.ts": "#!/usr/bin/env node\nrun();", "b.ts": "app.listen(80);", "c.ts": 'import "./d";', "d.ts": "app.listen(80);" })).toEqual(["a.ts", "b.ts"]);
    expect(starts({ "app/__main__.py": "run()", "app/run.py": 'if __name__ == "__main__":\n    run()\n', "app/site.py": "app = Flask(__name__)\n", "app/other.py": "x = 1\n" })).toEqual(["app/__main__.py", "app/run.py", "app/site.py"]);
    expect(starts({ "App.java": "class App { public static void main(String[] a) {} }", "Page.java": "@RestController class Page {}" })).toEqual(["App.java"]);
  });
});
