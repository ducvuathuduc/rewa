// How TypeScript types are read, and the values that are made for them.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SignatureCache } from "../../src/adapters/lang/node.js";
import { goStyle, originalSignature, rustStyle } from "../../src/adapters/pairs/style.js";
import type { Canonical } from "../../src/engine/canonical.js";
import { planCases } from "../../src/engine/fuzzer.js";

const SOURCE = `export interface TreeNode { value: number; children: TreeNode[] }
export function sumTree(node: TreeNode): number { return node.children.reduce((s, c) => s + sumTree(c), node.value); }
export interface Tree { left?: Tree; right?: Tree; key: string }
export function depth(t: Tree | null): number { return t === null ? 0 : 1 + Math.max(depth(t.left ?? null), depth(t.right ?? null)); }
export function pixels(size: \`\${number}px\`): number { return parseFloat(size); }
export function route(path: \`/\${"users" | "posts"}/\${number}\` | "/"): string { return path; }
export function merge<T extends object>(base: T, extra: Partial<T>): T { return { ...base, ...extra }; }
export function pluck<T, K extends keyof T>(items: T[], key: K): T[K][] { return items.map((i) => i[key]); }
export function labelOf(labels: Record<number, string>, id: number): string { return labels[id] ?? "none"; }
type Expr = { kind: "num"; value: number } | { kind: "add"; left: Expr; right: Expr } | { kind: "neg"; of: Expr };
export function evaluate(e: Expr): number { return e.kind === "num" ? e.value : e.kind === "neg" ? -evaluate(e.of) : evaluate(e.left) + evaluate(e.right); }
export const MAX_USERS = 3;
export function find_user(id: number): string { return String(id); }
`;
const dir = mkdtempSync(join(tmpdir(), "rewa-forms-"));
const file = join(dir, "a.ts");
writeFileSync(file, SOURCE);
const cache = new SignatureCache();
afterAll(() => {
  cache.clear();
  rmSync(dir, { recursive: true, force: true });
});

const read = (symbol: string) => cache.read(file, { file: "a.ts", symbol });
const plain = (c: Canonical): any => (c.t === "list" ? c.v.map(plain) : c.t === "map" ? Object.fromEntries(c.v.map(([k, v]) => [plain(k), plain(v)])) : c.t === "float" ? Number(c.v) : c.t === "null" || c.t === "undefined" ? null : c.v);
const firstArguments = (symbol: string) => planCases(read(symbol), { seed: 1, caseBudget: 80 }).cases.map((c) => plain(c.args[0]!));

describe("types of TypeScript", () => {
  it("follow a type that holds itself, and name it once in the plan", () => {
    expect(originalSignature("typescript", read("sumTree"))).toBe("sumTree(node: TreeNode): number");
    expect(goStyle.signatures()(read("sumTree"), false)).toContain("func SumTree(node TreeNode) float64");
    const deep = (n: { children?: unknown[] }): number => 1 + Math.max(0, ...(n.children ?? []).map((c) => deep(c as { children?: unknown[] })));
    expect(Math.max(...firstArguments("sumTree").map(deep))).toBeGreaterThan(2);
    // A Rust struct cannot hold itself without a box.
    expect(rustStyle.signatures()(read("depth"), false)).toMatch(/Option<Box<Tree>>/);
  });

  it("know which member of a union that holds itself a value belongs to", () => {
    const kinds = new Set(firstArguments("evaluate").map((e) => e.kind));
    expect([...kinds].sort()).toEqual(["add", "neg", "num"]);
    for (const e of firstArguments("evaluate")) expect(Object.keys(e).sort()).toEqual({ num: ["kind", "value"], add: ["kind", "left", "right"], neg: ["kind", "of"] }[e.kind as "num"]);
  });

  it("give a text with a shape only texts of that shape", () => {
    expect(firstArguments("pixels").filter((s) => !/^-?[\d.e+-]+px$/.test(s))).toEqual([]);
    expect(firstArguments("route").filter((s) => s !== "/" && !/^\/(?:users|posts)\/-?[\d.e+-]+$/.test(s))).toEqual([]);
  });

  it("give number keys to a Record<number, …>, and real keys to keyof", () => {
    const keys = firstArguments("labelOf").flatMap((o) => Object.keys(o));
    expect(keys.length).toBeGreaterThan(20);
    expect(keys.filter((k) => !/^\d+$/.test(k))).toEqual([]);
    expect(firstArguments("merge").some((o) => Object.keys(o).length > 1)).toBe(true);
    expect(firstArguments("pluck").some((items) => Array.isArray(items) && items.length > 1)).toBe(true);
  });

  it("get the names that Go gives public things", () => {
    expect(goStyle.signatures()(read("find_user"), false)).toContain("func FindUser(");
  });
});
