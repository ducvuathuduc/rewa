// What `plan` tells before a port is written: which functions need an error result, and functions of mixed types.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../src/adapters/index.js";
import { portBrief, reachedFrom } from "../src/port-project/brief.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "rewa-plan-"));
  dirs.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe("port brief", () => {
  const root = (): string =>
    repo({
      "package.json": JSON.stringify({ name: "versions", main: "src/index.ts" }),
      "src/index.ts": "export { compare } from './compare';\nexport { size } from './size';\nexport { ms } from './ms';\n",
      "src/compare.ts": "import { read } from './util/read';\n\nexport const compare = (a: string, b: string): number => {\n  const [x, y] = [read(a), read(b)];\n  return x - y;\n};\n",
      "src/util/read.ts": "export function read(v: string): number {\n  if (v === '') throw new TypeError('empty');\n  return Math.round(Number(v));\n}\n",
      "src/size.ts": "export function size(v: string): number {\n  return v.length;\n}\n",
      "src/ms.ts": "export function ms(value: string, long?: boolean): number;\nexport function ms(value: number, long?: boolean): string;\nexport function ms(value: string | number, long?: boolean): number | string {\n  return typeof value === 'string' ? value.length : String(value) + (long ? ' ms' : 'ms');\n}\n",
    });

  it("asks for an error result when a helper in another file throws", async () => {
    const registry = createDefaultRegistry();
    const brief = await portBrief(registry.get("typescript->go"), root());
    const port = (name: string): string | undefined => brief.units.find((u) => u.unit.endsWith(`#${name}`))?.port;
    expect(port("compare")).toBe("func Compare(a string, b string) (float64, error)");
    expect(port("size")).toBe("func Size(v string) float64");
    expect(port("ms")).toBe("func Ms(value any, long *bool) any");
    expect(brief.rules.join("\n")).toContain("Math.round(-2.5)");
    registry.disposeAll();
  });

  it("declares every function in the words of the port's language", async () => {
    const source = repo({
      "package.json": JSON.stringify({ name: "sizes", main: "src/index.ts" }),
      "src/index.ts": [
        'export interface Size { width: number; height: number; unit?: "px" | "em" }',
        "export function area({ width, height }: Size): number { return width * height; }",
        'export function sort(type: "asc" | "desc", match: string[]): string[] { return type === "asc" ? match : [...match].reverse(); }',
        "",
      ].join("\n"),
    });
    const registry = createDefaultRegistry();
    const declared = async (to: string): Promise<string> => (await portBrief(registry.get(`typescript->${to}`), source)).units.map((u) => u.port).join("\n");
    // A destructured parameter gets the name of its type, a reserved word another spelling, an object a type of its own.
    expect(await declared("go")).toBe(
      'type Size struct { Width float64 `json:"width"`; Height float64 `json:"height"`; Unit *string `json:"unit,omitempty"` }\nfunc Area(size Size) float64\nfunc Sort(type_ string, match []string) []string',
    );
    expect(await declared("rust")).toBe(
      "pub struct Size { pub width: f64, pub height: f64, pub unit: Option<String> }\npub fn area(size: &Size) -> f64\npub fn sort(r#type: &str, r#match: &[String]) -> Vec<String>",
    );
    expect(await declared("python")).toBe("class Size(TypedDict): width: float; height: float; unit: NotRequired[str]\ndef area(size: Size) -> float:\ndef sort(type: str, match: list[str]) -> list[str]:");
    expect(await declared("java")).toContain("public record Size(double width, double height, String /* or null */ unit) {}\npublic static double area(Size size)");
    expect(await declared("csharp")).toContain("public record Size(double Width, double Height, string? Unit);\npublic static double Area(Size size)");
    expect(await declared("kotlin")).toContain("data class Size(val width: Double, val height: Double, val unit: String? = null)\nfun area(size: Size): Double");
    expect(await declared("dart")).toContain("double area(Size size)");
    expect(await declared("cpp")).toContain("std::optional<std::string> unit; };\ndouble area(const Size& size)");
    expect(await declared("php")).toContain("function area(array $size): float");
    expect(await declared("ruby")).toContain("def area(size)");
    registry.disposeAll();
  });

  it("prints the values of a literal type for a port that can declare them", async () => {
    const source = repo({ "steps.py": 'from typing import Literal\n\ndef step(way: Literal["up", "down"], n: int) -> int:\n    return n + 1 if way == "up" else n - 1\n' });
    const registry = createDefaultRegistry();
    const brief = await portBrief(registry.get("python->typescript"), source);
    expect(brief.units.map((u) => u.port)).toEqual(['export function step(way: "up" | "down", n: bigint): bigint']);
    registry.disposeAll();
  });

  it("follows calls through every file once, also when functions call each other", () => {
    const files = ["function a() {\n  b();\n}\n", "function b() {\n  a();\n  c(1);\n}\nfunction c(n) {\n  return n;\n}\nfunction d() {\n  throw 1;\n}\n"];
    expect(reachedFrom(files, "a").join("\n")).not.toContain("throw");
    expect(reachedFrom(files, "a")).toHaveLength(3);
    expect(reachedFrom(files, "x.d").join("\n")).toContain("throw");
    expect(reachedFrom(files, "missing")).toEqual([]);
  });
});
