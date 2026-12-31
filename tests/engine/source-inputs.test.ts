// Inputs made of what a program says (src/engine/source-inputs.ts). Each program
// below comes with ports that are wrong in one place: the generated calls have
// to tell every one of them from the original.
import { describe, expect, it } from "vitest";
import { saidIn } from "../../src/adapters/lang/literals.js";
import { type Canonical, int } from "../../src/engine/canonical.js";
import { planCases } from "../../src/engine/fuzzer.js";
import { Prng } from "../../src/engine/prng.js";
import { documentedBoundaries, documentedLimits, sourceInputs } from "../../src/engine/source-inputs.js";
import type { CanonicalType } from "../../src/engine/types.js";

interface Program { name: string; params: any[]; text: string; right: (...a: any[]) => unknown; wrong: Record<string, (...a: any[]) => unknown> }

const S = { t: "str" }, F = { t: "float" }, B = { t: "bool" };
const obj = (f: Record<string, unknown>) => ({ t: "map", object: true, key: S, value: S, fields: Object.entries(f).map(([name, type]) => ({ name, type })) });
const L = (of: unknown) => ({ t: "list", of });
const maybe = (x: unknown) => ({ t: "union", of: [x, { t: "null" }] });
const plain = (c: any): any => c.t === "list" || c.t === "set" ? c.v.map(plain) : c.t === "map" ? (c.object ? Object.fromEntries(c.v.map(([k, v]: any) => [plain(k), plain(v)])) : new Map(c.v.map(([k, v]: any) => [plain(k), plain(v)]))) : c.t === "float" ? (c.v === "nan" ? NaN : c.v === "inf" ? Infinity : c.v === "-inf" ? -Infinity : Number(c.v)) : c.t === "null" ? null : c.t === "undefined" ? undefined : c.v;

const leap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysIn = (y: number, m: number, isLeap = leap): number => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
const two = (n: number, width = 2): string => String(n).padStart(width, "0");
/** The same day some months later, the last one of a shorter month. */
const addMonths = (isLeap = leap) => (day: string, months: number): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (m === null || Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > daysIn(Number(m[1]), Number(m[2]), isLeap) || !Number.isInteger(months)) return "bad";
  const all = Number(m[1]) * 12 + Number(m[2]) - 1 + months;
  const [y, mo] = [Math.floor(all / 12), (((all % 12) + 12) % 12) + 1];
  return `${two(y, 4)}-${two(mo)}-${two(Math.min(Number(m[3]), daysIn(y, mo, isLeap)))}`;
};
const isoWeek = (yearOf: (thursday: Date, day: Date) => number) => (text: string): string => {
  const day = new Date(`${text.split(".").reverse().join("-")}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || two(day.getUTCDate()) !== text.slice(0, 2)) return "bad";
  const thursday = new Date(day.getTime() + (3 - ((day.getUTCDay() + 6) % 7)) * 864e5);
  return `${yearOf(thursday, day)}-${Math.floor((thursday.getTime() - Date.UTC(thursday.getUTCFullYear(), 0, 1)) / 6048e5) + 1}`;
};
const wrap = (length: (s: string) => number) => (text: string, width: number): string[] => {
  const out: string[] = [];
  for (const word of text.split(" ")) {
    if (out.length > 0 && length(`${out.at(-1)} ${word}`) <= width) out[out.length - 1] += ` ${word}`;
    else out.push(word);
  }
  return out;
};
const inBytes = (s: string): number => Buffer.byteLength(s);
const inCharacters = (s: string): number => [...s].length;
const inUnits = (s: string): number => s.length;
const NT = { t: "union", of: [{ t: "float" }, { t: "str" }] };

const PROGRAMS: Program[] = [
  { name: "addMonths", params: [S, F], text: `const m = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(day); if (m === null) throw`, right: addMonths(), wrong: { century: addMonths((y) => y % 4 === 0), never: addMonths(() => false), always: addMonths((y) => leap(y) || y === 2100) } },
  { name: "isoWeek of 31.01.2024", params: [S], text: `weekOf("31.01.2024")`, right: isoWeek((thursday) => thursday.getUTCFullYear()), wrong: { calendar: isoWeek((_, day) => day.getUTCFullYear()) } },
  { name: "wrap", params: [S, F], text: ``, right: wrap(inCharacters), wrong: { bytes: wrap(inBytes), units: wrap(inUnits) } },
  { name: "preview", params: [S], text: `return text.length > 40 ? text.slice(0, 40) + "..." : text`, right: (s) => (inUnits(s) > 40 ? "cut" : s), wrong: { bytes: (s) => (inBytes(s) > 40 ? "cut" : s), characters: (s) => (inCharacters(s) > 40 ? "cut" : s) } },
  { name: "sameId", params: [NT, NT], text: ``, right: (a, b) => a === b, wrong: { text: (a, b) => String(a) === String(b), number: (a, b) => a === b || Number(a) === b } },
  { name: "discount", params: [S], text: `if (code === "SAVE10") return 10; if (code === "VIP") return 25;`, right: (c) => (c === "SAVE10" ? 10 : c === "VIP" ? 25 : 0), wrong: { novip: (c) => (c === "SAVE10" ? 10 : 0) } },
  { name: "findPrice", params: [L(obj({ name: S, price: F })), S], text: ``, right: (xs, n) => { for (const x of xs) if (x.name === n) return x.price; return null; }, wrong: { zero: (xs, n) => { for (const x of xs) if (x.name === n && x.price) return x.price; return null; }, last: (xs, n) => { let r = null; for (const x of xs) if (x.name === n) r = x.price; return r; } } },
  { name: "stockOf", params: [{ t: "map", key: S, value: F }, S], text: ``, right: (m, n) => { if (!m.has(n)) return "none"; return m.get(n); }, wrong: { zero: (m, n) => m.get(n) || "none" } },
  { name: "seatPrice", params: [S, F], text: `if (plan === "team") return seats >= 50 ? 4 : 6; if (plan === "pro") return 10;`, right: (p, n) => (p === "team" ? (n >= 50 ? 4 : 6) : p === "pro" ? 10 : 0), wrong: { gt: (p, n) => (p === "team" ? (n > 50 ? 4 : 6) : p === "pro" ? 10 : 0) } },
  { name: "ticket", params: [F, S, B], text: `if (age >= 21 && country === "US") ok; if (age >= 18 && age < 26 && student) half`, right: (a, c, l) => (c === "US" ? a >= 21 && l : a >= 18), wrong: { twenty: (a, c, l) => (c === "US" ? a > 21 && l : a >= 18), eighteen: (a, c, l) => (c === "US" ? a >= 21 && l : a > 18), licence: (a, c) => (c === "US" ? a >= 21 : a >= 18) } },
  { name: "shipping", params: [L(obj({ qty: F, price: F }))], text: `return total >= 100 ? 0 : 4.95`, right: (xs) => (xs.reduce((n: number, x: any) => n + x.qty * x.price, 0) >= 100 ? 0 : 4.95), wrong: { gt: (xs) => (xs.reduce((n: number, x: any) => n + x.qty * x.price, 0) > 100 ? 0 : 4.95) } },
  { name: "parsePort", params: [S], text: `if (n > 65535) throw`, right: (s) => { const n = Number(s); return /^\d+$/.test(s) && n <= 65535 ? n : "bad"; }, wrong: { gt: (s) => { const n = Number(s); return /^\d+$/.test(s) && n <= 65536 ? n : "bad"; } } },
  { name: "round2", params: [F], text: `Math.round(v * 100) / 100`, right: (v) => Math.round(v * 100) / 100, wrong: { away: (v) => (Math.sign(v) * Math.round(Math.abs(v * 100))) / 100 } },
  { name: "round2obj", params: [L(obj({ price: F }))], text: `Math.round(v * 100) / 100`, right: (xs) => xs.map((x: any) => Math.round(x.price * 100) / 100), wrong: { away: (xs) => xs.map((x: any) => (Math.sign(x.price) * Math.round(Math.abs(x.price * 100))) / 100) } },
  { name: "parseQuery", params: [S], text: `for (const pair of q.split("&")) { const [k, v = ""] = pair.split("="); }`, right: (q) => Object.fromEntries(q.split("&").filter(Boolean).map((p: string) => { const [k, v = ""] = p.split("="); return [k, v]; })), wrong: { cut: (q) => Object.fromEntries(q.split("&").filter(Boolean).map((p: string) => { const i = p.indexOf("="); return i < 0 ? [p, ""] : [p.slice(0, i), p.slice(i + 1)]; })), first: (q) => { const o: any = {}; for (const p of q.split("&").filter(Boolean)) { const [k, v = ""] = p.split("="); if (!(k in o)) o[k] = v; } return o; } } },
  { name: "compareVersions", params: [S, S], text: `const x = a.split(".").map(Number)`, right: (a, b) => { const [x, y] = [a, b].map((s) => s.split(".").map(Number)); for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return Math.sign(d); } return 0; }, wrong: { text: (a, b) => (a < b ? -1 : a > b ? 1 : 0), short: (a, b) => { const [x, y] = [a, b].map((s) => s.split(".").map(Number)); for (let i = 0; i < Math.min(x.length, y.length); i++) { const d = x[i] - y[i]; if (d) return Math.sign(d); } return x.length - y.length; } } },
  { name: "hexToRgb", params: [S], text: `const m = /^#?([a-f\\d]{2})([a-f\\d]{2})([a-f\\d]{2})$/i.exec(hex)`, right: (h) => { const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h); return m && m.slice(1).map((x) => parseInt(x, 16)); }, wrong: { green: (h) => { const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h); return m && [1, 2, 2].map((i) => parseInt(m[i], 16)); } } },
  { name: "duration", params: [S], text: `const m = /^(\\d+)([smhd])$/.exec(t); return n * { s: 1, m: 60, h: 3600, d: 86400 }[u]`, right: (t) => { const m = /^(\d+)([smhd])$/.exec(t); return m && Number(m[1]) * ({ s: 1, m: 60, h: 3600, d: 86400 } as any)[m[2]]; }, wrong: { day: (t) => { const m = /^(\d+)([smhd])$/.exec(t); return m && Number(m[1]) * ({ s: 1, m: 60, h: 3600, d: 86000 } as any)[m[2]]; } } },
  { name: "cheapest", params: [{ t: "map", key: S, value: F }], text: ``, right: (m) => { let b: any = null; for (const k of [...m.keys()].sort()) if (b === null || m.get(k) < m.get(b)) b = k; return b; }, wrong: { le: (m) => { let b: any = null; for (const k of [...m.keys()].sort()) if (b === null || m.get(k) <= m.get(b)) b = k; return b; } } },
  { name: "collectTags", params: [L(obj({ id: S, tags: L(S) }))], text: ``, right: (xs) => [...new Set(xs.flatMap((x: any) => x.tags))].sort(), wrong: { dup: (xs) => xs.flatMap((x: any) => x.tags).sort(), empty: () => [] } },
  { name: "truncate", params: [S, F], text: `return s.slice(0, n) + "..."`, right: (s, n) => (s.length <= n ? s : s.slice(0, n) + "..."), wrong: { lt: (s, n) => (s.length < n ? s : s.slice(0, n) + "...") } },
  { name: "balanced", params: [S], text: `const pairs = { ")": "(", "]": "[", "}": "{" }`, right: (s) => { const st: string[] = []; const p: any = { ")": "(", "]": "[", "}": "{" }; for (const c of s) { if ("([{".includes(c)) st.push(c); else if (p[c] && st.pop() !== p[c]) return false; } return st.length === 0; }, wrong: { count: (s) => { let n = 0; for (const c of s) { if ("([{".includes(c)) n++; else if (")]}".includes(c) && --n < 0) return false; } return n === 0; } } },
  { name: "bsearch", params: [L(F), F], text: ``, right: (xs, x) => { let [a, b] = [0, xs.length - 1]; while (a <= b) { const m = (a + b) >> 1; if (xs[m] === x) return m; if (xs[m] < x) a = m + 1; else b = m - 1; } return -1; }, wrong: { ends: (xs, x) => { let [a, b] = [0, xs.length - 1]; while (a < b) { const m = (a + b) >> 1; if (xs[m] === x) return m; if (xs[m] < x) a = m + 1; else b = m - 1; } return -1; } } },
  { name: "users", params: [L(obj({ name: S, email: S })), S], text: ``, right: (us, q) => us.filter((u: any) => u.name.toLowerCase() === q.toLowerCase()).length, wrong: { exact: (us, q) => us.filter((u: any) => u.name === q).length } },
  { name: "optional", params: [obj({ title: S, limit: maybe(F), nested: obj({ on: B, mode: { t: "str", values: ["a", "b"] } }) })], text: `limit ?? 20`, right: (o) => (o.nested.on && o.nested.mode === "b" ? (o.limit ?? 20) : -1), wrong: { falsy: (o) => (o.nested.on && o.nested.mode === "b" ? o.limit || 20 : -1) } },
  { name: "commands", params: [S], text: `if (line === "clear") return; const [name, key, value] = line.split(" "); switch (name) { case "set": case "get": case "delete": }`, right: (l) => { if (l === "clear") return "all gone"; const [n, k, v] = l.split(" "); return n === "set" ? { k, v } : n === "get" ? k : n === "delete" ? [k] : null; }, wrong: { noclear: (l) => { const [n, k, v] = l.split(" "); return n === "set" ? { k, v } : n === "get" ? k : n === "delete" ? [k] : null; }, value: (l) => { if (l === "clear") return "all gone"; const [n, k, ...v] = l.split(" "); return n === "set" ? { k, v: v.length ? v.join(" ") : undefined } : n === "get" ? k : n === "delete" ? [k] : null; } } },
];

const text = (v: unknown): string => JSON.stringify(v, (_, x) => (typeof x === "number" && !Number.isFinite(x) ? String(x) : Object.is(x, -0) ? "-0" : x)) ?? "undefined";
const run = (f: (...a: any[]) => unknown, args: readonly Canonical[]): string => {
  try {
    return text(f(...args.map(plain)));
  } catch {
    return "throws";
  }
};
const casesOf = (params: CanonicalType[], source: string, seed = 1) => {
  const said = saidIn(source);
  return planCases({ unit: { file: "a", symbol: "f" }, params: params.map((type, i) => ({ name: `p${i}`, type })), returns: { t: "str" } }, { seed, caseBudget: 200, dictionary: { params: [], strings: said.strings, numbers: said.numbers, near: said } }).cases;
};

describe("inputs from what a program says", () => {
  it.each(PROGRAMS.map((p) => [p.name, p] as const))("tell every wrong port of %s from the original", (_, p) => {
    for (const seed of [1, 2, 3]) {
      const cases = casesOf(p.params, p.text, seed);
      const missed = Object.entries(p.wrong).filter(([, wrong]) => cases.every((c) => run(p.right, c.args) === run(wrong, c.args))).map(([name]) => `${name} (seed ${seed})`);
      expect(missed).toEqual([]);
    }
  });

  it("put values in a list that every way of sorting puts in another order", () => {
    const lists = casesOf([L(S) as CanonicalType], "").map((c) => plain(c.args[0]) as string[]);
    const units = (xs: string[]) => [...xs].sort();
    const points = (xs: string[]) => [...xs].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    const letters = (xs: string[]) => [...xs].sort((a, b) => a.localeCompare(b, "en"));
    for (const other of [points, letters]) expect(lists.some((xs) => text(units(xs)) !== text(other(xs)))).toBe(true);
    const numbers = casesOf([L(F) as CanonicalType], "").map((c) => plain(c.args[0]) as number[]).filter((xs) => xs.every(Number.isFinite));
    expect(numbers.some((xs) => text([...xs].sort()) !== text([...xs].sort((a, b) => a - b)))).toBe(true);
    const keyed = casesOf([{ t: "map", key: { t: "str" }, value: { t: "float" }, object: true }], "").map((c) => Object.keys(plain(c.args[0]) as object));
    expect(keyed.some((keys) => text(units(keys)) !== text(points(keys)))).toBe(true);
  });

  it("keep the properties of an object in the order of its declaration", () => {
    const keys = casesOf([obj({ page: F, sort: S, on: B }) as CanonicalType], `"page"; 10`).map((c) => Object.keys(plain(c.args[0]) as object).join());
    expect([...new Set(keys)]).toEqual(["page,sort,on"]);
  });

  it("never write a decimal zero with a sign", () => {
    const values = casesOf([{ t: "list", of: { t: "decimal" } }], "0.5").flatMap((c) => plain(c.args[0]) as string[]);
    expect(values.filter((v) => /^-[0.]+$/.test(v))).toEqual([]);
  });

  it("reads limits stated in documentation and gives their neighbours", () => {
    expect(documentedLimits("Count must be between 1 and 50.")).toEqual([1, 50]);
    expect(documentedLimits("at most 100 items, max 100")).toEqual([100]);
    expect(documentedLimits("up to 50; minimum 2; must be <= 100")).toEqual([2, 50, 100]);
    expect(documentedLimits("range 1..10 and 1 to 50")).toEqual([1, 10, 50]);
    expect(documentedLimits("at least 3, no more than 25, max length is 32")).toEqual([3, 25, 32]);
    expect(documentedLimits("must be > 0 and must be less than 10")).toEqual([0, 10]);
    expect(documentedLimits("from 4 to 8, minimum of 6")).toEqual([4, 6, 8]);
    expect(documentedLimits("Version 2 of the tool uses 4 workers.")).toEqual([]);
    expect(documentedBoundaries("between 1 and 50")).toEqual([0, 1, 2, 49, 50, 51]);
    expect(documentedBoundaries("max 100")).toEqual([99, 100, 101]);
    expect(documentedBoundaries("at most 10.5")).toEqual([10.4, 10.5, 10.6]);
  });

  it("puts documented limit boundaries among the source inputs of a unit", () => {
    const said = saidIn('"""Count must be between 1 and 50."""');
    const root = new Prng(1);
    const rows = sourceInputs(
      [{ name: "n", type: { t: "int" } }],
      { params: [], strings: said.strings, numbers: said.numbers, near: said },
      20,
      root,
      (n) => root.derive(n),
      () => int(0),
    );
    const values = rows.filter((r) => r.param === 0).map((r) => (r.args[0] as { v: string }).v);
    for (const v of ["0", "1", "2", "49", "50", "51"]) expect(values).toContain(v);
  });
});
