import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { it, expect, afterEach } from "vitest";
import { packagePlan, snapshot } from "../src/port-project/analyze.js";
import { projectTool, runPort } from "../src/port-project/run.js";
import { mine } from "../src/port-project/cases.js";
import { createTwinportMcp } from "../src/mcp/server.js";
import { goOnPath } from "./helpers/toolchains.js";

const dirs: string[] = [];
it("infers calls to imported functions passed to unnamed table helpers", () => {
  const inputs = mine(
    new Map([
      [
        "tests/example.ts",
        [
          'import { trim as subject } from "../index";',
          'verify(subject,{" abc ": "ignored"});',
          'compare("group",subject,[["X",2,"ignored"]]);',
          'const records = [{v: 3, other: "skip"}, {v: false}];',
          "for(const r of records) subject(r.v);",
        ].join("\n"),
      ],
    ]),
  );
  expect(inputs.calls.get("trim")).toEqual([[" abc "], ["X", 2], [3], [false]]);
});
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "new-package-"));
  dirs.push(dir);
  return dir;
};
function put(root: string, file: string, value: string) {
  const dest = join(root, file);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, value);
}
function pkg() {
  const root = temp();
  put(
    root,
    "package.json",
    JSON.stringify({
      name: "temporary",
      exports: { ".": "./build/public.js", "./stats": "./build/stats.js" },
      bin: { hello: "./build/cli.js" },
    }),
  );
  put(
    root,
    "src/public.ts",
    'export * from "./core"; export { value as BASE } from "./data.js"; export type Hidden = number;',
  );
  put(root, "src/data.ts", "export const value = 8;");
  put(root, "src/core.ts", "export function repeat(x:string){return x+x}");
  put(
    root,
    "src/stats.ts",
    "export function product(a:number,b:number){return a*b}",
  );
  put(root, "src/cli.ts", 'console.log(process.argv[2] ?? "hello");');
  put(
    root,
    "test/spec.ts",
    'import { repeat } from "../src/public"; repeat("Đà Nẵng");',
  );
  return root;
}
afterEach(() => {
  for (const d of dirs.splice(0))
    rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

it("resolves public barrels, aliases, non-index entry, CLI and a subpath without executing code", () => {
  const root = pkg(),
    plan = packagePlan(root);
  expect(plan.exports).toEqual(["repeat", "BASE", "./stats#product"]);
  expect(plan.commands).toEqual({ hello: "src/cli.ts" });
  expect(plan.unresolved).toEqual([]);
  const trust = { root, digest: snapshot(root).digest };
  expect(
    projectTool(root, trust, "generate_go_tests", { root: ".." }).result.status,
  ).toBe("invalid arguments");
  expect(projectTool(temp(), trust, "verify_go_port", {}).result.status).toBe(
    "denied",
  );
  put(root, "src/core.ts", 'throw Error("must not run");');
  expect(
    projectTool(root, trust, "generate_go_tests", {}).result,
  ).toMatchObject({
    accepted: false,
    step: "inventory",
    reason: expect.stringMatching(/changed/),
  });
});
it("rejects nondeterministic originals and missing entry points", () => {
  const root = pkg();
  put(
    root,
    "src/core.ts",
    "export function repeat(x:string){return Math.random()+x}",
  );
  const result = runPort(root, false);
  dirs.push(String(result.evidence));
  expect(result).toMatchObject({
    accepted: false,
    step: "source",
    reason: expect.stringContaining("inconsistent"),
  });
  put(root, "package.json", '{"exports":{"./missing":"./dist/missing.js"}}');
  expect(packagePlan(root).unresolved).toContain("./missing (declared ./dist/missing.js)");
});

it("varies options from source types and keeps novel caller inputs separate", () => {
  const root = temp();
  put(root, "package.json", '{"main":"./lib/main.js"}');
  put(
    root,
    "src/main.ts",
    [
      "interface Settings { limit: number; trim?: boolean }",
      "export default function cut(value:string, opts: Settings = {limit:1}){",
      " return (opts.trim?value.trim():value).slice(0,opts.limit) }",
    ].join("\n"),
  );
  const result = runPort(root, false, 42, undefined, [
    { api: "default", args: [" xyz ", { trim: true, limit: 2 }] },
  ]);
  dirs.push(String(result.evidence));
  expect(result).toMatchObject({ generated: true, supplied: 1 });
  const rows = JSON.parse(
    readFileSync(join(String(result.evidence), "cases.json"), "utf8"),
  );
  expect(rows.at(-1)).toMatchObject({
    origin: "supplied",
    value: { result: "xy" },
  });
  expect(
    rows.some(
      (row: any) => row.origin !== "supplied" && row.args[1]?.trim === true,
    ),
  ).toBe(true);
  expect(rows.some((row: any) => row.args[1]?.limit === 0)).toBe(true);
});

it("tries every option with a text full of signs, so a list joined with a comma instead of nothing shows", () => {
  const root = temp();
  put(root, "package.json", '{"main":"index.js"}');
  put(
    root,
    "index.ts",
    [
      "export function clean(text: string, options?: { all?: boolean; keep?: string[] }) {",
      "  if (options?.all) return text;",
      '  return text.replace(new RegExp(`[^a-z${(options?.keep ?? []).join("")}]`, "gi"), "");',
      "}",
    ].join("\n"),
  );
  const report = runPort(root, false);
  dirs.push(String(report.evidence));
  const cases = JSON.parse(readFileSync(join(String(report.evidence), "cases.json"), "utf8"));
  const wrong = (text: string, options?: { all?: boolean; keep?: string[] }) =>
    options?.all ? text : text.replace(new RegExp(`[^a-z${(options?.keep ?? []).join(",")}]`, "gi"), "");
  const told = cases.filter((row: any) => row.value.result !== undefined && row.value.result !== wrong(row.args[0], row.args[1]));
  expect(told.length).toBeGreaterThan(1);
});

it("marks the test calls that a named text type does not allow, and makes none like them", () => {
  const root = temp();
  put(root, "package.json", '{"main":"index.js"}');
  put(
    root,
    "index.ts",
    [
      'type Unit = "s" | "m";',
      "type Value = `${number}` | `${number}${Unit}`;",
      'export function strict(value: Value) { if (typeof value !== "string") throw new TypeError("not a text: " + JSON.stringify(value)); return value.length; }',
    ].join("\n"),
  );
  put(root, "test/data.ts", 'import {strict} from "../index"; strict("5m"); strict([] as any); strict({} as any);');
  const report = runPort(root, false);
  dirs.push(String(report.evidence));
  const cases = JSON.parse(readFileSync(join(String(report.evidence), "cases.json"), "utf8"));
  expect(cases).toContainEqual(expect.objectContaining({ args: ["5m"], origin: "test-literal" }));
  for (const row of cases) expect(typeof row.args[0] === "string").toBe(row.origin !== "test-untyped");
  expect(cases.filter((row: any) => row.origin === "test-untyped").map((row: any) => row.args)).toEqual([[[]], [{}]]);
});

it("preserves numeric edge cases and test arguments when an export also has a default alias", () => {
  const root = temp();
  put(root, "package.json", '{"main":"index.js"}');
  put(
    root,
    "index.ts",
    "export function reciprocal(n:number){return 1/n} export default reciprocal;",
  );
  put(
    root,
    "test/data.ts",
    'import {reciprocal} from "../index"; reciprocal(81);',
  );
  const report = runPort(root, false);
  dirs.push(String(report.evidence));
  expect(report).toMatchObject({ generated: true, publicEntries: 2 });
  const cases = JSON.parse(
    readFileSync(join(String(report.evidence), "cases.json"), "utf8"),
  );
  for (const api of ["default", "reciprocal"]) {
    expect(cases).toContainEqual(
      expect.objectContaining({ api, args: [81], origin: "test-literal" }),
    );
    expect(cases).toContainEqual(
      expect.objectContaining({
        api,
        args: [0],
        value: { result: { $number: "Infinity" }, after: [0] },
      }),
    );
  }
});
it.skipIf(spawnSync("go", ["version"]).status !== 0)(
  "generates runnable tests before a candidate exists and catches a wrong result and a CLI-only regression",
  () => {
    const root = pkg();
    const test = (verify = true) => {
      const r = runPort(root, verify, 17);
      dirs.push(String(r.evidence));
      return r;
    };
    const initial = test(false);
    expect(initial).toMatchObject({
      generated: true,
      literalCalls: 1,
      publicEntries: 4,
    });
    expect(
      readFileSync(join(String(initial.evidence), "cases.json"), "utf8"),
    ).toContain("Đà Nẵng");
    const trust = snapshot(root).digest;
    put(root, "go-port/go.mod", "module example.org/port\ngo 1.23\n");
    const correct =
      "package port\nconst BASE=8\nfunc Repeat(x string)string{return x+x}\nfunc Product(a,b float64)float64{return a*b}\n";
    put(root, "go-port/core.go", correct);
    put(
      root,
      "go-port/core_test.go",
      'package port\nimport "testing"\nfunc TestRepeat(t *testing.T){if Repeat("")!=""{t.Fatal()}}\n',
    );
    put(
      root,
      "go-port/cmd/hello/main.go",
      'package main\nimport ("fmt";"os")\nfunc main(){if len(os.Args)>1{fmt.Println(os.Args[1])}else{fmt.Println("hello")}}\n',
    );
    expect(snapshot(root).digest).toEqual(trust);
    const good = test();
    expect(good, JSON.stringify(good)).toMatchObject({
      accepted: true,
      differences: 0,
    });
    put(root, "go-port/core.go", correct.replace("return x+x", "return x"));
    expect(test()).toMatchObject({
      accepted: false,
      examples: expect.arrayContaining([
        expect.objectContaining({ api: "repeat" }),
      ]),
    });
    put(root, "go-port/core.go", correct);
    put(root, "go-port/cmd/hello/main.go", "package main\nfunc main(){}\n");
    expect(test()).toMatchObject({
      accepted: false,
      examples: expect.arrayContaining([
        expect.objectContaining({ api: "cli:hello" }),
      ]),
    });
  },
  180000,
);

const hasGo = goOnPath();
function goPackage(files: Record<string, string>) {
  const root = temp();
  for (const [file, text] of Object.entries(files)) put(root, file, text);
  put(root, "go-port/go.mod", "module example.org/port\n\ngo 1.23\n");
  return root;
}
function verify(root: string) {
  const r = runPort(root, true, 1);
  dirs.push(String(r.evidence));
  return r;
}

it.skipIf(!hasGo)(
  "rejects a Go int64 2^53+1 for a TypeScript 2^53 through verify_go_port",
  () => {
    const root = goPackage({
      "package.json": '{"name":"big","type":"module","exports":"./src/index.ts"}',
      "src/index.ts": "export function maxPlusOne(): number { return 2 ** 53; }",
      "go-port/big.go": "package port\n\nfunc MaxPlusOne() int64 { return 9007199254740993 }\n",
      "go-port/big_test.go": 'package port\n\nimport "testing"\n\nfunc TestMaxPlusOne(t *testing.T) { if MaxPlusOne() == 0 { t.Fatal("zero") } }\n',
    });
    const trust = { root, digest: snapshot(root).digest };
    const bad = projectTool(root, trust, "verify_go_port", {}).result;
    expect(bad, JSON.stringify(bad)).toMatchObject({ accepted: false, differences: 3 });
    expect(readFileSync(join(String(bad.evidence), "target.jsonl"), "utf8")).toContain("9007199254740993");
    put(root, "go-port/big.go", "package port\n\nfunc MaxPlusOne() int64 { return 9007199254740992 }\n");
    expect(verify(root)).toMatchObject({ accepted: true, differences: 0 });
  },
  180000,
);
it.skipIf(!hasGo)(
  "refuses a sparse array result instead of matching a Go port that returns nil for the hole (bug 3)",
  () => {
    const root = goPackage({
      "package.json": '{"name":"holes","type":"module","exports":"./src/index.ts"}',
      "src/index.ts": "export function holes(): unknown[] { return [, 1]; }",
      "go-port/holes.go": "package port\n\nfunc Holes() []any { return []any{nil, 1} }\n",
      "go-port/holes_test.go": 'package port\n\nimport "testing"\n\nfunc TestHoles(t *testing.T) { if len(Holes()) != 2 { t.Fatal("len") } }\n',
    });
    const trust = { root, digest: snapshot(root).digest };
    for (const tool of ["generate_go_tests", "verify_go_port"]) {
      const result = projectTool(root, trust, tool, {}).result;
      expect(result, JSON.stringify(result).slice(0, 2000)).not.toMatchObject({ accepted: true });
      expect(JSON.stringify(result)).toContain("Unsupported result: sparse array");
    }
  },
  180000,
);
function layout(files: Record<string, string>) {
  const root = temp();
  for (const [file, text] of Object.entries(files)) put(root, file, text);
  return root;
}

it("never falls back to src/index.ts when package.json declares an entry that does not resolve", async () => {
  const root = layout({
    "package.json": '{"name":"mainpkg","main":"./build/entry.js","types":"./build/entry.d.ts"}',
    "build/entry.ts": "export function fromMain(x: number): number { return x - 1; }",
    "src/index.ts": "export function wrongEntry(): number { return 0; }",
  });
  const plan = packagePlan(root);
  expect(plan.exports).not.toContain("wrongEntry");
  expect(plan.unresolved).toEqual([". (declared ./build/entry.js)"]);
  const mcp = createTwinportMcp({ approved: false, runsDir: join(root, "..", "runs-main"), cwd: root, keyValues: [], log: () => {} });
  try {
    const result = await mcp.handleCall("plan", { repoRoot: ".", pair: "typescript->go", scope: "package" });
    expect(result.structuredContent).toMatchObject({ unresolved: [". (declared ./build/entry.js)"] });
    expect(JSON.stringify(result.structuredContent)).not.toContain("wrongEntry");
  } finally {
    await mcp.close();
  }
});

it("uses package.json exports conditions and subpaths, not src/index.ts", () => {
  const root = layout({
    "package.json": '{"name":"exp","exports":{".":{"types":"./lib/api.d.ts","import":"./lib/api.js"},"./extra":"./lib/extra.js"}}',
    "lib/api.ts": "export function publicA(x: number): number { return x + 1; }\nexport function publicB(s: string): string { return s.trim(); }",
    "lib/extra.ts": "export function extraC(x: number): number { return x * 2; }",
    "src/index.ts": "export function internalOnly(): number { return 42; }",
  });
  const plan = packagePlan(root);
  expect(plan.exports).toEqual(["publicA", "publicB", "./extra#extraC"]);
  expect(plan.entries).toEqual({ ".": "lib/api.ts", "./extra": "lib/extra.ts" });
  expect(plan.unresolved).toEqual([]);
});

it("excludes declare declarations and overload signatures, and names an enum apart: a port writes it as a type", async () => {
  const root = layout({
    "package.json": '{"name":"decl","exports":"./src/index.ts"}',
    "src/index.ts": [
      "export function a(x: number): number { return x; }",
      "export function b(x: number): number;",
      "export function b(x: number): number { return x + 1; }",
      "export const c = (x: number): number => x * 2;",
      "export class D { v = 1; }",
      "export enum E { One = 1 }",
      "export declare function ghostFn(x: number): number;",
      "export declare const ghostConst: number;",
      "export declare class GhostClass {}",
      "export declare enum GhostEnum { A }",
      "export declare namespace GhostNs { const x: number; }",
    ].join("\n"),
  });
  const plan = packagePlan(root);
  expect(plan.exports).toEqual(["a", "b", "c", "D"]);
  expect(plan.enums).toEqual([{ api: "E", file: "src/index.ts", symbol: "E" }]);
  expect(plan.unresolved).toEqual([]);
  const mcp = createTwinportMcp({ approved: false, runsDir: join(root, "..", "runs-decl"), cwd: root, keyValues: [], log: () => {} });
  try {
    const result = await mcp.handleCall("plan", { repoRoot: ".", pair: "typescript->go", scope: "package" });
    expect(result.structuredContent).toMatchObject({ exports: ["a", "b", "c", "D"], unresolved: [] });
  } finally {
    await mcp.close();
  }
});
it.skipIf(!hasGo)(
  "verify_go_port fails when the Go port drops a public export",
  () => {
    const root = goPackage({
      "package.json": '{"name":"two","type":"module","exports":"./src/index.ts"}',
      "src/index.ts": "export function add(a: number, b: number): number { return a + b; }\nexport function sub(a: number, b: number): number { return a - b; }",
      "go-port/two.go": "package port\n\nfunc Add(a, b float64) float64 { return a + b }\n\nfunc sub(a, b float64) float64 { return a - b }\n",
      "go-port/two_test.go": 'package port\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) { if Add(1, 2) != 3 || sub(3, 1) != 2 { t.Fatal() } }\n',
    });
    const bad = verify(root);
    expect(bad, JSON.stringify(bad)).toMatchObject({ accepted: false });
    expect(String(bad.reason)).toMatch(/Sub|undefined/);
    put(root, "go-port/two.go", "package port\n\nfunc Add(a, b float64) float64 { return a + b }\n\nfunc Sub(a, b float64) float64 { return a - b }\n");
    put(root, "go-port/two_test.go", 'package port\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) { if Add(1, 2) != 3 || Sub(3, 1) != 2 { t.Fatal() } }\n');
    expect(verify(root)).toMatchObject({ accepted: true, differences: 0 });
  },
  180000,
);
const fsSource = [
  'import { writeFileSync, renameSync, existsSync } from "node:fs";',
  "export function archive(n: number): boolean {",
  "  const name = `note-${Math.trunc(Math.abs(n) || 0) % 3}.txt`;",
  '  writeFileSync(name, "x");',
  '  renameSync(name, name + ".done");',
  '  return existsSync(name + ".done");',
  "}",
].join("\n");
const fsGo = (body: string) =>
  'package port\n\nimport (\n\t"fmt"\n\t"math"\n\t"os"\n)\n\nfunc Archive(n float64) bool {\n\tk := 0.0\n\tif !math.IsNaN(n) && !math.IsInf(n, 0) {\n\t\tk = math.Mod(math.Trunc(math.Abs(n)), 3)\n\t}\n\tname := fmt.Sprintf("note-%.0f.txt", k)\n\tos.WriteFile(name, []byte("x"), 0o644)\n' +
  body + '\t_, err := os.Stat(name + ".done")\n\treturn err == nil\n}\n';

it.skipIf(!hasGo)(
  "reports a Go port that copies where the TypeScript original moves a file, and accepts the port that moves it",
  () => {
    const root = goPackage({
      "package.json": '{"name":"pkgfs","type":"module","exports":"./src/index.ts"}',
      "src/index.ts": fsSource,
      "go-port/fs.go": fsGo('\tos.WriteFile(name+".done", []byte("x"), 0o644)\n'),
      "go-port/fs_test.go": 'package port\n\nimport (\n\t"os"\n\t"testing"\n)\n\nfunc TestArchive(t *testing.T) { d := t.TempDir(); old, _ := os.Getwd(); os.Chdir(d); defer os.Chdir(old); if !Archive(1) { t.Fatal("no file") } }\n',
    });
    const copy = verify(root);
    expect(copy, JSON.stringify(copy).slice(0, 2000)).toMatchObject({ accepted: false });
    expect(Number(copy.differences)).toBeGreaterThan(0);
    expect(JSON.stringify(copy.examples)).toContain("note-1.txt");
    put(root, "go-port/fs.go", fsGo('\tos.Rename(name, name+".done")\n'));
    const move = verify(root);
    expect(move, JSON.stringify(move).slice(0, 2000)).toMatchObject({ accepted: true, differences: 0 });
  },
  180000,
);
const TYPED = [
  "export interface Point { x: number; y: number }",
  'export type Shape = { kind: "circle"; r: number } | { kind: "square"; side: number };',
  "export enum Side { Left, Right }",
  "export function span([from, to]: [number, number]): number { return from > to ? 0 : to - from; }",
  "export function total(m: Record<string, number>): number { return Object.keys(m).sort().reduce((s, k) => s + m[k]!, 0); }",
  "export function far(p: { from: Point; to: Point }): number { return p.to.x - p.from.x; }",
  "export function xs(ps: readonly Point[]): number[] { return ps.map((p) => p.x); }",
  "export function volume(scale: number, { width = 8, height = 2 } = {}): number { return scale * width * height; }",
  "export function area(s: Shape): number { return s.kind === \"circle\" ? 3 * s.r * s.r : s.side * s.side; }",
  "export function other(s: Side): Side { return s === Side.Left ? Side.Right : Side.Left; }",
  'export function order(ns: number[], by: "asc" | "desc", compare?: (a: number, b: number) => number): number[] { const s = [...ns].sort(compare ?? ((a, b) => a - b)); return by === "asc" ? s : s.reverse(); }',
  "export function when(at: string | Date): string { return typeof at === \"string\" ? at : at.toISOString(); }",
  "export function fee(n: number): number { return n >= 1000 ? 0 : 5; }",
].join("\n");

it("gives every parameter values of its own declared type, and says what no call gives", () => {
  const root = layout({ "package.json": '{"name":"typed","type":"module","exports":"./src/index.ts"}', "src/index.ts": TYPED });
  const report = runPort(root, false);
  dirs.push(String(report.evidence));
  expect(report, JSON.stringify(report).slice(0, 2000)).toMatchObject({ generated: true, enums: ["Side"], leftOut: { order: ["compare"], when: ["at as a Date"] } });
  const cases = JSON.parse(readFileSync(join(String(report.evidence), "cases.json"), "utf8")) as { api: string; args: any[] }[];
  const args = (api: string) => cases.filter((c) => c.api === api).map((c) => c.args);
  const number = (v: unknown) => typeof v === "number";
  const point = (p: any) => number(p.x) && number(p.y) && Object.keys(p).length === 2;
  const every = (api: string, holds: (args: any[]) => boolean) => {
    expect(args(api).length, api).toBeGreaterThan(1);
    expect(args(api).filter((a) => !holds(a)), api).toEqual([]);
  };
  every("span", ([p]) => p.length === 2 && p.every(number));
  every("total", ([m]) => Object.values(m).every(number));
  every("far", ([p]) => point(p.from) && point(p.to));
  every("xs", ([ps]) => ps.every(point));
  every("volume", ([scale, o = {}]) => number(scale) && Object.entries(o).every(([k, v]) => ["width", "height"].includes(k) && number(v)));
  every("area", ([s]) => (s.kind === "circle" ? number(s.r) && !("side" in s) : s.kind === "square" && number(s.side) && !("r" in s)));
  every("other", ([s]) => s === 0 || s === 1);
  every("order", (a) => a.length === 2 && a[0].every(number) && ["asc", "desc"].includes(a[1]));
  every("when", ([at]) => typeof at === "string");
  // Both sides of a limit the source is written with, and equal parts inside a list.
  expect(args("fee").map(([n]) => n)).toEqual(expect.arrayContaining([999, 1000, 1001]));
  expect(args("xs").some(([ps]) => ps.some((p: any) => p.x === p.y))).toBe(true);
});

it("stops at a parameter that only takes what JSON has no form for", () => {
  const root = layout({ "package.json": '{"name":"dates","type":"module","exports":"./src/index.ts"}', "src/index.ts": "export function day(d: Date): number { return d.getUTCDate(); }" });
  const report = runPort(root, false);
  dirs.push(String(report.evidence));
  expect(report).toMatchObject({ accepted: false, step: "source", reason: "day takes d, which JSON has no form for" });
});

const TYPED_GO = (fee: string) =>
  `package port

import "sort"

type Point struct { X float64 \`json:"x"\`; Y float64 \`json:"y"\` }
type Path struct { From Point \`json:"from"\`; To Point \`json:"to"\` }
type Box struct { Width *float64 \`json:"width,omitempty"\`; Height *float64 \`json:"height,omitempty"\` }
type Shape struct { Kind string \`json:"kind"\`; R float64 \`json:"r"\`; Side float64 \`json:"side"\` }
type Side int

const (
	Left Side = iota
	Right
)

func Span(p [2]float64) float64 { if p[0] > p[1] { return 0 }; return p[1] - p[0] }
func Total(m map[string]float64) float64 {
	keys := []string{}
	for k := range m { keys = append(keys, k) }
	sort.Strings(keys)
	s := 0.0
	for _, k := range keys { s += m[k] }
	return s
}
func Far(p Path) float64 { return p.To.X - p.From.X }
func Xs(ps []Point) []float64 { r := []float64{}; for _, p := range ps { r = append(r, p.X) }; return r }
func Volume(scale float64, o *Box) float64 {
	w, h := 8.0, 2.0
	if o != nil && o.Width != nil { w = *o.Width }
	if o != nil && o.Height != nil { h = *o.Height }
	return scale * w * h
}
func Area(s Shape) float64 { if s.Kind == "circle" { return 3 * s.R * s.R }; return s.Side * s.Side }
func Other(s Side) Side { if s == Left { return Right }; return Left }
func Order(ns []float64, by string) []float64 {
	s := append([]float64{}, ns...)
	sort.SliceStable(s, func(i, j int) bool { return s[i] < s[j] })
	if by == "desc" { for i, j := 0, len(s)-1; i < j; i, j = i+1, j-1 { s[i], s[j] = s[j], s[i] } }
	return s
}
func When(at string) string { return at }
func Fee(n float64) float64 { if n ${fee} 1000 { return 0 }; return 5 }
`;

it.skipIf(!hasGo)(
  "accepts a Go port with structs, tuples, enums and options of its own types, and fails the one that is wrong at a limit",
  () => {
    const root = goPackage({ "package.json": '{"name":"typed","type":"module","exports":"./src/index.ts"}', "src/index.ts": TYPED, "go-port/port.go": TYPED_GO(">=") });
    const good = verify(root);
    expect(good, JSON.stringify(good).slice(0, 2000)).toMatchObject({ accepted: true, differences: 0 });
    put(root, "go-port/port.go", TYPED_GO(">"));
    expect(verify(root)).toMatchObject({ accepted: false, differences: 1, examples: [expect.objectContaining({ api: "fee", args: [1000] })] });
  },
  180000,
);

it.skipIf(!hasGo)(
  "compares a test call that casts only when the port has a place for the value",
  () => {
    const root = goPackage({
      "package.json": '{"name":"casts","type":"module","exports":"./src/index.ts"}',
      "src/index.ts": "export function size(v: string | string[]): number { if (v === null || (typeof v !== \"string\" && !Array.isArray(v))) throw new TypeError(\"no text\"); return v.length > 0 ? 1 : 0; }",
      "test/size.test.ts": 'import { size } from "../src/index"; size("a"); size(["b"]); size(null as any); size({} as any);',
      "go-port/port.go": 'package port\n\nimport "errors"\n\nvar ErrType = errors.New("no text")\n\nfunc Size(v any) (float64, error) {\n\tn := 0\n\tswitch x := v.(type) {\n\tcase string:\n\t\tn = len(x)\n\tcase []any:\n\t\tn = len(x)\n\tdefault:\n\t\treturn 0, ErrType\n\t}\n\tif n > 0 {\n\t\treturn 1, nil\n\t}\n\treturn 0, nil\n}\n',
    });
    expect(verify(root)).toMatchObject({ accepted: true, notCompared: {} });
    put(root, "go-port/port.go", 'package port\n\nfunc Size(v any) float64 {\n\tn := 0\n\tswitch x := v.(type) {\n\tcase string:\n\t\tn = len(x)\n\tcase []any:\n\t\tn = len(x)\n\t}\n\tif n > 0 {\n\t\treturn 1\n\t}\n\treturn 0\n}\n');
    expect(verify(root)).toMatchObject({ accepted: false, differences: 2 });
    put(root, "src/index.ts", "export function size(v: string): number { if (typeof v !== \"string\") throw new TypeError(\"no text\"); return v.length > 0 ? 1 : 0; }");
    put(root, "go-port/port.go", "package port\n\nfunc Size(v string) float64 {\n\tif len(v) > 0 {\n\t\treturn 1\n\t}\n\treturn 0\n}\n");
    expect(verify(root)).toMatchObject({ accepted: true, notCompared: { size: 3 } });
  },
  180000,
);
it.skipIf(!hasGo)(
  "takes a panic with an error for a throw, asks for the text the original wrote and not for that of its runtime",
  () => {
    const go = (body: string) => `package port\n\nimport (\n\t"errors"\n\t"strings"\n)\n\nvar ErrRange = errors.New("too many")\nvar errText = errors.New("bad count")\n\nfunc Line(n float64) string {\n${body}\n\treturn strings.Repeat("-", int(n))\n}\n`;
    const root = goPackage({
      "package.json": '{"name":"throws","type":"module","exports":"./src/index.ts"}',
      "src/index.ts": 'export function line(n: number): string { if (n > 40) throw new RangeError("too many"); return "-".repeat(n); }',
      "go-port/port.go": go("\tif n > 40 { panic(ErrRange) }\n\tif n <= -1 { panic(errText) }"),
    });
    const good = verify(root);
    expect(good, JSON.stringify(good).slice(0, 2000)).toMatchObject({ accepted: true, differences: 0 });
    put(root, "go-port/port.go", go("\tif n > 40 { panic(errText) }\n\tif n <= -1 { panic(errText) }"));
    expect(JSON.stringify(verify(root).examples)).toContain("too many");
    put(root, "go-port/port.go", go("\tif n > 40 { panic(ErrRange) }\n\tif n <= -1 { return []string{}[int(-n)] }"));
    expect(JSON.stringify(verify(root).examples)).toContain("index out of range");
  },
  180000,
);
it("writes evidence under the runs directory, not the system temp directory", () => {
  const root = layout({
    "package.json": '{"name":"ev","exports":"./src/index.ts"}',
    "src/index.ts": "export function one(): number { return 1; }",
  });
  const runs = join(temp(), "runs");
  const report = runPort(root, false, 1, undefined, [], runs);
  expect(report, JSON.stringify(report)).toMatchObject({ generated: true });
  expect(String(report.evidence).startsWith(runs)).toBe(true);
});
const serviceTs = [
  'import { createServer } from "node:http";',
  "const args = process.argv.slice(2);",
  'if (args.includes("--help")) { console.log("usage: svc [--help] [--version]"); process.exit(0); }',
  'if (args.includes("--version")) { console.log("svc 1.0.0"); process.exit(0); }',
  'const unknown = args.find((a) => a.startsWith("--"));',
  'if (unknown) { console.error("unknown option " + unknown); process.exit(2); }',
  'if (args.length) { console.error("file not found: " + args[0]); process.exit(1); }',
  "type Handler = () => [number, unknown];",
  "const table = new Map<string, Handler>();",
  'const router = { get(path: string, h: Handler) { table.set("GET " + path, h); } };',
  'router.get("/health", () => [200, { ok: true }]);',
  'router.get("/items/count", () => [200, { count: 2 ** 53, label: "Hà Nội" }]);',
  "const server = createServer((req, res) => {",
  '  const h = table.get(req.method + " " + (req.url ?? ""));',
  '  const [status, body] = h ? h() : [404, { error: "not found" }];',
  '  res.writeHead(status, { "content-type": "application/json" });',
  "  res.end(JSON.stringify(body));",
  "});",
  'server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1");',
].join("\n");
const serviceGo = (count: string, health: string) => `package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strings"
)

func route(method, path string) (int, any) {
	switch method + " " + path {
	case "GET /health":
		return ${health}, map[string]any{"ok": true}
	case "GET /items/count":
		return 200, map[string]any{"count": int64(${count}), "label": "Hà Nội"}
	}
	return 404, map[string]any{"error": "not found"}
}

func main() {
	args := os.Args[1:]
	for _, a := range args {
		if a == "--help" {
			fmt.Println("usage: svc [--help] [--version]")
			os.Exit(0)
		}
	}
	for _, a := range args {
		if a == "--version" {
			fmt.Println("svc 1.0.0")
			os.Exit(0)
		}
	}
	for _, a := range args {
		if strings.HasPrefix(a, "--") {
			fmt.Fprintln(os.Stderr, "unknown option "+a)
			os.Exit(2)
		}
	}
	if len(args) > 0 {
		fmt.Fprintln(os.Stderr, "file not found: "+args[0])
		os.Exit(1)
	}
	port := os.Getenv("PORT")
	if port == "" {
		port = "3000"
	}
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		status, body := route(r.Method, r.URL.RequestURI())
		w.Header().Set("content-type", "application/json")
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(body)
	})
	http.ListenAndServe("127.0.0.1:"+port, nil)
}
`;

it.skipIf(!hasGo)(
  "service workflow: generates HTTP cases from routes and catches a Go service that changes a JSON number and a status code",
  () => {
    const root = goPackage({
      "package.json": '{"name":"svc","version":"1.0.0","type":"module","bin":{"svc":"./dist/server.js"}}',
      "src/server.ts": serviceTs,
      "go-port/cmd/svc/main.go": serviceGo("9007199254740992", "200"),
      "go-port/cmd/svc/main_test.go": 'package main\n\nimport "testing"\n\nfunc TestMissing(t *testing.T) { if s, _ := route("GET", "/nope"); s != 404 { t.Fatal(s) } }\n',
    });
    expect(packagePlan(root)).toMatchObject({ runtime: "http", bins: ["svc"], routes: ["GET /health", "GET /items/count"] });
    const generated = runPort(root, false, 1);
    dirs.push(String(generated.evidence));
    expect(generated, JSON.stringify(generated).slice(0, 2000)).toMatchObject({ generated: true, mode: "http", requests: 3 });
    const good = verify(root);
    expect(good, JSON.stringify(good).slice(0, 3000)).toMatchObject({ accepted: true, differences: 0 });
    put(root, "go-port/cmd/svc/main.go", serviceGo("9007199254740993", "201"));
    const bad = verify(root);
    expect(bad, JSON.stringify(bad).slice(0, 3000)).toMatchObject({ accepted: false, differences: 2 });
    expect(JSON.stringify(bad.examples)).toContain("9007199254740993");
    expect(JSON.stringify(bad.examples)).toContain("201");
  },
  240000,
);
it.skipIf(!hasGo)(
  "compares what a call prints, its kind of error and what it remembers, and leaves out calls that never return",
  () => {
    const source = `export const MAX_USERS = 100;
export class NotFoundError extends Error {
  constructor(id: number) { super(\`user \${id} not found\`); this.name = "NotFoundError"; }
}
let last = 0;
export function nextId(): number { return ++last; }
export function printTotal(n: number): void { console.log(\`total: \${n}\`); }
export function checkAge(age: number): number { if (age < 0) throw new RangeError("age must not be negative"); return age; }
export function find(id: number): string { if (id === 7) return "Ann"; throw new NotFoundError(id); }
export function keys(json: string): number { return Object.keys(JSON.parse(json)).length; }
export function countTo(n: number): number { let i = 0; while (i !== n) { if (i > 1e6) for (;;); i++; } return i; }
export function isUser(name: string): boolean { return name === ["r", "o", "o", "t"].join(""); }
export function area(r: number): number { return Math.PI * r ** 2.5; }
`;
    const port = (more: Partial<Record<"id" | "print" | "age" | "find", string>> = {}) => `package port

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
)

const MaxUsers = 100

type NotFoundError struct{ ID float64 }

func (e *NotFoundError) Error() string { return "user " + number(e.ID) + " not found" }

func number(n float64) string {
	b, err := json.Marshal(n)
	if err != nil {
		return strconv.FormatFloat(n, 'g', -1, 64)
	}
	return string(b)
}

var last float64

func NextID() float64 { ${more.id ?? "last++\n\treturn last"} }

func PrintTotal(n float64) { ${more.print ?? 'fmt.Println("total: " + number(n))'} }

func CheckAge(age float64) (float64, error) {
	if age < 0 {
		return 0, ${more.age ?? 'fmt.Errorf("%w", &RangeError{"age must not be negative"})'}
	}
	return age, nil
}

type RangeError struct{ text string }

func (e *RangeError) Error() string { return e.text }

func Find(id float64) (string, error) {
	if id == 7 {
		return "Ann", nil
	}
	return "", ${more.find ?? "&NotFoundError{id}"}
}

func Keys(text string) (float64, error) {
	var v any
	if err := json.Unmarshal([]byte(text), &v); err != nil {
		return 0, errors.New("bad JSON")
	}
	switch x := v.(type) {
	case nil:
		return 0, errors.New("null has no keys")
	case map[string]any:
		return float64(len(x)), nil
	case []any:
		return float64(len(x)), nil
	case string:
		n := 0
		for _, r := range x {
			n++
			if r > 0xffff {
				n++
			}
		}
		return float64(n), nil
	}
	return 0, nil
}

func CountTo(n float64) float64 { return n }

func IsUser(name string) bool { return name == "root" }

func Area(r float64) float64 { return math.Pi * math.Pow(r, 2.5) }
`;
    const root = goPackage({
      "package.json": '{"name":"kit","type":"module","exports":"./src/index.ts"}',
      "src/index.ts": source,
      "tests/kit.test.ts": 'import { find } from "../src/index.ts";\nfind(7);\n',
      "go-port/kit.go": port(),
    });
    const good = verify(root);
    expect(good, JSON.stringify(good).slice(0, 2500)).toMatchObject({ accepted: true, errors: ["NotFoundError"], approximate: ["area"] });
    expect(good.oneAnswer).toContain("isUser");
    expect(Object.keys(good.endless as object)).toEqual(["countTo"]);
    put(root, "go-port/kit.go", port({ id: "return 1", print: "_ = fmt.Sprint(n)", age: 'errors.New("age must not be negative")', find: 'errors.New("user " + number(id) + " not found")' }));
    const bad = verify(root);
    const wrong = Object.entries(bad.apis as Record<string, { differences: number }>).filter(([, r]) => r.differences > 0).map(([api]) => api);
    expect(wrong.sort(), JSON.stringify(bad).slice(0, 2500)).toEqual(["checkAge", "find", "nextId", "printTotal"]);
  },
  180000,
);
