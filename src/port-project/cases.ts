import type * as ts from "typescript";
import { compiler } from "../compiler.js";
import { testCalls } from "../adapters/lang/test-rows.js";
import { caseLetters, numberLiterals, stringLiterals } from "../adapters/lang/literals.js";
import { cannotHold } from "../adapters/limits.js";
import type { Said } from "../adapters/lang/near.js";
import { conforms } from "../adapters/pairs/shared.js";
import type { InputDictionary } from "../adapters/types.js";
import { type Canonical, bool, float, list, nul, object, parseFloatText, str } from "../engine/canonical.js";
import { planCases } from "../engine/fuzzer.js";
import { documentedBoundaries } from "../engine/source-inputs.js";
import type { CanonicalType } from "../engine/types.js";
import type { Binding, Param, Sources } from "./analyze.js";
export type Data =
  string | number | boolean | null | Data[] | { [name: string]: Data };
export type Probe = { args: Data[]; origin: string };
function literal(n: ts.Expression, vars: Map<string, Data>): Data | undefined {
  const ts = compiler();
  if (ts.isStringLiteralLike(n)) return n.text;
  if (ts.isNumericLiteral(n)) return Number(n.text);
  if (
    ts.isPrefixUnaryExpression(n) &&
    n.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(n.operand)
  )
    return -Number(n.operand.text);
  if (ts.isIdentifier(n)) return vars.get(n.text);
  if (
    ts.isTaggedTemplateExpression(n) &&
    n.tag.getText() === "String.raw" &&
    ts.isNoSubstitutionTemplateLiteral(n.template)
  )
    return n.template.rawText;
  if (ts.isAsExpression(n) || ts.isParenthesizedExpression(n))
    return literal(n.expression, vars);
  if (n.kind === ts.SyntaxKind.NullKeyword) return null;
  if (
    n.kind === ts.SyntaxKind.TrueKeyword ||
    n.kind === ts.SyntaxKind.FalseKeyword
  )
    return n.kind === ts.SyntaxKind.TrueKeyword;
  if (ts.isArrayLiteralExpression(n)) {
    const arr = n.elements.map((x) => literal(x, vars));
    return arr.every((x) => x !== undefined) ? arr : undefined;
  }
  if (ts.isObjectLiteralExpression(n)) {
    const obj: Record<string, Data> = Object.create(null);
    for (const prop of n.properties) {
      if (
        !ts.isPropertyAssignment(prop) ||
        !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
      )
        return;
      const v = literal(prop.initializer, vars);
      if (v === undefined) return;
      obj[prop.name.text] = v;
    }
    return obj;
  }
}

// Harvest arguments without evaluating test code, assertions or configuration.
export function mine(files: Sources) {
  const ts = compiler();
  const calls = new Map<string, Data[][]>(),
    strings = new Set<string>();
  for (const [name, text] of files) {
    if (
      !/(^|\/)(__tests__|tests?|specs?)\/|\.(test|spec)\.[cm]?tsx?$/.test(name)
    )
      continue;
    const source = ts.createSourceFile(
        name,
        text,
        ts.ScriptTarget.Latest,
        true,
      ),
      vars = new Map<string, Data>(),
      aliases = new Map<string, string>();
    const tables = new Map<string, ts.ArrayLiteralExpression>();
    function visit(node: ts.Node) {
      if (ts.isImportSpecifier(node))
        aliases.set(node.name.text, node.propertyName?.text ?? node.name.text);
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer
      ) {
        if (ts.isArrayLiteralExpression(node.initializer))
          tables.set(node.name.text, node.initializer);
        const value = literal(node.initializer, vars);
        if (value !== undefined) vars.set(node.name.text, value);
      }
      if (
        ts.isForOfStatement(node) &&
        ts.isVariableDeclarationList(node.initializer)
      ) {
        const variable = node.initializer.declarations[0]?.name;
        const table = ts.isArrayLiteralExpression(node.expression)
          ? node.expression
          : ts.isIdentifier(node.expression)
            ? tables.get(node.expression.text)
            : undefined;
        if (table && variable && ts.isIdentifier(variable)) {
          const collect = (expr: ts.Node) => {
            if (
              ts.isCallExpression(expr) &&
              ts.isIdentifier(expr.expression) &&
              aliases.has(expr.expression.text)
            ) {
              const key = aliases.get(expr.expression.text)!;
              const rows = calls.get(key) ?? [];
              for (const item of table.elements.slice(0, 200)) {
                const args = expr.arguments.map((arg) => {
                  if (ts.isIdentifier(arg) && arg.text === variable.text)
                    return literal(item, vars);
                  if (
                    ts.isPropertyAccessExpression(arg) &&
                    ts.isIdentifier(arg.expression) &&
                    arg.expression.text === variable.text &&
                    ts.isObjectLiteralExpression(item)
                  ) {
                    const prop = item.properties.find(
                      (p) =>
                        ts.isPropertyAssignment(p) &&
                        p.name.getText(source) === arg.name.text,
                    );
                    return prop && ts.isPropertyAssignment(prop)
                      ? literal(prop.initializer, vars)
                      : undefined;
                  }
                  return literal(arg, vars);
                });
                if (args.every((a) => a !== undefined) && rows.length < 200)
                  rows.push(args);
              }
              calls.set(key, rows);
            }
            ts.forEachChild(expr, collect);
          };
          collect(node.statement);
        }
      }
      if (ts.isCallExpression(node)) {
        // Table-driven test helpers often receive a public function followed
        // by { input: expected } or [[...args, expected], ...]. Only infer
        // input candidates. The expected side always comes from execution.
        node.arguments.forEach((arg, i) => {
          const table = node.arguments[i + 1];
          if (!table || !ts.isIdentifier(arg) || !aliases.has(arg.text)) return;
          const key = aliases.get(arg.text)!;
          const rows = calls.get(key) ?? [];
          if (ts.isObjectLiteralExpression(table)) {
            for (const field of table.properties) {
              if (
                rows.length < 200 &&
                ts.isPropertyAssignment(field) &&
                ts.isStringLiteral(field.name)
              )
                rows.push([field.name.text]);
            }
          } else if (ts.isArrayLiteralExpression(table)) {
            for (const item of table.elements) {
              if (
                !ts.isArrayLiteralExpression(item) ||
                item.elements.length < 2
              )
                continue;
              const args = item.elements
                .slice(0, -1)
                .map((a) => literal(a, vars));
              if (rows.length < 200 && args.every((a) => a !== undefined))
                rows.push(args);
            }
          }
          if (rows.length) calls.set(key, rows);
        });
        const fn = ts.isIdentifier(node.expression)
          ? node.expression.text
          : ts.isPropertyAccessExpression(node.expression)
            ? node.expression.name.text
            : undefined;
        if (fn) {
          const args = node.arguments.map((a) => literal(a, vars));
          const key = aliases.get(fn) ?? fn;
          if (
            args.every((x) => x !== undefined) &&
            JSON.stringify(args).length < 4096
          ) {
            const rows = calls.get(key) ?? [];
            if (rows.length < 200) rows.push(args);
            calls.set(key, rows);
          }
        }
      }
      if (
        ts.isStringLiteralLike(node) &&
        node.text.length <= 64 &&
        strings.size < 500
      )
        strings.add(node.text);
      ts.forEachChild(node, visit);
    }
    visit(source);
    // Tables read by a callback or a local helper: rows.forEach(([a, b]) => f(a, b)).
    for (const call of testCalls(source, (callee) => ts.isIdentifier(callee) && aliases.has(callee.text))) {
      const key = aliases.get((call.callee as ts.Identifier).text)!;
      const rows = calls.get(key) ?? [];
      const seen = new Set(rows.map((row) => JSON.stringify(row)));
      for (const row of call.rows) {
        const args = row.map((a) => literal(a, vars));
        const text = JSON.stringify(args);
        if (rows.length >= 400 || seen.has(text) || text.length >= 4096 || !args.every((a) => a !== undefined)) continue;
        seen.add(text);
        rows.push(args);
      }
      if (rows.length) calls.set(key, rows);
    }
  }
  return { calls, strings: [...strings], files };
}

/** Letters of both cases and digits around every ASCII sign: what a port splits, keeps, joins or escapes differently shows in one call. */
const SIGNS = "aB1 c,D;e:F.g/H\\i-J_k|l&m=n+o*p?q!r(s)t[u]v{w}x<y>z\"A'B`C~D^E%F$G#H@I";

function domain(p: Param, words: string[], extra: readonly number[] = []): Data[] {
  if (p.literals) return p.literals;
  const ty = p.type.replace(/\s/g, "");
  if (p.fields?.length) {
    const members = p.fields.map((f) => ({
      ...f,
      domain: domain({ ...f, rest: false, properties: [] }, words, extra),
    }));
    const required = members.filter((f) => !f.optional);
    const base = Object.fromEntries(required.map((f) => [f.name, f.domain[0]]));
    return [
      base,
      ...Array.from({ length: 5 }, (_, i) =>
        Object.fromEntries(
          members.map((f) => [f.name, f.domain[i % f.domain.length]]),
        ),
      ),
      ...members
        .slice(0, 10)
        .map((f) => ({ ...base, [f.name]: f.domain[1] ?? f.domain[0] })),
    ];
  }
  if (ty === "any")
    return [...words, ...extra, 0, 1, -1, true, false, null, [], {}, ["x"], { value: 1 }];
  if (p.rest)
    return domain({ ...p, rest: false, type: ty.replace(/\[\]$/, "") }, words, extra);
  if (ty.includes("|"))
    return ty
      .split("|")
      .flatMap((t) =>
        t === "undefined" ? [] : domain({ ...p, type: t }, words, extra),
      );
  if (/^['"]/.test(ty)) return [ty.slice(1, -1)];
  if (ty.endsWith("[]") || ty.startsWith("Array<")) {
    const values = domain(
      { ...p, type: ty.endsWith("[]") ? ty.slice(0, -2) : ty.slice(6, -1) },
      words,
      extra,
    );
    return [
      [],
      [values[0]],
      [values[1] ?? values[0], values[0]],
      values.slice(2, 6),
      // A repeat that is not a neighbour, and a list long enough for an unstable sort to show (more than 12 in Go).
      [values[1] ?? values[0], values[2] ?? values[0], values[1] ?? values[0]],
      Array.from({ length: 24 }, (_, i) => values[(i * 7) % Math.min(values.length, 12)]),
      // Signs, as in a list of characters to keep or of separators.
      ...(typeof values[0] === "string" && !p.literals ? [["-", "_"], ["$", "@"]] : []),
    ];
  }
  if (ty === "null") return [null];
  if (ty === "number")
    return [
      0, 1, -1, 2, 10, 0.5, -2.75, 255, 65536, 1e6, -0.5, -2.5, 1.5, 2.675,
      1.005, 0.1, 1e-7, 1e21, 123456789.125, 2147483648, 4294967295,
      9007199254740991, ...extra,
    ];
  if (ty === "boolean") return [false, true];
  const keys = p.properties.filter(
    (k) =>
      !(k in String.prototype) && !(k in Array.prototype) && k !== "length",
  );
  if (
    ty.startsWith("Record<") ||
    ty === "object" ||
    ty.startsWith("{") ||
    (ty === "unknown" && keys.length)
  ) {
    const values: Data[] = [
      {},
      { a: "x", b: "y" },
      { "a/b": "long", a: "short" },
    ];
    if (keys.length)
      values.push(
        Object.fromEntries(keys.map((k, i) => [k, words[i + 1] ?? "x"])),
        ...keys.slice(0, 8).map((k) => ({ [k]: "value" })),
      );
    return values;
  }
  return words;
}

/** A value of the engine as plain JSON; undefined when it has no such form: NaN, -0, a missing value. */
function plain(c: Canonical): Data | undefined {
  switch (c.t) {
    case "null":
      return null;
    case "bool":
    case "str":
      return c.v;
    case "float": {
      const n = parseFloatText(c.v);
      return n !== undefined && Number.isFinite(n) && !Object.is(n, -0) ? n : undefined;
    }
    case "list": {
      const items = c.v.map(plain);
      return items.includes(undefined) ? undefined : (items as Data[]);
    }
    case "map": {
      const entries = c.v.map(([k, v]) => [k.t === "str" ? k.v : "", plain(v)] as const);
      return entries.some(([, v]) => v === undefined) ? undefined : (Object.fromEntries(entries) as Data);
    }
    default:
      return undefined;
  }
}

/** Random calls for a function whose types are known, next to those for the edges of every type. */
const RANDOM_CALLS = 60;

/** The calls the per-function gate makes for these types, as far as JSON can write them; the random ones come last. */
function typedCalls(params: Param[], dictionary: InputDictionary, seed: number): Data[][] {
  const missing: CanonicalType = { t: "undefined" };
  const types = params.flatMap((p): CanonicalType[] => {
    const maybe: CanonicalType = { t: "union", of: [...(p.form!.t === "union" ? p.form!.of : [p.form!]), missing] };
    return p.rest ? [maybe, maybe, maybe] : [p.optional ? maybe : p.form!];
  });
  const signature = { unit: { file: "", symbol: "" }, params: types.map((type, i) => ({ name: `arg${i}`, type })), returns: missing };
  const { planned } = planCases(signature, { seed, caseBudget: RANDOM_CALLS, dictionary, cannotHold: cannotHold("typescript->go") });
  const calls = [...planned.filter((c) => c.kind !== "random"), ...planned.filter((c) => c.kind === "random")];
  return calls.flatMap(({ case: { args } }) => {
    let count = args.length;
    while (count > 0 && args[count - 1].t === "undefined") count--;
    const given = args.slice(0, count).map(plain);
    return given.includes(undefined) || JSON.stringify(given).length >= 4096 ? [] : [given as Data[]];
  });
}

/** Plain JSON as the engine writes values. */
const canonical = (v: Data): Canonical =>
  v === null ? nul
    : typeof v === "string" ? str(v)
      : typeof v === "number" ? float(v)
        : typeof v === "boolean" ? bool(v)
          : Array.isArray(v) ? list(v.map(canonical))
            : object(Object.entries(v).map(([k, x]) => [k, canonical(x)]));

/**
 * False when a value cannot be passed to a parameter of its declared type.
 * Suites cast (`validate(null as any)`) to test JavaScript callers; a Go
 * parameter typed `string` has no way to receive that value.
 */
function fits(p: Param | undefined, v: Data): boolean {
  if (!p) return true;
  if (p.form) return conforms(canonical(v), p.form);
  if (p.literals) return p.literals.some((x) => typeof x === typeof v);
  if (p.base) return typeof v === p.base;
  const ty = p.type.replace(/\s/g, "");
  if (p.rest) return fits({ ...p, rest: false, type: ty.replace(/\[\]$/, "") }, v);
  if (ty === "string" || ty === "number" || ty === "boolean") return typeof v === ty;
  if (/^(string|number|boolean)\[\]$/.test(ty))
    return Array.isArray(v) && v.every((x) => typeof x === ty.slice(0, -2));
  return true;
}
/** Origin of a test call that casts, such as `parse(null as any)`. */
export const UNTYPED = "test-untyped";
const fitsAll = (params: Param[] | undefined, args: Data[]) =>
  args.every((v, i) => fits(params?.[i] ?? (params?.at(-1)?.rest ? params.at(-1) : undefined), v));

/** Test calls that pass a value outside the declared types: compared only when the port has a place for the value. */
export function outsideTypes(b: Binding, corpus: ReturnType<typeof mine>): Data[][] {
  return (corpus.calls.get(b.symbol) ?? []).filter((args) => !fitsAll(b.params, args));
}

export function probes(
  b: Binding,
  arity: number,
  corpus: ReturnType<typeof mine>,
  seed: number,
  /** What the function says itself: the values it looks for. */
  near?: Said,
): Probe[] {
  let state = seed >>> 0;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0);
  const alphabet = Array.from("abXYZ019._-: /\\@#*?é中🙂");
  const words = [
    "",
    "a",
    "abc",
    " ",
    "\n",
    "a b",
    "0",
    "ABC",
    "é",
    "e\u0301",
    "中文🙂",
    ".",
    "..",
    "/",
    "a/b",
    "a\\b",
    "a.b",
    "../x",
    "/a//b/",
    "C:\\a\\b",
    "*",
    "**/*",
    "a?",
    "a\nb",
    "a\u0000b",
    "a".repeat(100),
    // Numbers in the notations languages read differently, and text that only looks like a number.
    "1", "-1", "+5", "-0", "1.5", ".5", "1.0", "1.2.3", "1e3", "0x10", "1_000",
    " 12 ", "\u00a012", "12px", "Infinity", "inf", "NaN", "true", "null",
    // Words, names and a letter whose upper case is two letters.
    "Hello, World", "fooBar", "foo_bar-baz", "HTTPServer", "Stra\u00dfe",
    SIGNS,
  ];
  if (corpus.strings.length)
    for (let i = 0; i < 16; i++)
      words.push(corpus.strings[next() % corpus.strings.length]);
  for (let i = 0; i < 24; i++)
    words.push(
      Array.from(
        { length: 1 + (next() % 18) },
        () => alphabet[next() % alphabet.length],
      ).join(""),
    );
  const params: Param[] =
    b.params ??
    Array.from({ length: arity }, (_, i) => ({
      name: "arg" + i,
      type: "unknown",
      optional: false,
      rest: false,
      properties: [],
    }));
  const rows = new Map<string, Probe>();
  const add = (args: Data[], origin: string) => {
    const key = JSON.stringify(args);
    if (!rows.has(key)) rows.set(key, { args, origin });
  };
  for (const args of corpus.calls.get(b.symbol) ?? [])
    add(args, fitsAll(b.params, args) ? "test-literal" : UNTYPED);
  const own = b.params && corpus.files.get((b.declared ?? b).file) || "";
  // Limits written in the unit's comments and docstrings, and in the package README.
  const readmes = [...corpus.files]
    .filter(([name]) => /(^|\/)readme\.md$/i.test(name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, text]) => text);
  const documented = documentedBoundaries([own, ...readmes].join("\n"));
  const documentedText = documented.map(String);
  const strings = [...new Set([...corpus.strings, ...stringLiterals(own).filter((s) => s.length <= 64)])];
  const nearWith =
    near === undefined ? undefined : { ...near, numbers: [...new Set([...documentedText, ...near.numbers])] };
  const dictionary: InputDictionary = {
    params: [],
    strings,
    edges: [...words, ...caseLetters(own)],
    numbers: [...new Set([...documentedText, ...numberLiterals(own)])],
    near: nearWith,
  };
  if (params.length && params.every((p) => p.form)) {
    if (params.every((p) => p.optional || p.rest)) add([], "arity");
    for (const args of typedCalls(params, dictionary, seed)) add(args, "generated");
    return [...rows.values()];
  }
  const domains = params.map((p) =>
    p.form
      ? typedCalls([{ ...p, optional: false, rest: false }], dictionary, seed).map(([v]) => v)
      : domain(p, words, documented),
  );
  const rest = params.at(-1)?.rest;
  const required = params.filter((p) => !p.optional && !p.rest).length;
  if (!required) add([], "arity");
  if (params.length) {
    for (let i = 0; i < Math.max(36, ...domains.map((d) => d.length)); i++) {
      const count = rest ? params.length - 1 + (i % 5) : params.length;
      const args = Array.from({ length: count }, (_, j) => {
        const choices = domains[Math.min(j, domains.length - 1)];
        return choices[(j === 0 ? i : next()) % choices.length] ?? null;
      });
      add(args, "generated");
      if (!rest && required < params.length)
        add(args.slice(0, required), "arity");
      if (
        !rest &&
        params.length > 1 &&
        params.at(-1)?.type === "unknown" &&
        params.at(-1)?.form === undefined &&
        i < 8
      )
        add(args.slice(0, -1), "arity");
    }
    for (let i = 0; i < domains.length; i++) {
      const signs = domains.some((d, j) => j !== i && d.includes(SIGNS));
      for (const v of domains[i].slice(0, 24)) {
        add(
          domains.map((d, j) => (j === i ? v : (d[1] ?? d[0]))),
          "boundary",
        );
        // Every option once more with a text that has all signs in it.
        if (signs)
          add(
            domains.map((d, j) => (j === i ? v : d.includes(SIGNS) ? SIGNS : (d[1] ?? d[0]))),
            "boundary",
          );
      }
    }
  }
  return [...rows.values()];
}
