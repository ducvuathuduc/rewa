// Which language a folder is written in, read from its manifests and its files.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectPair, languagesIn } from "../../src/adapters/detect.js";
import { jsTsPair } from "../../src/adapters/pairs/js-ts.js";

function folder(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "rewa-detect-"));
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), f.endsWith(".json") ? "{}" : "export const x = 1;\n");
  }
  return root;
}

describe("languagesIn", () => {
  it.each<[string, string[], string]>([
    ["a JavaScript project that has a requirements.txt for its docs", ["package.json", "requirements.txt", "lib/a.js", "lib/b.js", "docs/conf.py"], "javascript"],
    ["a TypeScript project with more JavaScript files than TypeScript files", ["package.json", "tsconfig.json", "src/a.ts", "scripts/a.js", "scripts/b.js"], "typescript"],
    ["a TypeScript project without a tsconfig.json", ["package.json", "src/a.ts", "src/b.ts", "build.js"], "typescript"],
    ["a Go project with a page of JavaScript", ["go.mod", "main.go", "web/a.js", "web/b.js", "web/c.js"], "go"],
    ["a folder without any manifest", ["a.py", "b.py", "c.js"], "python"],
  ])("%s", (_name, files, language) => {
    expect(languagesIn(folder(files))[0]).toBe(language);
  });

  it("does not name a language that only has its manifest there", () => {
    expect(languagesIn(folder(["package.json", "requirements.txt", "lib/a.js"]))).toEqual(["javascript"]);
  });
});

describe("detectPair", () => {
  it("does not count the port as part of the original", () => {
    const root = folder(["package.json", "requirements.txt", "lib/a.js", "port/a.ts", "port/b.ts"]);
    expect(detectPair(["python->typescript", "typescript->go", "javascript->typescript"], root, join(root, "port"))).toBe("javascript->typescript");
  });
});

describe("the originals of javascript->typescript", () => {
  it("are the JavaScript files only, wherever the TypeScript port is", async () => {
    const root = folder(["package.json"]);
    mkdirSync(join(root, "ts"));
    writeFileSync(join(root, "price.js"), "export function net(cents) {\n  return Math.round(cents / 1.2);\n}\n");
    writeFileSync(join(root, "ts", "price.ts"), "export function net(cents: number): number {\n  return Math.round(cents / 1.2);\n}\n");
    expect((await jsTsPair().source().discoverUnits(root)).map((u) => u.file)).toEqual(["price.js"]);
  });
});
