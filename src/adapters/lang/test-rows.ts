// Calls in a test file with their literal arguments, table-driven tests included.
//
// Many suites never call the function with a literal: the inputs sit in a table
// and a callback or a local helper receives them.
//
//   const run = (rows) => rows.forEach(([a, b, want]) => it("...", () => f(a, b)));
//   run([["1", "2", true], ...]);
//
// `testCalls` follows such tables without evaluating any test code: arrays given
// to forEach/map/for...of/it.each, destructured row parameters, constants and
// local helper functions. Expected values are never used as expectations; the
// source run always produces those.

import type * as ts from "typescript";
import { compiler } from "../../compiler.js";

/** Names bound to closed expressions (already resolved in their own scope). */
type Env = ReadonlyMap<string, ts.Expression>;

export interface TestCall {
  node: ts.CallExpression;
  /** The callee with a table or helper parameter replaced by what was passed for it. */
  callee: ts.Expression;
  /** One argument list per table row; a value that is not known stays the original expression. */
  rows: ts.Expression[][];
}

const ITERATORS = new Set(["forEach", "map", "flatMap", "filter", "some", "every", "find"]);
const MAX_ROWS = 400;
const MAX_DEPTH = 6;

function strip(e: ts.Expression): ts.Expression {
  const ts = compiler();
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
  return e;
}

type Fn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

export function testCalls(sf: ts.SourceFile, wanted: (callee: ts.Expression) => boolean): TestCall[] {
  const ts = compiler();
  const isFn = (n: ts.Node | undefined): n is Fn => n !== undefined && ( ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n));
  /** Constants and local functions by the block that declares them; suites reuse a name in each describe. */
  const scopes = new Map<ts.Node, Map<string, ts.Expression | Fn>>();
  const helpers = new Set<Fn>();
  const blockOf = (n: ts.Node): ts.Node => {
    let p = n.parent;
    while (p !== undefined && !ts.isBlock(p) && !ts.isSourceFile(p) && !ts.isCaseOrDefaultClause(p) && !ts.isModuleBlock(p)) p = p.parent;
    return p ?? sf;
  };
  const declare = (n: ts.Node, name: string, value: ts.Expression | Fn): void => {
    const block = blockOf(n);
    const names = scopes.get(block) ?? new Map<string, ts.Expression | Fn>();
    scopes.set(block, names.set(name, value));
    if (isFn(value)) helpers.add(value);
  };
  const collect = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.name !== undefined && n.body !== undefined) declare(n, n.name.text, n);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined && ts.isVariableDeclarationList(n.parent) && n.parent.flags & ts.NodeFlags.Const) {
      declare(n, n.name.text, strip(n.initializer));
    }
    ts.forEachChild(n, collect);
  };
  collect(sf);
  const declared = (id: ts.Identifier): ts.Expression | Fn | undefined => {
    for (let p: ts.Node | undefined = id.parent; p !== undefined; p = p.parent) {
      const v = scopes.get(p)?.get(id.text);
      if (v !== undefined) return v;
    }
    return undefined;
  };
  const helperOf = (e: ts.Expression): Fn | undefined => {
    const v = ts.isIdentifier(e) ? declared(e) : undefined;
    return isFn(v) ? v : undefined;
  };

  const property = (obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined => {
    for (const p of obj.properties) {
      if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name)) && p.name.text === name) return p.initializer;
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name;
    }
    return undefined;
  };

  /** `require("./f")` and `require("./f").g`: the name that holds it is an import. */
  const loads = (e: ts.Expression): boolean =>
    ts.isPropertyAccessExpression(e) ? loads(strip(e.expression)) : ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "require";

  /** The expression an identifier, property or element access stands for; `e` itself when unknown. */
  const lookup = (raw: ts.Expression, env: Env, depth = 0): ts.Expression => {
    const e = strip(raw);
    if (depth > 20) return e;
    if (ts.isIdentifier(e)) {
      const bound = env.get(e.text);
      if (bound !== undefined) return bound;
      const c = declared(e);
      return c === undefined || isFn(c) || loads(c) ? e : lookup(c, new Map(), depth + 1);
    }
    if (ts.isPropertyAccessExpression(e)) {
      const base = lookup(e.expression, env, depth + 1);
      const v = ts.isObjectLiteralExpression(base) ? property(base, e.name.text) : undefined;
      return v === undefined ? e : lookup(v, env, depth + 1);
    }
    if (ts.isElementAccessExpression(e)) {
      const base = lookup(e.expression, env, depth + 1);
      const at = lookup(e.argumentExpression, env, depth + 1);
      const v = ts.isArrayLiteralExpression(base) && ts.isNumericLiteral(at)
        ? base.elements[Number(at.text)]
        : ts.isObjectLiteralExpression(base) && ts.isStringLiteral(at)
          ? property(base, at.text)
          : undefined;
      return v === undefined || ts.isSpreadElement(v) ? e : lookup(v, env, depth + 1);
    }
    return e;
  };

  /** `lookup` through array and object members, so no name of the current scope is left when all are known. */
  const close = (raw: ts.Expression, env: Env, depth = 0): ts.Expression => {
    const e = lookup(raw, env);
    if (depth > 8) return e;
    if (ts.isArrayLiteralExpression(e)) {
      const parts = e.elements.map((x) => (ts.isSpreadElement(x) || ts.isOmittedExpression(x) ? x : close(x, env, depth + 1)));
      return parts.every((x, i) => x === e.elements[i]) ? e : ts.factory.createArrayLiteralExpression(parts);
    }
    if (ts.isObjectLiteralExpression(e)) {
      let changed = false;
      const parts = e.properties.map((p) => {
        const init = ts.isPropertyAssignment(p) ? p.initializer : ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
        if (init === undefined) return p;
        const v = close(init, env, depth + 1);
        if (v === init) return p;
        changed = true;
        return ts.factory.createPropertyAssignment(p.name!, v);
      });
      return changed ? ts.factory.createObjectLiteralExpression(parts) : e;
    }
    return e;
  };

  /** The rows of a table expression, or undefined when it is not a known array. */
  const table = (raw: ts.Expression, env: Env): ts.Expression[] | undefined => {
    const e = lookup(raw, env);
    if (ts.isArrayLiteralExpression(e)) {
      const out: ts.Expression[] = [];
      for (const x of e.elements) {
        if (ts.isOmittedExpression(x)) continue;
        if (!ts.isSpreadElement(x)) out.push(close(x, env));
        else out.push(...(table(x.expression, env) ?? []));
        if (out.length >= MAX_ROWS) break;
      }
      return out;
    }
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ts.isIdentifier(e.expression.expression) && e.expression.expression.text === "Object" && e.arguments.length === 1) {
      const obj = lookup(e.arguments[0], env);
      if (!ts.isObjectLiteralExpression(obj)) return undefined;
      const kind = e.expression.name.text;
      const out: ts.Expression[] = [];
      for (const p of obj.properties) {
        if (!ts.isPropertyAssignment(p) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) || ts.isNumericLiteral(p.name))) continue;
        const key = ts.factory.createStringLiteral(p.name.text);
        const value = close(p.initializer, env);
        if (kind === "keys") out.push(key);
        else if (kind === "values") out.push(value);
        else if (kind === "entries") out.push(ts.factory.createArrayLiteralExpression([key, value]));
      }
      return out;
    }
    return undefined;
  };

  /** Binds a parameter or loop variable to a value; names inside it that are not known become themselves. */
  const bind = (name: ts.BindingName, value: ts.Expression | undefined, env: Map<string, ts.Expression>): void => {
    if (ts.isIdentifier(name)) {
      env.set(name.text, value ?? name);
      return;
    }
    const v = value === undefined ? undefined : strip(value);
    name.elements.forEach((el, i) => {
      if (ts.isOmittedExpression(el)) return;
      let part: ts.Expression | undefined;
      if (v !== undefined && el.dotDotDotToken === undefined) {
        if (ts.isArrayBindingPattern(name) && ts.isArrayLiteralExpression(v)) {
          const x = v.elements[i];
          part = x === undefined || ts.isSpreadElement(x) || ts.isOmittedExpression(x) ? el.initializer : x;
        } else if (ts.isObjectBindingPattern(name) && ts.isObjectLiteralExpression(v)) {
          const key = el.propertyName ?? el.name;
          part = ts.isIdentifier(key) || ts.isStringLiteral(key) ? (property(v, key.text) ?? el.initializer) : undefined;
        }
      }
      bind(el.name, part, env);
    });
  };
  const enter = (fn: Fn, args: readonly (ts.Expression | undefined)[], env: Env): Env => {
    const next = new Map(env);
    fn.parameters.forEach((p, i) => bind(p.name, p.dotDotDotToken === undefined ? (args[i] ?? p.initializer) : undefined, next));
    return next;
  };

  const found = new Map<ts.CallExpression, TestCall>();
  const inlined = new Set<Fn>();
  const active = new Set<Fn>();

  const visitFn = (fn: Fn, envs: Env[], depth: number): void => {
    if (fn.body === undefined || active.has(fn) || depth > MAX_DEPTH || envs.length === 0) return;
    active.add(fn);
    visit(fn.body, envs, depth + 1);
    active.delete(fn);
  };

  const visit = (node: ts.Node, envs: Env[], depth: number): void => {
    if (isFn(node)) {
      // A helper's body is read once per call, with its arguments. Unused ones are read at the end.
      if (!helpers.has(node)) visitFn(node, envs.map((env) => enter(node, [], env)), 0);
      return;
    }
    if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
      const name = node.initializer.declarations[0]?.name;
      const next: Env[] = [];
      for (const env of envs) {
        for (const row of table(node.expression, env) ?? [undefined]) {
          if (next.length >= MAX_ROWS || name === undefined) break;
          const e = new Map(env);
          bind(name, row, e);
          next.push(e);
        }
      }
      visit(node.expression, envs, depth);
      visit(node.statement, next, depth);
      return;
    }
    if (ts.isCallExpression(node)) {
      for (const env of envs) {
        const callee = lookup(node.expression, env);
        if (!wanted(callee)) continue;
        const call = found.get(node) ?? { node, callee, rows: [] };
        found.set(node, call);
        if (call.rows.length < MAX_ROWS) call.rows.push(node.arguments.map((a) => (ts.isSpreadElement(a) ? a : close(a, env))));
      }
      const target = strip(node.expression);
      let callback: Fn | undefined;
      // table.forEach(row => ...), it.each(table)("name", (a, b) => ...)
      if (ts.isPropertyAccessExpression(target) && ITERATORS.has(target.name.text) && node.arguments.length > 0) {
        const cb = strip(node.arguments[0]);
        const fn = isFn(cb) ? cb : helperOf(cb);
        if (fn !== undefined && envs.some((env) => table(target.expression, env) !== undefined)) {
          callback = fn;
          visitFn(fn, envs.flatMap((env) => (table(target.expression, env) ?? []).map((row) => enter(fn, [row], env))).slice(0, MAX_ROWS), depth);
        }
      } else if (ts.isCallExpression(target) && ts.isPropertyAccessExpression(target.expression) && target.expression.name.text === "each" && target.arguments.length === 1) {
        const cb = node.arguments.map((a) => strip(a)).find((a): a is ts.FunctionExpression | ts.ArrowFunction => isFn(a));
        if (cb !== undefined && envs.some((env) => table(target.arguments[0], env) !== undefined)) {
          callback = cb;
          visitFn(cb, envs.flatMap((env) => (table(target.arguments[0], env) ?? []).map((row) => {
            const r = strip(row);
            const args = ts.isArrayLiteralExpression(r) ? r.elements.map((x) => (ts.isSpreadElement(x) || ts.isOmittedExpression(x) ? undefined : x)) : [r];
            return enter(cb, args, env);
          })).slice(0, MAX_ROWS), depth);
        }
      } else if (ts.isIdentifier(target)) {
        const helper = helperOf(target);
        if (helper !== undefined) {
          inlined.add(helper);
          visitFn(helper, envs.map((env) => enter(helper, node.arguments.map((a) => (ts.isSpreadElement(a) ? undefined : close(a, env))), new Map())), depth);
        }
      }
      if (callback !== undefined) inlined.add(callback);
      visit(node.expression, envs, depth);
      for (const a of node.arguments) if (callback === undefined || strip(a) !== callback) visit(a, envs, depth);
      return;
    }
    ts.forEachChild(node, (n) => visit(n, envs, depth));
  };
  visit(sf, [new Map()], 0);
  // Helpers nobody calls by name (passed as a value, for instance) still show their literal calls.
  for (const fn of helpers) if (!inlined.has(fn)) visitFn(fn, [enter(fn, [], new Map())], 0);
  return [...found.values()].sort((a, b) => a.node.pos - b.node.pos);
}
