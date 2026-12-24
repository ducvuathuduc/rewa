import type * as ts from "typescript";
import { compiler } from "../compiler.js";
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
  }
  return { calls, strings: [...strings] };
}

function domain(p: Param, words: string[]): Data[] {
  const ty = p.type.replace(/\s/g, "");
  if (p.fields?.length) {
    const members = p.fields.map((f) => ({
      ...f,
      domain: domain({ ...f, rest: false, properties: [] }, words),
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
    return [...words, 0, 1, -1, true, false, null, [], {}, ["x"], { value: 1 }];
  if (p.rest)
    return domain({ ...p, rest: false, type: ty.replace(/\[\]$/, "") }, words);
  if (ty.includes("|"))
    return ty
      .split("|")
      .flatMap((t) =>
        t === "undefined" ? [] : domain({ ...p, type: t }, words),
      );
  if (/^['"]/.test(ty)) return [ty.slice(1, -1)];
  if (ty.endsWith("[]") || ty.startsWith("Array<")) {
    const values = domain(
      { ...p, type: ty.endsWith("[]") ? ty.slice(0, -2) : ty.slice(6, -1) },
      words,
    );
    return [
      [],
      [values[0]],
      [values[1] ?? values[0], values[0]],
      values.slice(2, 6),
    ];
  }
  if (ty === "null") return [null];
  if (ty === "number") return [0, 1, -1, 2, 10, 0.5, -2.75, 255, 65536, 1e6];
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

export function probes(
  b: Binding,
  arity: number,
  corpus: ReturnType<typeof mine>,
  seed: number,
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
  const params =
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
    add(args, "test-literal");
  const domains = params.map((p) => domain(p, words));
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
        i < 8
      )
        add(args.slice(0, -1), "arity");
    }
    for (let i = 0; i < domains.length; i++) {
      for (const v of domains[i].slice(0, 12))
        add(
          domains.map((d, j) => (j === i ? v : (d[1] ?? d[0]))),
          "boundary",
        );
    }
  }
  return [...rows.values()];
}
