import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createKitSource } from "../../src/adapters/lang/kit.js";
import { kitOf } from "../../src/adapters/lang/kits.js";
import { isOpen } from "../../src/adapters/lang/learn.js";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource, pythonCommand } from "../../src/adapters/lang/python.js";
import type { SourceAdapter } from "../../src/adapters/types.js";
import type { CanonicalType } from "../../src/engine/types.js";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { run } from "../../src/toolkit-cli.js";
import { removeTemp } from "../../src/temp.js";

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-untyped-"));
  made.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
afterAll(() => made.forEach((dir) => removeTemp(dir)));

/** A type the way a person writes it: {name: str, qty?: int}, [float], map<str, int>, str|null. */
function shown(t: CanonicalType): string {
  if (t.t === "union") return isOpen(t) && t.open === true ? "open" : t.of.map(shown).sort().join("|");
  if (t.t === "list") return t.items === undefined ? `[${shown(t.of)}]` : `(${t.items.map(shown).join(", ")})`;
  if (t.t === "set") return `set<${shown(t.of)}>`;
  if (t.t !== "map") return t.t;
  return t.fields === undefined ? `map<${shown(t.key)}, ${shown(t.value)}>` : `{${t.fields.map((f) => `${f.name}${f.optional === true ? "?" : ""}: ${shown(f.type)}`).join(", ")}}`;
}

interface Language {
  title: string;
  file: string;
  installed: boolean;
  source: () => SourceAdapter;
  code: string;
  /** Function -> its parameters and result. */
  types: Record<string, string>;
}

const PYTHON = `import re


def slug(title, max_length=40):
    return re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")[:max_length]


def invoice(order):
    total = 0
    for line in order["lines"]:
        total += line["price"] * line["qty"]
    if order.get("coupon"):
        total *= 0.9
    return {"id": order["id"], "total": round(total, 2)}


def average(xs):
    return sum(xs) / len(xs) if xs else None


def by_city(people):
    out = {}
    for p in people:
        out.setdefault(p["city"], []).append(p["name"])
    return out


def first_of(person):
    return initial(person["name"])


def initial(text):
    return text.split()[0][0] if text.split() else ""


def area(shape):
    return shape.width * shape.height
`;

const LANGUAGES: Language[] = [
  {
    title: "Python", file: "util.py", code: PYTHON, source: () => createPythonSource(),
    installed: spawnSync(pythonCommand(), ["--version"]).status === 0,
    types: {
      slug: "str, int|undefined -> str",
      invoice: "{lines: [{price: float, qty: float}], coupon?: bool, id: int} -> {id: int, total: float}",
      average: "[float] -> float|null",
      by_city: "[{city: str, name: str}] -> map<str, [str]>",
      first_of: "{name: str} -> str",
    },
  },
  {
    title: "JavaScript", file: "util.js", source: () => new NodeSourceAdapter(), installed: true,
    code: `exports.slug = (title, max) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, max || 40)
exports.invoice = function (order) {
  const total = order.lines.reduce((sum, line) => sum + line.price * line.qty, 0)
  return { id: order.id, total: order.coupon ? total * 0.9 : total }
}
exports.average = (xs) => xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length
exports.byCity = function (people) {
  const out = {}
  people.forEach((p) => { (out[p.city] = out[p.city] || []).push(p.name) })
  return out
}
`,
    types: {
      slug: "str, float|null -> str",
      invoice: "{lines: [{price: float, qty: float}], id: float, coupon?: bool} -> {id: float, total: float}",
      average: "[float] -> float|null",
      byCity: "[{city: str, name: str}] -> map<str, [str]>",
    },
  },
  {
    title: "Ruby", file: "util.rb", source: () => createKitSource(kitOf("ruby")!), installed: spawnSync("ruby", ["--version"]).status === 0,
    code: `module Util
  def self.slug(title, max_length = 40)
    title.downcase.gsub(/[^a-z0-9]+/, '-')[0, max_length]
  end

  def self.invoice(order)
    total = order[:lines].sum { |line| line[:price] * line[:qty] }
    total *= 0.9 if order[:coupon]
    { id: order[:id], total: total.round(2) }
  end

  def self.by_city(people)
    people.each_with_object({}) { |p, out| (out[p[:city]] ||= []) << p[:name] }
  end
end
`,
    types: {
      "Util.slug": "str, int|undefined -> null|str",
      "Util.invoice": "{lines: [{price: float, qty: float}], coupon?: bool, id: int} -> {id: int, total: float}",
      "Util.by_city": "[{city: str, name: str}] -> map<str, [str]>",
    },
  },
  {
    title: "PHP", file: "util.php", source: () => createKitSource(kitOf("php")!), installed: spawnSync("php", ["--version"]).status === 0,
    code: `<?php
function slug($title, $max = 40) { return rtrim(substr(preg_replace('/[^a-z0-9]+/', '-', strtolower($title)), 0, $max), '-'); }
function invoice($order) {
    $total = 0;
    foreach ($order['lines'] as $line) { $total += $line['price'] * $line['qty']; }
    if (!empty($order['coupon'])) { $total *= 0.9; }
    return ['id' => $order['id'], 'total' => round($total, 2)];
}
function prices(array $rows) { return array_sum(array_column($rows, 'price')); }
`,
    types: {
      slug: "str, int|undefined -> str",
      invoice: "{lines: [{price: float, qty: float}], coupon?: bool, id: int} -> {id: int, total: float}",
      prices: "[{price: float}] -> float",
    },
  },
];

for (const l of LANGUAGES) {
  describe.skipIf(!l.installed)(`${l.title} without types`, () => {
    const root = project({ [l.file]: l.code });
    const source = l.source();
    afterAll(() => source.dispose?.());

    it.each(Object.entries(l.types))("finds what %s takes and gives", async (symbol, type) => {
      const s = await source.readSignature(root, { file: l.file, symbol }, undefined, true);
      expect(`${s.params.map((p) => shown(p.type)).join(", ")} -> ${shown(s.returns)}`).toBe(type);
      expect(s.inferred?.length ?? 0).toBeGreaterThan(0);
    });
  });
}

describe.skipIf(!LANGUAGES[0]!.installed)("types that only a call can show", () => {
  const root = project({ "util.py": PYTHON });

  it("stay open until the original may run", async () => {
    const source = createPythonSource();
    const s = await source.readSignature(root, { file: "util.py", symbol: "invoice" });
    expect(shown(s.params[0]!.type)).toBe("open");
    expect(s.inferred ?? []).toEqual([]);
  });

  it("end in a message that says what to declare when no value works", async () => {
    await expect(createPythonSource().readSignature(root, { file: "util.py", symbol: "area" }, undefined, true)).rejects.toThrow(/nothing declares what shape is, and area failed with everything REWA passed\. Declare the types in util\.pyi/);
  });
});

describe.skipIf(!LANGUAGES[0]!.installed)("the gate on a port of untyped Python", () => {
  const PORT = `export function slug(title: string, maxLength = 40): string {
  const s = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return maxLength < 0 ? s.slice(0, Math.max(s.length + maxLength, 0)) : s.slice(0, maxLength);
}
export function byCity(people: { city: string; name: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const p of people) out.set(p.city, [...(out.get(p.city) ?? []), p.name]);
  return out;
}
export function firstOf(person: { name: string }): string {
  return initial(person.name);
}
export function initial(text: string): string {
  const [first] = text.split(/[\\t-\\r\\x1c- \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+/u).filter((w) => w !== "");
  return first === undefined ? "" : String.fromCodePoint(first.codePointAt(0)!);
}
`;
  const CODE = PYTHON.replace(/def invoice[\s\S]*?(?=def by_city)/, "").replace(/def area[\s\S]*/, "");
  const gate = async (port: string): Promise<{ code: number; differ: string[] }> => {
    const root = project({ "src/util.py": CODE, "port/util.ts": port });
    let out = "";
    let ids = 0;
    const code = await run(
      ["gate", "--approve", "--json", "--pair", "python->typescript", "--repo", "src", "--port-dir", "port"],
      { out: (t) => (out += t), err: () => {} }, undefined, () => "0.0.0",
      { context: { cwd: root, runsDir: join(root, "runs"), newRunId: () => `untyped-${++ids}`, registry: () => createDefaultRegistry() } },
    );
    const { units } = JSON.parse(out) as { units: { api: string; verdict: string }[] };
    return { code, differ: units.filter((u) => u.verdict !== "parity").map((u) => u.api).sort() };
  };

  it("passes a right one", { timeout: 120_000 }, async () => {
    const r = await gate(PORT);
    expect(r).toEqual({ code: 0, differ: [] });
  });

  it("names each function that is wrong", { timeout: 120_000 }, async () => {
    const wrong = PORT.replace("s.slice(0, maxLength);", "s.slice(0, maxLength + 1);").replace("[...(out.get(p.city) ?? []), p.name]", "[p.name]").replace("initial(person.name)", "initial(person.name).toUpperCase()");
    const r = await gate(wrong);
    expect(r).toEqual({ code: 1, differ: ["by_city", "first_of", "slug"] });
  });
});
