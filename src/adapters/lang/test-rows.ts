// Calls in a test file with their literal arguments, table-driven tests included.
//
// Many suites never call the function with a literal: the inputs sit in a table
// and a callback or a local helper receives them.
//
//   const run = (rows) => rows.forEach(([a, b, want]) => it("...", () => f(a, b)));
//   run([["1", "2", true], ...]);
//
// `testCalls` follows such tables without evaluating any test code: arrays given
// to forEach/map/for...of/it.each, destructured row parameters, constants, also
// of a file beside the test, and local helper functions. Expected values are
// never used as expectations; the source run always produces those.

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

/** A call on an object that a test makes: what made the object, the calls on it before, and this one. Without a name, the object is only made. */
export interface ObjectCall {
  made: readonly ts.Expression[];
  before: readonly { name: string; args: readonly ts.Expression[] }[];
  name?: string;
  args: readonly ts.Expression[];
}

const ITERATORS = new Set(["forEach", "map", "flatMap", "filter", "some", "every", "find"]);
const MAX_ROWS = 400;
const MAX_DEPTH = 6;
/** Calls on objects that one file gives, and calls that one of them has behind it. */
const MAX_OBJECTS = 2000;
const MAX_PAST = 20;

function strip(e: ts.Expression): ts.Expression {
  const ts = compiler();
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) e = e.expression;
  return e;
}

type Fn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

/** The file that `from` loads by `spec`, or undefined when its values are not to be read. */
export type OpenFile = (from: ts.SourceFile, spec: string) => ts.SourceFile | undefined;

/** Every object that a file makes of a class, and every call on it, in the order of the text. */
export function objectCalls(sf: ts.SourceFile, isClass: (callee: ts.Expression) => boolean, open?: OpenFile): ObjectCall[] {
  const objects = { isClass, calls: [] as ObjectCall[] };
  testCalls(sf, () => false, open, objects);
  return objects.calls;
}

export function testCalls(sf: ts.SourceFile, wanted: (callee: ts.Expression) => boolean, open: OpenFile = () => undefined, objects?: { isClass: (callee: ts.Expression) => boolean; calls: ObjectCall[] }): TestCall[] {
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
  /** A variable that keeps its value; one that holds a new object keeps it as well, however it is declared. */
  const isConstant = (n: ts.VariableDeclaration): n is ts.VariableDeclaration & { initializer: ts.Expression } =>
    n.initializer !== undefined && ts.isVariableDeclarationList(n.parent) && ((n.parent.flags & ts.NodeFlags.Const) !== 0 || (objects !== undefined && ts.isNewExpression(strip(n.initializer))));
  /** Variables without a first value: `let cart; beforeEach(() => { cart = new Cart() })`. */
  const later = new Map<ts.Node, Set<string>>();
  /** The file that a node made here, `require("./rows").more` for example, was written in. */
  const origin = new WeakMap<ts.Node, ts.SourceFile>();
  const member = (of: ts.Expression, name: string): ts.Expression => ts.factory.createPropertyAccessExpression(of, name);
  const collect = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.name !== undefined && n.body !== undefined) declare(n, n.name.text, n);
    if (ts.isVariableDeclaration(n) && isConstant(n)) {
      const value = strip(n.initializer);
      if (ts.isIdentifier(n.name)) declare(n, n.name.text, value);
      else if (ts.isObjectBindingPattern(n.name)) {
        for (const el of n.name.elements) {
          const key = el.propertyName ?? el.name;
          if (el.dotDotDotToken === undefined && ts.isIdentifier(el.name) && ts.isIdentifier(key)) declare(n, el.name.text, member(value, key.text));
        }
      }
    }
    if (ts.isVariableDeclaration(n) && n.initializer === undefined && ts.isIdentifier(n.name)) later.set(blockOf(n), (later.get(blockOf(n)) ?? new Set()).add(n.name.text));
    if (objects !== undefined && ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && ts.isNewExpression(strip(n.right))) {
      let block: ts.Node | undefined = n;
      while (block !== undefined && later.get(block)?.has(n.left.text) !== true) block = block.parent;
      if (block !== undefined && scopes.get(block)?.has(n.left.text) !== true) scopes.set(block, (scopes.get(block) ?? new Map<string, ts.Expression | Fn>()).set(n.left.text, strip(n.right)));
    }
    if (ts.isImportDeclaration(n) && n.importClause !== undefined) {
      const { name, namedBindings: many } = n.importClause;
      const load = ts.factory.createCallExpression(ts.factory.createIdentifier("require"), undefined, [n.moduleSpecifier]);
      origin.set(load, n.getSourceFile());
      if (name !== undefined) declare(n, name.text, member(load, "default"));
      if (many !== undefined && ts.isNamespaceImport(many)) declare(n, many.name.text, load);
      else if (many !== undefined) for (const el of many.elements) declare(n, el.name.text, member(load, (el.propertyName ?? el.name).text));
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

  const nothing = ts.factory.createIdentifier("undefined");
  /** What the file behind `require("./rows")` or `require("./rows").more` exports there, when that is a value and no function. */
  const loaded = (e: ts.Expression): ts.Expression | undefined => {
    const call = ts.isPropertyAccessExpression(e) ? strip(e.expression) : e;
    if (!ts.isCallExpression(call) || !loads(call)) return undefined;
    const [spec] = call.arguments;
    const from = origin.get(call) ?? call.getSourceFile();
    const file = spec === undefined || from === undefined || !ts.isStringLiteral(spec) ? undefined : open(from, spec.text);
    if (file === undefined) return undefined;
    if (!opened.has(file)) {
      collect(file);
      opened.set(file, exportsOf(file));
    }
    const { whole, named } = opened.get(file)!;
    const v = !ts.isPropertyAccessExpression(e) ? (whole ?? ts.factory.createObjectLiteralExpression([...named].map(([name, x]) => ts.factory.createPropertyAssignment(name, x)))) : (named.get(e.name.text) ?? (e.name.text === "default" ? whole : whole !== undefined && ts.isObjectLiteralExpression(whole) ? property(whole, e.name.text) : undefined));
    const value = v === undefined ? undefined : lookup(v, new Map());
    return value !== undefined && isValue(value) ? value : undefined;
  };
  const opened = new Map<ts.SourceFile, { whole?: ts.Expression; named: Map<string, ts.Expression> }>();
  /** What a file exports as a whole and by name. */
  const exportsOf = (file: ts.SourceFile): { whole?: ts.Expression; named: Map<string, ts.Expression> } => {
    const named = new Map<string, ts.Expression>();
    let whole: ts.Expression | undefined;
    for (const s of file.statements) {
      if (ts.isExportAssignment(s)) whole = strip(s.expression);
      else if (ts.isVariableStatement(s) && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
        for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) named.set(d.name.text, d.name);
      } else if (ts.isExportDeclaration(s) && s.moduleSpecifier === undefined && s.exportClause !== undefined && ts.isNamedExports(s.exportClause)) {
        for (const el of s.exportClause.elements) named.set(el.name.text, (el.propertyName ?? el.name) as ts.Identifier);
      } else if (ts.isExpressionStatement(s)) {
        let value = strip(s.expression);
        const names: (string | undefined)[] = [];
        while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const at = value.left.getText(file);
          if (/^(?:module\.)?exports$/.test(at)) names.push(undefined);
          else if (/^(?:module\.)?exports\.[\w$]+$/.test(at)) names.push(at.slice(at.lastIndexOf(".") + 1));
          value = strip(value.right);
        }
        for (const name of names) name === undefined ? (whole = value) : named.set(name, value);
        // A JSON file is one value.
        if (s === file.statements[0] && /\.json$/i.test(file.fileName)) whole = value;
      }
    }
    return { ...(whole === undefined ? {} : { whole }), named };
  };
  /** Whether an expression is written out as a value, as far as its outside shows. */
  const isValue = (e: ts.Expression): boolean =>
    e === nothing || ts.isLiteralExpression(e) || ts.isArrayLiteralExpression(e) || ts.isObjectLiteralExpression(e) || ts.isPrefixUnaryExpression(e) || ts.isNewExpression(e) || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword || e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined");
  const isMissing = (e: ts.Expression): boolean => e.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(e) && e.text === "undefined");
  /** Whether a condition holds, when its value is written out. */
  const holds = (e: ts.Expression): boolean | undefined => {
    if (!isValue(e)) return undefined;
    if (isMissing(e) || e.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isStringLiteralLike(e)) return e.text !== "";
    if (ts.isNumericLiteral(e)) return Number(e.text) !== 0;
    return ts.isPrefixUnaryExpression(e) ? undefined : true;
  };

  /** The expression an identifier, property or element access stands for; `e` itself when unknown. */
  const lookup = (raw: ts.Expression, env: Env, depth = 0): ts.Expression => {
    const e = strip(raw);
    if (depth > 20) return e;
    if (ts.isIdentifier(e)) {
      const bound = env.get(e.text);
      if (bound !== undefined) return bound;
      const c = declared(e);
      return c === undefined || isFn(c) ? e : loads(c) ? (loaded(c) ?? e) : lookup(c, new Map(), depth + 1);
    }
    if (ts.isCallExpression(e)) return loaded(e) ?? e;
    // `row[2] || false`, `row[2] ?? "a"` and `row[2] ? "a" : "b"`, once it is known what stands on the left.
    if (ts.isBinaryExpression(e) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.QuestionQuestionToken].includes(e.operatorToken.kind)) {
      const left = lookup(e.left, env, depth + 1);
      const goesOn = e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ? (isValue(left) ? isMissing(left) : undefined) : e.operatorToken.kind === ts.SyntaxKind.BarBarToken ? ((yes) => (yes === undefined ? undefined : !yes))(holds(left)) : holds(left);
      return goesOn === undefined ? e : goesOn ? lookup(e.right, env, depth + 1) : left;
    }
    if (ts.isConditionalExpression(e)) {
      const yes = holds(lookup(e.condition, env, depth + 1));
      return yes === undefined ? e : lookup(yes ? e.whenTrue : e.whenFalse, env, depth + 1);
    }
    // `${v}-pre` and v + "-pre".
    if (ts.isTemplateExpression(e) || (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken)) {
      const parts = ts.isTemplateExpression(e) ? [e.head.text, ...e.templateSpans.flatMap((s) => [s.expression, s.literal.text])] : [e.left, e.right];
      const texts = parts.map((x) => (typeof x === "string" ? x : ((v) => (ts.isStringLiteralLike(v) || (ts.isTemplateExpression(e) && ts.isNumericLiteral(v)) ? v.text : undefined))(lookup(x, env, depth + 1))));
      return texts.includes(undefined) ? e : ts.factory.createStringLiteral(texts.join(""));
    }
    if (ts.isPropertyAccessExpression(e)) {
      const base = lookup(e.expression, env, depth + 1);
      if (!ts.isObjectLiteralExpression(base)) return e;
      const v = property(base, e.name.text);
      if (v !== undefined) return lookup(v, env, depth + 1);
      return base.properties.some((p) => ts.isSpreadAssignment(p) || p.name === undefined || ts.isComputedPropertyName(p.name) || p.name.text === e.name.text) ? e : nothing;
    }
    if (ts.isElementAccessExpression(e)) {
      const base = lookup(e.expression, env, depth + 1);
      const at = lookup(e.argumentExpression, env, depth + 1);
      if (ts.isArrayLiteralExpression(base) && ts.isNumericLiteral(at) && Number(at.text) >= base.elements.length && !base.elements.some(ts.isSpreadElement)) return nothing;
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
    if (ts.isNewExpression(e) && e.arguments !== undefined) {
      const parts = e.arguments.map((x) => (ts.isSpreadElement(x) ? x : close(x, env, depth + 1)));
      return parts.every((x, i) => x === e.arguments![i]) ? e : ts.factory.createNewExpression(e.expression, undefined, parts);
    }
    return e;
  };

  /** The object of a wanted class that an expression stands for. */
  const objectAt = (raw: ts.Expression, env: Env): ts.NewExpression | undefined => {
    const e = lookup(raw, env);
    // `cart.add(1).add(2)`: a method that gives the object back for the next call.
    const inner = ts.isCallExpression(e) ? strip(e.expression) : undefined;
    if (inner !== undefined && ts.isPropertyAccessExpression(inner)) return objectAt(inner.expression, env);
    return objects !== undefined && ts.isNewExpression(e) && objects.isClass(lookup(e.expression, env)) ? e : undefined;
  };
  /** The calls that an object with a name got so far. */
  const past = new Map<ts.NewExpression, { name: string; args: ts.Expression[] }[]>();
  /** A call on an object, once the calls inside of its expression are known. */
  const noteCall = (node: ts.CallExpression, envs: readonly Env[]): void => {
    const callee = strip(node.expression);
    if (objects === undefined || !ts.isPropertyAccessExpression(callee)) return;
    for (const env of envs) {
      const object = objectAt(callee.expression, env);
      if (object === undefined || objects.calls.length >= MAX_OBJECTS) continue;
      const [args, before] = [closeAll(node.arguments, env), past.get(object) ?? []];
      objects.calls.push({ made: closeAll(object.arguments, env), before: [...before], name: callee.name.text, args });
      // Written where it is used, an object has no past.
      if (object !== strip(callee.expression) && before.length < MAX_PAST) past.set(object, [...before, { name: callee.name.text, args }]);
    }
  };
  const closeAll = (args: readonly ts.Expression[] | undefined, env: Env): ts.Expression[] => (args ?? []).map((a) => (ts.isSpreadElement(a) ? a : close(a, env)));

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
        // A short row leaves the last names without a value.
        const absent = el.initializer ?? nothing;
        if (ts.isArrayBindingPattern(name) && ts.isArrayLiteralExpression(v)) {
          const x = v.elements[i];
          part = v.elements.slice(0, i + 1).some(ts.isSpreadElement) ? undefined : x === undefined || ts.isOmittedExpression(x) ? absent : isMissing(x) && x.kind !== ts.SyntaxKind.NullKeyword ? absent : x;
        } else if (ts.isObjectBindingPattern(name) && ts.isObjectLiteralExpression(v)) {
          const key = el.propertyName ?? el.name;
          part = ts.isIdentifier(key) || ts.isStringLiteral(key) ? (property(v, key.text) ?? (v.properties.some(ts.isSpreadAssignment) ? undefined : absent)) : undefined;
        }
      }
      bind(el.name, part, env);
    });
  };
  /** The names inside a function that gets these arguments; `all` when there are no others. */
  const enter = (fn: Fn, args: readonly (ts.Expression | undefined)[], env: Env, all = false): Env => {
    const next = new Map(env);
    fn.parameters.forEach((p, i) => bind(p.name, p.dotDotDotToken === undefined ? (args[i] ?? p.initializer ?? (all && i >= args.length ? nothing : undefined)) : undefined, next));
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

  /** The rows with what a constant of the block holds for each of them: `const loose = row[2]`. */
  const withConstants = (s: ts.VariableStatement, envs: Env[]): Env[] =>
    envs.map((env) => {
      // Without a row a constant is found where it is declared.
      if (env.size === 0) return env;
      const next = new Map(env);
      for (const d of s.declarationList.declarations) {
        if (!isConstant(d) || isFn(strip(d.initializer)) || loads(strip(d.initializer))) continue;
        const value = close(d.initializer, next);
        if (isValue(value)) bind(d.name, value, next);
        else if (ts.isIdentifier(d.name)) next.delete(d.name.text);
      }
      return next;
    });

  const visit = (node: ts.Node, envs: Env[], depth: number): void => {
    if (ts.isBlock(node)) {
      let rows = envs;
      for (const s of node.statements) {
        visit(s, rows, depth);
        if (ts.isVariableStatement(s)) rows = withConstants(s, rows);
      }
      return;
    }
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
    if (objects !== undefined && ts.isNewExpression(node)) {
      for (const env of envs) if (objectAt(node, env) !== undefined) objects.calls.push({ made: closeAll(node.arguments, env), before: [], args: [] });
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
          visitFn(helper, envs.map((env) => enter(helper, node.arguments.map((a) => (ts.isSpreadElement(a) ? undefined : close(a, env))), new Map(), !node.arguments.some(ts.isSpreadElement))), depth);
        }
      }
      if (callback !== undefined) inlined.add(callback);
      visit(node.expression, envs, depth);
      for (const a of node.arguments) if (callback === undefined || strip(a) !== callback) visit(a, envs, depth);
      noteCall(node, envs);
      return;
    }
    ts.forEachChild(node, (n) => visit(n, envs, depth));
  };
  visit(sf, [new Map()], 0);
  // Helpers nobody calls by name (passed as a value, for instance) still show their literal calls.
  for (const fn of helpers) if (!inlined.has(fn)) visitFn(fn, [enter(fn, [], new Map())], 0);
  return [...found.values()].sort((a, b) => a.node.pos - b.node.pos);
}
