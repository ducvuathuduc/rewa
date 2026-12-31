// Which functions of the original other programs can call. A package gives them
// out in its entry files. The others are its own: a port that does their work
// in another way needs none of them. What a manifest leaves open counts as
// given out, so a function is called internal only when the original says so.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import type * as ts from "typescript";
import { compiler } from "../compiler.js";
import type { UnitRef } from "../engine/types.js";
import { sourceOf } from "./scan.js";
import { entriesOf } from "./shipped.js";
import type { Rewrite } from "./state.js";

/** How the reason of a function begins that only the original itself calls and the port does not have. */
export const INTERNAL = "internal: ";

type Inside = (unit: UnitRef) => boolean;
const known = new WeakMap<object, Inside>();

/** Whether only the code of the original can call a function. */
export function onlyInside(r: Pick<Rewrite, "root" | "plan">): Inside {
  const before = known.get(r.plan);
  if (before !== undefined) return before;
  const files = new Set(r.plan.packages.flatMap((p) => p.files.map((f) => f.path)));
  const texts = new Map<string, string>();
  const read = (path: string): string => {
    if (!texts.has(path)) texts.set(path, existsSync(join(r.root, path)) ? readFileSync(join(r.root, path), "utf8") : "");
    return texts.get(path)!;
  };
  const given = new Map<string, Given | undefined>();
  const inside: Inside = ({ file, symbol }) => {
    if (/\.py$/.test(file)) return ownOfPython(file, symbol, files, read);
    // The Go compiler lets no other module import these.
    if (/\.go$/.test(file)) return /(?:^|\/)internal\//.test(file);
    if (!/\.[cm]?[jt]sx?$/.test(file)) return false;
    let dir = posix.dirname(file);
    while (dir !== "." && !existsSync(join(r.root, dir, "package.json"))) dir = posix.dirname(dir);
    if (!given.has(dir)) given.set(dir, givenOut(r, dir, files, read));
    const names = given.get(dir);
    return names !== undefined && !names.get(file)?.has(ALL) && !names.get(file)?.has(symbol.split(".")[0]!);
  };
  known.set(r.plan, inside);
  return inside;
}

// ---------------------------------------------------------------------------
// JavaScript and TypeScript

/** The names that each file gives to users, or ALL. */
type Given = Map<string, Set<string>>;
const ALL = "*";
/** What a file takes from another one and gives on. */
interface From {
  from: string;
  name: string;
  /** Not the function itself, only what it gives back. */
  result?: true;
  /** An object of this class, not the class. */
  made?: true;
}

/** What the package in `dir` gives out; undefined when its manifest or its code does not say it. */
function givenOut(r: Pick<Rewrite, "root" | "plan">, dir: string, files: ReadonlySet<string>, read: (path: string) => string): Given | undefined {
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(read(posix.join(dir, "package.json"))) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const own = [...files].filter((f) => dir === "." || f.startsWith(`${dir}/`));
  const entries = entriesOf({ ...json, bin: undefined }, own.map((f) => posix.relative(dir, f)));
  // Every file is one: `"./*": "./*"`.
  if (typeof json.exports === "object" && json.exports !== null && Object.keys(json.exports).some((k) => k.includes("*"))) return undefined;
  // A package with commands alone gives no function to anybody.
  if (entries.length === 0) return json.bin === undefined ? undefined : new Map();
  const outside = new Set(["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) => Object.keys((json[k] as object | undefined) ?? {})));
  const modules = new Map<string, Module>();
  const moduleAt = (file: string): Module => modules.get(file) ?? ((m) => (modules.set(file, m), m))(moduleOf(file, read(file)));
  const given: Given = new Map();
  /** Files with a function whose results users get, although not the function itself. */
  const answering = new Set<string>();
  const queue: From[] = [];
  const give = (from: string, name: string, result?: true): void => {
    const names = given.get(from) ?? new Set();
    if (result === undefined ? names.has(name) : answering.has(from)) return;
    if (result === undefined) given.set(from, names.add(name));
    else answering.add(from);
    queue.push({ from, name, ...(result === undefined ? {} : { result }) });
  };
  for (const paths of entries) {
    const file = paths.map((p) => entryFile(posix.join(dir, p), files, r)).find((f) => f !== undefined);
    if (file === undefined || !moduleAt(file).exports) return undefined;
    give(file, ALL);
  }
  for (const { from: file, name, result } of queue) {
    const m = moduleAt(file);
    // What it loads is known only when it runs.
    if (m.open) return undefined;
    for (const g of [...m.gives.map((x) => ({ ...x, ...(result === undefined ? {} : { result }) })), ...m.results]) {
      const to = /^\.{0,2}\//.test(g.from) || /^\.\.?$/.test(g.from) ? fileAt(posix.join(posix.dirname(file), g.from), (p) => files.has(p) || (r.plan.folders !== undefined && existsSync(join(r.root, p)))) : undefined;
      // A name that only a setting of the project explains, such as `@/money`.
      if (to === undefined && !g.from.startsWith(".") && !isBuiltin(g.from) && !outside.has(g.from.split("/").slice(0, g.from.startsWith("@") ? 2 : 1).join("/"))) return undefined;
      if (to !== undefined) give(to, g.name === ALL && g.passes ? name : g.name, g.result);
    }
  }
  if (json.exports === undefined) {
    // Without a list, users can load every file. They do so when the manual says it, or when nothing else needs the file.
    const manual = readdirSync(join(r.root, dir)).filter((f) => /^readme/i.test(f)).map((f) => read(posix.join(dir, f))).join("\n");
    const loaded = new Set(own.flatMap((f) => moduleAt(f).loads.flatMap((l) => fileAt(posix.join(posix.dirname(f), l), (p) => files.has(p)) ?? [])));
    const bare = (f: string): string => posix.relative(dir, f).replace(/(?:\/index)?\.\w+$/, "");
    for (const f of own) if (!loaded.has(f) || new RegExp(`\\b${String(json.name).replace(/[^\w-]/g, "\\$&")}/${bare(f).replace(/[^\w-]/g, "\\$&")}(?![\\w-])`).test(manual)) give(f, ALL);
  }
  return given;
}

const ENDS = ["", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.mjs", "/index.cjs"];
/** The file that `path` names in an import, with or without its ending. */
const fileAt = (path: string, has: (path: string) => boolean): string | undefined => [path, path.replace(/\.[cm]?jsx?$/, "")].flatMap((p) => ENDS.map((end) => posix.normalize(p + end))).find(has);

/** The source file of an entry: itself, or the one that a build makes it from. */
const entryFile = (path: string, files: ReadonlySet<string>, r: Pick<Rewrite, "root" | "plan">): string | undefined =>
  fileAt(path, (p) => files.has(p)) ?? sourceOf(posix.normalize(path).replace(/(^|\/)(?:dist|build|out)\//, "$1lib/"), (p) => files.has(p)) ?? (r.plan.folders === undefined ? undefined : fileAt(path, (p) => existsSync(join(r.root, p)) && !/(?:^|\/)(?:dist|build|out|lib)\//.test(p)));

interface Module {
  /** Whether it gives anything to others in a way that is seen here. */
  exports: boolean;
  /** `passes`: the names that others take from this file come from there: `export * from`. */
  gives: Gift[];
  /** What comes out of its functions and classes: `return new Parser()`, `this.users = new Users()`, `extends Base`. */
  results: Gift[];
  /** Files and packages that it loads. */
  loads: string[];
  /** It loads a file whose name it works out. */
  open: boolean;
}
type Gift = From & { passes?: true };

/** Calls that put what they get into another object. */
const PUTS_INTO = /(?:^|\.)(?:assign|setPrototypeOf|definePropert(?:y|ies)|inherits|mixin|extend|merge)$/i;

function moduleOf(file: string, text: string): Module {
  const ts = compiler();
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const out: Module = { exports: false, gives: [], results: [], loads: [], open: false };
  /** What a name of this file stands for, when it comes from another one. */
  const names = new Map<string, From[]>();
  const learn = (name: string, of: readonly From[]): void => void (of.length > 0 && names.set(name, [...(names.get(name) ?? []), ...of]));
  const nameOf = (n: ts.Node | undefined): string | undefined => (n !== undefined && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) ? n.text : undefined);
  const loading = (n: ts.Node): n is ts.CallExpression => ts.isCallExpression(n) && n.arguments.length === 1 && /^(?:require|import)$/.test(n.expression.getText(source));
  const required = (n: ts.Node): string | undefined => (loading(n) && ts.isStringLiteralLike(n.arguments[0]!) ? n.arguments[0].text : undefined);
  const partOf = (of: readonly From[], name: string): From[] => of.map((x) => (x.name === ALL && x.made === undefined && x.result === undefined && !/^(?:default|exports)$/.test(name) ? { ...x, name } : x));
  /** What an expression hands on. The body of a function hands on nothing. */
  const handedOn = (n: ts.Node): From[] => {
    const from = required(n);
    if (from !== undefined) return [{ from, name: ALL }];
    if (ts.isIdentifier(n)) return names.get(n.text) ?? [];
    if (ts.isPropertyAccessExpression(n)) return partOf(handedOn(n.expression), n.name.text);
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return [];
    if (ts.isPropertyAssignment(n)) return handedOn(n.initializer);
    const of: From[] = [];
    n.forEachChild((c) => void of.push(...handedOn(c)));
    return of;
  };
  /** What the value of an expression consists of. A function that is only called to get it is no part of it. */
  const valueOf = (n: ts.Node): From[] => {
    const from = required(n);
    if (from !== undefined) return [{ from, name: ALL }];
    if (ts.isIdentifier(n)) return names.get(n.text) ?? [];
    if (ts.isNewExpression(n)) return [...handedOn(n.expression).map((x) => ({ ...x, made: true as const })), ...(n.arguments ?? []).flatMap(valueOf).filter((x) => x.made)];
    if (ts.isCallExpression(n)) {
      const called = handedOn(n.expression).map(({ from: f, name }): From => ({ from: f, name, result: true }));
      return [...called, ...n.arguments.flatMap(valueOf).filter((x) => x.made ?? x.result ?? /^(?:Object|Promise)\./.test(n.expression.getText(source)))];
    }
    // `x.length` of an object says nothing about its class.
    if (ts.isPropertyAccessExpression(n)) return partOf(valueOf(n.expression).filter((x) => x.made === undefined && x.result === undefined), n.name.text);
    if (ts.isElementAccessExpression(n)) return valueOf(n.expression);
    if (ts.isConditionalExpression(n)) return [n.whenTrue, n.whenFalse].flatMap(valueOf);
    if (ts.isBinaryExpression(n)) return /^(?:\|\||&&|\?\?|,|=)$/.test(n.operatorToken.getText(source)) ? [n.left, n.right].flatMap(valueOf) : [];
    if (ts.isShorthandPropertyAssignment(n)) return names.get(n.name.text) ?? [];
    if (ts.isPropertyAssignment(n)) return valueOf(n.initializer);
    const parts = ts.isObjectLiteralExpression(n) || ts.isArrayLiteralExpression(n) || ts.isParenthesizedExpression(n) || ts.isAwaitExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isSpreadElement(n) || ts.isSpreadAssignment(n);
    const of: From[] = [];
    if (parts) n.forEachChild((c) => void of.push(...valueOf(c)));
    return of;
  };
  const isExports = (n: ts.Node): boolean => /^(?:module\.)?exports(?:$|[.[])/.test(n.getText(source));
  const give = (all: readonly Module["gives"][number][]): void => {
    out.exports = true;
    out.gives.push(...all);
  };
  /** Names of properties that only their class may use. */
  const own = new Set<string>();
  const isPrivate = (n: ts.Node): boolean => ts.canHaveModifiers(n) && ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword) === true;
  const isOwn = (name: ts.Node): boolean => ((t) => /^[_#]/.test(t) || own.has(t))(name.getText(source));
  const visit = (n: ts.Node): void => {
    const from = required(n);
    if (from !== undefined) out.loads.push(from);
    else if (loading(n)) out.open = true;
    if (ts.isImportDeclaration(n)) {
      const spec = nameOf(n.moduleSpecifier)!;
      out.loads.push(spec);
      const { name, namedBindings } = n.importClause ?? {};
      for (const local of [name, namedBindings !== undefined && ts.isNamespaceImport(namedBindings) ? namedBindings.name : undefined]) if (local !== undefined) learn(local.text, [{ from: spec, name: ALL }]);
      if (namedBindings !== undefined && ts.isNamedImports(namedBindings)) for (const e of namedBindings.elements) learn(e.name.text, [{ from: spec, name: nameOf(e.propertyName) ?? e.name.text }]);
    } else if (ts.isVariableDeclaration(n) && n.initializer !== undefined) {
      const of = valueOf(n.initializer);
      if (ts.isIdentifier(n.name)) learn(n.name.text, of);
      else if (ts.isObjectBindingPattern(n.name)) for (const e of n.name.elements) if (ts.isIdentifier(e.name)) learn(e.name.text, partOf(of, nameOf(e.propertyName) ?? e.name.text));
    } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) learn(n.left.text, valueOf(n.right));
    if (isPrivate(n) && (ts.isPropertyDeclaration(n) || ts.isParameter(n))) own.add(n.name.getText(source));
    n.forEachChild(visit);
  };
  visit(source);
  const read = (n: ts.Node): void => {
    // Whoever has a function or a class of this file gets what these lines name.
    if ((ts.isReturnStatement(n) || ts.isYieldExpression(n)) && n.expression !== undefined) out.results.push(...valueOf(n.expression));
    else if (ts.isArrowFunction(n) && !ts.isBlock(n.body)) out.results.push(...valueOf(n.body));
    else if ((ts.isPropertyDeclaration(n) || (ts.isParameter(n) && ts.getModifiers(n) !== undefined)) && n.initializer !== undefined && !isOwn(n.name)) out.results.push(...valueOf(n.initializer));
    else if (ts.isHeritageClause(n) && n.token === ts.SyntaxKind.ExtendsKeyword) out.results.push(...n.types.flatMap((t) => handedOn(t.expression)));
    else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left) && !isOwn(n.left.name)) out.results.push(...valueOf(n.right));
    else if (ts.isCallExpression(n) && PUTS_INTO.test(n.expression.getText(source))) out.results.push(...n.arguments.flatMap(handedOn));
    if (ts.isExportDeclaration(n)) {
      const spec = nameOf(n.moduleSpecifier);
      if (spec !== undefined) out.loads.push(spec);
      const named = n.exportClause !== undefined && ts.isNamedExports(n.exportClause) ? n.exportClause.elements.map((e) => nameOf(e.propertyName) ?? e.name.text) : undefined;
      if (spec === undefined) give((named ?? []).flatMap((x) => names.get(x) ?? []));
      else give(named === undefined ? [{ from: spec, name: ALL, ...(n.exportClause === undefined ? { passes: true as const } : {}) }] : named.map((name) => ({ from: spec, name: name === "default" ? ALL : name })));
    } else if (ts.isExportAssignment(n)) give(handedOn(n.expression));
    else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && isExports(n.left)) give(handedOn(n.right));
    else if (ts.isCallExpression(n) && n.arguments.some(isExports)) {
      // `Object.assign(module.exports, x)`, and what compilers write.
      const all: From[] = [];
      const deep = (x: ts.Node): void => (all.push(...handedOn(x)), x.forEachChild(deep));
      n.arguments.forEach(deep);
      give(all);
    } else if (ts.canHaveModifiers(n) && ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) give(ts.isVariableStatement(n) ? n.declarationList.declarations.flatMap((d) => (d.initializer === undefined ? [] : handedOn(d.initializer))) : []);
    n.forEachChild(read);
  };
  read(source);
  return out;
}

// ---------------------------------------------------------------------------
// Python

const isHidden = (word: string): boolean => /^_(?!_)/.test(word);
const pathHides = (file: string): boolean => file.replace(/\.py$/, "").split("/").some(isHidden);

/** The names in `__all__`. A list that the module goes on changing is not known. */
function listedIn(text: string): string[] | undefined {
  const m = /^__all__\s*(?::[^=\n]+)?=\s*(?:\[([^\]]*)\]|\(([^)]*)\))[ \t]*(?:#.*)?$/m.exec(text);
  return m === null || /^__all__\s*(?:\+=|\.)/m.test(text) ? undefined : [...(m[1] ?? m[2] ?? "").matchAll(/["'](\w+)["']/g)].map((x) => x[1]!);
}

/** A name with `_` in front, or one that the module does not list in `__all__`, unless other files or functions give it to users. */
function ownOfPython(file: string, symbol: string, files: ReadonlySet<string>, read: (path: string) => string): boolean {
  const [name = "", ...members] = symbol.split(".");
  if (members.some(isHidden)) return true;
  const unlisted = listedIn(read(file))?.includes(name) === false;
  if (!unlisted && !isHidden(name) && !pathHides(file)) return false;
  const module = posix.basename(/(?:^|\/)__init__\.py$/.test(file) ? posix.dirname(file) : file, ".py");
  const byName = new RegExp(`\\bimport\\s+(?:\\([^)]*|[^\\n#]*)\\b${name}\\b`);
  const said = new RegExp(`^${name}\\s*=|["']${name}["']`, "m");
  const all = new RegExp(`^[ \\t]*from[ \\t]+\\S*\\b${module}[ \\t]+import[ \\t]+\\*`, "m");
  const others = [...files].filter((f) => f !== file && f.endsWith(".py"));
  const gives = (f: string): boolean => {
    const text = read(f).replace(/\\\r?\n/g, " ");
    // A package gives out what its __init__.py names; another module only what stands in its own list.
    if (f.endsWith("__init__.py") && file.startsWith(posix.dirname(f) === "." ? "" : `${posix.dirname(f)}/`)) return byName.test(text) || said.test(text) || (!unlisted && !isHidden(name) && all.test(text));
    return !pathHides(f) && byName.test(text) && listedIn(text)?.includes(name) === true;
  };
  return !others.some(gives) && !([file, ...others].some((f) => read(f).includes(name) && comesOut(name, read(f))) && new RegExp(`^[ \\t]*class[ \\t]+${name}\\b`, "m").test(read(file)));
}

/** Whether users get objects of a class: a function returns one, an object or a module holds one, or another class is built on it. */
function comesOut(name: string, text: string): boolean {
  const made = `\\b${name}\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\)`;
  const kept = [...text.matchAll(new RegExp(`\\b(\\w+)[ \\t]*(?::[^=\\n]+)?=[ \\t]*${made}`, "g"))].map((m) => m[1]!);
  const ways = [
    `\\b(?:return|yield)\\b[^\\n#]*${made}[ \\t]*(?:$|[,)\\]}#]|(?:if|else|or|for)\\b)`,
    ...(kept.length === 0 ? [] : [`\\b(?:return|yield)[ \\t]+(?:${kept.join("|")})[ \\t]*(?:$|[,#])`]),
    `\\bself\\.(?!_)\\w+[^\\n=]*=[ \\t]*${made}`,
    `^[ \\t]*(?:async[ \\t]+)?def[ \\t]+\\w+\\((?:[^()]|\\([^()]*\\))*\\)[ \\t]*->[^:\\n]*\\b${name}\\b`,
    `^[ \\t]*class[ \\t]+\\w+[ \\t]*\\([^)]*\\b${name}\\b`,
  ];
  /** The function or the class that a place belongs to. What a hidden one does with an object, users do not see. */
  const ownerAt = (end: number): string => [...text.slice(0, end).matchAll(/^[ \t]*(?:async[ \t]+)?(?:def|class)[ \t]+(\w+)/gm)].at(-1)?.[1] ?? "";
  return new RegExp(`^(?!_)\\w+[ \\t]*(?::[^=\\n]+)?=[ \\t]*${made}`, "m").test(text) || ways.some((way) => [...text.matchAll(new RegExp(way, "gm"))].some((m) => !isHidden(ownerAt(m.index + m[0].length))));
}
