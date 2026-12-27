// What a port failed once is tried again in every later check.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { float, str } from "../src/engine/canonical.js";
import type { Divergence, UnitSignature } from "../src/engine/types.js";
import { failedBefore } from "../src/port-project/failed-before.js";
import { removeTemp } from "../src/temp.js";

const ROOT = join(__dirname, "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const work = mkdtempSync(join(tmpdir(), "rewa-failed-"));
afterAll(() => removeTemp(work));

const put = (name: string, text: string): void => {
  mkdirSync(dirname(join(work, name)), { recursive: true });
  writeFileSync(join(work, name), text);
};
const sig = (type: "str" | "float"): UnitSignature => ({ unit: { file: "a.ts", symbol: "f" }, params: [{ name: "x", type: { t: type } }], returns: { t: "str" } });
const failed = (args: Divergence["case"], origin: "generated" | "real" = "generated"): Divergence =>
  ({ case: args, origin, zone: "UTC", locale: "en-US", kind: "value", fields: ["value"], source: { kind: "return", value: str(""), stdout: "", mutated: [] }, target: { kind: "return", value: str("x"), stdout: "", mutated: [] } });

it("keeps the generated inputs that failed, for the same function with the same types", () => {
  const memory = failedBefore(join(work, "kept"), "typescript->rust");
  memory.keep(sig("str"), [failed([str("long text")]), failed([str("a")]), failed([str("from a test")], "real")]);
  memory.keep(sig("str"), [failed([str("b")])]);
  expect(memory.inputs(sig("str"))).toEqual([[str("b")], [str("a")], [str("long text")]]);
  expect(memory.inputs(sig("float"))).toEqual([]);
  expect(failedBefore(join(work, "kept"), "typescript->go").inputs(sig("str"))).toEqual([]);
  memory.keep(sig("float"), Array.from({ length: 90 }, (_, n) => failed([float(n)])));
  expect(memory.inputs(sig("float"))).toHaveLength(20);
});

it("stops a port that is right for everything but an input that failed before", () => {
  put("o/shout.js", "exports.shout = (text) => text.toUpperCase();\n");
  put("o/shout.test.js", 'const { shout } = require("./shout");\nshout("a");\n');
  const gate = (port: string) => {
    put("port/shout.ts", port);
    const r = spawnSync(process.execPath, ["--import", TSX, join(ROOT, "src", "rewa-cli.ts"), "gate", "--pair", "javascript->typescript", "--repo", "o", "--port-dir", "port", "--approve", "--json"], { cwd: work, encoding: "utf8" });
    return { status: r.status, answer: JSON.parse(r.stdout) as { units: { cases: number }[] } };
  };
  expect(gate('export function shout(text: string): string {\n  return text.includes("\\u00df") ? text : text.toUpperCase();\n}\n').status).toBe(1);
  const dir = join(work, ".rewa", "failed");
  const [file] = readdirSync(dir);
  const kept = JSON.parse(readFileSync(join(dir, file!), "utf8")) as { inputs: string[] };
  // As if a random input had shown it: one that no plan has by itself.
  const rare = "stra\u00dfe 7391";
  writeFileSync(join(dir, file!), JSON.stringify({ ...kept, inputs: [JSON.stringify({ t: "list", v: [{ t: "str", v: rare }] })] }));
  const special = `export function shout(text: string): string {\n  return text === "stra\\u00dfe 7391" ? text : text.toUpperCase();\n}\n`;
  expect(gate(special).status).toBe(1);
}, 120_000);
