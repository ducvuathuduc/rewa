import type * as ts from "typescript";
import { goName } from "../adapters/lang/go.js";
import { compiler } from "../compiler.js";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import type { CanonicalType } from "../engine/types.js";

export type Param = {
  name: string;
  type: string;
  optional: boolean;
  rest: boolean;
  properties: string[];
  fields?: Field[];
  /** Every value of a parameter declared as a union of literals, aliases resolved. */
  literals?: (string | number | boolean | null)[];
  /** What every value of a named type is: `type Value = "a" | `${number}h`` is always a string. */
  base?: "string" | "number" | "boolean";
  /** What the compiler says one argument takes, as far as JSON can write it (types.ts); it decides over everything above. */
  form?: CanonicalType;
};
export type Field = { name: string; type: string; optional: boolean; literals?: Param["literals"] };
export type Binding = {
  api: string;
  symbol: string;
  file: string;
  target: string;
  params?: Param[];
  /** The file and export name that declare it, when a barrel re-exports it. */
  declared?: { file: string; symbol: string };
};
export type Sources = Map<string, string>;
type Exported = { params?: Param[]; file: string; typeOnly?: true; enumeration?: true; failure?: true; symbol?: string };

export function snapshot(root: string, check = (path: string) => path) {
  const files: Sources = new Map();
  let size = 0;
  function visit(dir: string, depth: number) {
    if (depth > 20) throw Error("Source nesting limit exceeded");
    for (const f of readdirSync(check(join(root, dir)), {
      withFileTypes: true,
    })) {
      if (
        f.name.startsWith(".") ||
        [
          "node_modules",
          "coverage",
          "vendor",
          "dist",
          "build",
          "go-port",
          "target",
          "out",
        ].includes(f.name)
      )
        continue;
      const name = posix.join(dir, f.name);
      if (f.isSymbolicLink())
        throw Error("Linked source is not supported: " + name);
      if (f.isDirectory()) {
        visit(name, depth + 1);
        continue;
      }
      if (
        !/^(package\.json|README\.md|(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock)|(?:fixtures?|examples?|testdata)\/.+\.json5?|(?:public|views|templates|static)\/.+\.(?:html|eta|txt|css))$/i.test(
          name,
        ) &&
        (!/\.[cm]?tsx?$/.test(name) || /\.d\.[cm]?ts$/.test(name))
      )
        continue;
      const path = check(join(root, name)),
        stat = lstatSync(path);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > 2 ** 20 ||
        (size += stat.size) > 16 * 2 ** 20 ||
        files.size >= 2000
      )
        throw Error("Unsupported source file or project size: " + name);
      files.set(name, readFileSync(path, "utf8"));
    }
  }
  visit("", 0);
  const digest = createHash("sha256")
    .update(
      JSON.stringify(
        [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    )
    .digest("hex");
  return { files, digest };
}

export function resolveFile(files: Sources, path: string) {
  const p = posix.normalize(path).replace(/\.(?:d\.)?[cm]?[jt]sx?$/, "");
  return [p, posix.join(p, "index")]
    .flatMap((s) => [".ts", ".mts", ".cts", ".tsx"].map((ext) => s + ext))
    .find((s) => files.has(s));
}

function conditions(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (!value || typeof value !== "object") return [];
  return Object.values(value).flatMap(conditions);
}

/** Where a parameter's type node sits, for `resolveTypes`. */
const typeSpans = new WeakMap<Param, { file: string; pos: number; end: number }>();

/**
 * Resolves the parameter types the text alone does not show: an alias from
 * another module, `keyof typeof table`, an imported options interface. One
 * in-memory Program without the standard library; types that need it stay as
 * written.
 */
function resolveTypes(files: Sources, params: Param[]) {
  const ts = compiler();
  const named = params.filter((p) => {
    const span = typeSpans.get(p);
    return span && /[A-Z'"\x60]|keyof|typeof/.test(files.get(span.file)!.slice(span.pos, span.end));
  });
  if (!named.length) return;
  const at = (f: string) => "/" + f,
    text = (f: string) => files.get(f.replace(/^\//, ""));
  const options: ts.CompilerOptions = {
    noLib: true,
    noEmit: true,
    strict: true,
    types: [],
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
  };
  const host: ts.CompilerHost = {
    getSourceFile: (f, v) => {
      const t = text(f);
      return t === undefined ? undefined : ts.createSourceFile(f, t, v, true);
    },
    fileExists: (f) => text(f) !== undefined,
    readFile: text,
    getDefaultLibFileName: () => "/lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  const program = ts.createProgram(
    [...new Set(named.map((p) => at(typeSpans.get(p)!.file)))],
    options,
    host,
  );
  const checker = program.getTypeChecker();
  const literalsOf = (type: ts.Type): Param["literals"] => {
    const members = (type.isUnion() ? type.types : [type]).filter(
      (m) => !(m.flags & ts.TypeFlags.Undefined),
    );
    const values = members.map((m) =>
      m.isStringLiteral() || m.isNumberLiteral()
        ? m.value
        : m.flags & ts.TypeFlags.BooleanLiteral
          ? checker.typeToString(m) === "true"
          : m.flags & ts.TypeFlags.Null
            ? null
            : undefined,
    );
    return values.length && values.every((v) => v !== undefined) && values.some((v) => v !== null && typeof v !== "boolean")
      ? (values as Param["literals"])
      : undefined;
  };
  const baseOf = (type: ts.Type): Param["base"] => {
    const members = (type.isUnion() ? type.types : [type]).filter((m) => !(m.flags & ts.TypeFlags.Undefined));
    const all = (flag: ts.TypeFlags) => members.length > 0 && members.every((m) => m.flags & flag);
    return all(ts.TypeFlags.StringLike) ? "string" : all(ts.TypeFlags.NumberLike) ? "number" : all(ts.TypeFlags.BooleanLike) ? "boolean" : undefined;
  };
  for (const p of named) {
    const span = typeSpans.get(p)!;
    let node: ts.Node | undefined;
    const find = (n: ts.Node): void => {
      if (n.pos === span.pos && n.end === span.end && ts.isTypeNode(n)) node ??= n;
      else if (n.pos <= span.pos && n.end >= span.end) ts.forEachChild(n, find);
    };
    find(program.getSourceFile(at(span.file))!);
    if (!node) continue;
    const type = checker.getTypeFromTypeNode(node as ts.TypeNode);
    const literals = literalsOf(type);
    if (literals) {
      p.literals = literals;
      continue;
    }
    const base = p.rest ? undefined : baseOf(type);
    if (base) {
      p.base = base;
      continue;
    }
    // Only shapes the package itself declares; never a library type.
    const owners = type.getSymbol()?.declarations ?? [];
    const shape =
      owners.length > 0 && owners.every((d) => ts.isInterfaceDeclaration(d) || ts.isTypeLiteralNode(d));
    if (!shape || type.getCallSignatures().length) continue;
    const fields = type.getProperties().flatMap((s): Field[] => {
      const d = s.valueDeclaration;
      if (!d || !ts.isPropertySignature(d)) return [];
      const known = literalsOf(checker.getTypeOfSymbol(s));
      return [{
        name: s.getName(),
        type: d.type?.getText() ?? "unknown",
        optional: !!(s.flags & ts.SymbolFlags.Optional),
        ...(known ? { literals: known } : {}),
      }];
    });
    if (fields.length) p.fields = fields;
  }
}

function parameters(
  fn: ts.SignatureDeclaration,
  source: ts.SourceFile,
): Param[] {
  const ts = compiler();
  return fn.parameters.map((p) => {
    const name = p.name.getText(source);
    const props = new Set<string>();
    function walk(n: ts.Node) {
      if (
        ts.isPropertyAccessExpression(n) &&
        ts.isIdentifier(n.expression) &&
        n.expression.text === name
      )
        props.add(n.name.text);
      ts.forEachChild(n, walk);
    }
    walk(fn);
    const declared = p.type?.getText(source);
    const alias = source.statements.find(
      (n) =>
        (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) &&
        n.name.text === declared,
    );
    const shape =
      alias && ts.isInterfaceDeclaration(alias)
        ? alias
        : alias && ts.isTypeAliasDeclaration(alias)
          ? alias.type
          : p.type;
    const fields =
      shape && (ts.isInterfaceDeclaration(shape) || ts.isTypeLiteralNode(shape))
        ? shape.members.filter(ts.isPropertySignature).flatMap((field) =>
            ts.isIdentifier(field.name) || ts.isStringLiteral(field.name)
              ? [
                  {
                    name: field.name.text,
                    type: field.type?.getText(source) ?? "unknown",
                    optional: !!field.questionToken,
                  },
                ]
              : [],
          )
        : [];
    const param: Param = {
      name,
      ...(fields.length ? { fields } : {}),
      type:
        declared ??
        (p.initializer && ts.isNumericLiteral(p.initializer)
          ? "number"
          : "unknown"),
      optional: !!p.questionToken || !!p.initializer,
      rest: !!p.dotDotDotToken,
      properties: [...props],
    };
    if (p.type)
      typeSpans.set(param, { file: source.fileName, pos: p.type.pos, end: p.type.end });
    return param;
  });
}

/** False for an app or a folder of scripts whose package.json names no entry: nothing says which of its functions are public. */
export const hasEntry = (files: Sources): boolean => !entriesOf(files).none;

function entriesOf(files: Sources) {
  const pkg = JSON.parse(files.get("package.json") ?? "{}");
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg))
    throw Error("Invalid package.json");
  const entries: Record<string, string> = {};
  const unresolved: string[] = [];
  const raw = pkg.exports;
  const subkeys = Object.keys(raw ?? {}).filter((k) => k.startsWith("."));
  const paths = subkeys.length ? subkeys : ["."];
  for (const path of paths) {
    if (path === "./package.json") continue;
    if (path.includes("*")) {
      unresolved.push(path);
      continue;
    }
    const hints = conditions(subkeys.length ? raw[path] : raw);
    if (path === ".")
      hints.push(...conditions([pkg.source, pkg.module, pkg.main, pkg.types]));
    const stem = path === "." ? "index" : path.slice(2);
    // A declared entry is the public API. Map it to its TypeScript source
    // (dist|lib|build|out -> src, or src/<basename>), but never fall back to
    // the conventional barrel: that would check a different API.
    const choices = hints.length
      ? hints.flatMap((s) => [
          s,
          s.replace(/^(\.\/)?(dist|lib|build|out)\//, "src/"),
          "src/" + posix.basename(s).replace(/\.(?:d\.)?[cm]?[jt]sx?$/, ""),
        ])
      : ["src/" + stem, stem];
    const result = choices.map((c) => resolveFile(files, c)).find(Boolean);
    if (!result)
      unresolved.push(hints.length ? `${path} (declared ${hints[0]})` : path);
    else entries[path] = result;
  }
  const commandOnly =
    !!pkg.bin &&
    !pkg.main &&
    !pkg.exports &&
    !pkg.module &&
    !pkg.source &&
    !entries["."];
  if (commandOnly) {
    const at = unresolved.findIndex((u) => u === "." || u.startsWith(". (declared "));
    if (at >= 0) unresolved.splice(at, 1);
  }
  const none = !Object.keys(entries).length && !subkeys.length && !commandOnly && !unresolved.some((u) => u.includes(" (declared "));
  return { pkg, entries, unresolved, commandOnly, none };
}

/** `class NotFoundError extends Error`, or extends another class with such a name. */
const isErrorClass = (ts: typeof import("typescript"), n: ts.ClassDeclaration): boolean => {
  const base = n.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
  return base !== undefined && ts.isIdentifier(base) && /(?:Error|Exception)$/.test(base.text);
};

export function analyze(files: Sources) {
  const ts = compiler();
  const { pkg, entries, unresolved, commandOnly, none } = entriesOf(files);
  if (none)
    throw Error('No TypeScript package entry found: name it in package.json ("main": "src/index.ts"), or check one function with --unit <file>#<name>');
  const bindings: Binding[] = [];
  // Exported names with no runtime value: a type alias or an interface.
  const types: string[] = [];
  // A port writes an enum as a type of its own, so there is no value of that name to look up.
  const enums: { api: string; file: string; symbol: string }[] = [];
  // Error classes: the calls that throw them show what they are.
  const errors: { api: string; file: string; symbol: string }[] = [];
  const targets = new Set<string>();
  function scan(
    file: string,
    seen: Set<string>,
  ): Map<string, Exported> {
    if (seen.has(file)) {
      unresolved.push("cyclic export " + file);
      return new Map();
    }
    const next = new Set([...seen, file]);
    const text = files.get(file)!;
    if (
      ts
        .transpileModule(text, {
          fileName: file,
          reportDiagnostics: true,
          compilerOptions: {
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.Preserve,
          },
        })
        .diagnostics?.some((d) => d.category === ts.DiagnosticCategory.Error)
    )
      throw Error("Cannot parse " + file);
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const values = new Map<string, Exported>();
    const declared = new Map<ts.Statement, string[]>();
    const result = new Map<string, Exported>();
    const imports = new Map<string, { from: string; name: string }>();
    const same: [string, string][] = [];
    for (const n of sf.statements) {
      const mods = ts.canHaveModifiers(n) ? ts.getModifiers(n) : undefined;
      // `declare` statements and overload signatures have no runtime value.
      if (mods?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) continue;
      if (ts.isFunctionDeclaration(n) && !n.body) continue;
      const exposed = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      function add(name: string, params?: Param[]) {
        values.set(name, { file, params });
        if (exposed) declared.set(n, [...(declared.get(n) ?? []), name]);
      }
      if (ts.isFunctionDeclaration(n) && n.body)
        add(n.name?.text ?? "default", parameters(n, sf));
      else if (ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n)) {
        // A value of the same name is what a caller sees at run time.
        if (!values.has(n.name.text)) {
          values.set(n.name.text, { file, typeOnly: true });
          if (exposed) declared.set(n, [n.name.text]);
        }
      } else if (ts.isImportDeclaration(n)) {
        const spec = ts.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : "";
        const from = spec.startsWith(".")
          ? resolveFile(files, posix.join(posix.dirname(file), spec))
          : undefined;
        if (!from || next.has(from)) continue;
        const names = n.importClause?.namedBindings;
        if (n.importClause?.name) imports.set(n.importClause.name.text, { from, name: "default" });
        if (names && ts.isNamedImports(names))
          for (const el of names.elements)
            imports.set(el.name.text, { from, name: (el.propertyName ?? el.name).text });
      }
      else if (ts.isVariableStatement(n))
        for (const v of n.declarationList.declarations) {
          if (!ts.isIdentifier(v.name)) {
            if (exposed) unresolved.push(v.name.getText(sf));
            continue;
          }
          const init = v.initializer;
          if (init && ts.isIdentifier(init)) same.push([v.name.text, init.text]);
          add(
            v.name.text,
            init && (ts.isFunctionExpression(init) || ts.isArrowFunction(init))
              ? parameters(init, sf)
              : undefined,
          );
        }
      else if (ts.isEnumDeclaration(n)) {
        values.set(n.name.text, { file, enumeration: true });
        if (exposed) declared.set(n, [n.name.text]);
      } else if (ts.isClassDeclaration(n) && isErrorClass(ts, n)) {
        const name = n.name?.text ?? "default";
        values.set(name, { file, failure: true });
        if (exposed) declared.set(n, [name]);
      } else if (exposed && ts.isClassDeclaration(n))
        add(n.name?.text ?? "default");
      else if (exposed && !ts.isExportDeclaration(n))
        unresolved.push(n.getText(sf).slice(0, 100));
    }
    // `export const b = a`: b takes what a takes.
    for (const [name, of] of same) {
      const from = imports.get(of);
      const params = (values.get(of) ?? (from ? scan(from.from, next).get(from.name) : undefined))?.params;
      if (params) values.set(name, { file, params: params.map((p) => ({ ...p })) });
    }
    for (const n of sf.statements) {
      for (const name of declared.get(n) ?? []) {
        const isDefault =
          ts.canHaveModifiers(n) &&
          ts
            .getModifiers(n)
            ?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
        result.set(isDefault ? "default" : name, values.get(name)!);
      }
      if (ts.isExportAssignment(n)) {
        const fn = n.expression;
        result.set(
          "default",
          values.get(fn.getText(sf)) ?? {
            file,
            params:
              ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)
                ? parameters(fn, sf)
                : undefined,
          },
        );
      }
      if (!ts.isExportDeclaration(n) || n.isTypeOnly) continue;
      const spec =
        n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)
          ? n.moduleSpecifier.text
          : "";
      const other =
        spec && spec.startsWith(".")
          ? resolveFile(files, posix.join(posix.dirname(file), spec))
          : undefined;
      if (spec && !other) {
        unresolved.push(spec);
        continue;
      }
      const refs = other ? scan(other, next) : values;
      if (!n.exportClause) {
        for (const [name, v] of refs)
          if (name !== "default" && !(v.typeOnly && result.has(name))) result.set(name, v);
      } else if (ts.isNamedExports(n.exportClause)) {
        for (const item of n.exportClause.elements) {
          const key = item.propertyName?.text ?? item.name.text;
          const from = other ? undefined : imports.get(key);
          if (!item.isTypeOnly)
            result.set(
              item.name.text,
              refs.get(key) ??
                (from ? scan(from.from, next).get(from.name) : undefined) ?? { file: other || file },
            );
        }
      } else result.set(n.exportClause.name.text, { file: other || file });
    }
    for (const [name, v] of result) if (v.file === file && v.symbol === undefined) result.set(name, { ...v, symbol: name });
    return result;
  }
  // If no configured subpath resolved, diagnose the conventional source
  // barrel too, but never silently expose it as a public root.
  if (!Object.keys(entries).length && files.has("src/index.ts"))
    scan("src/index.ts", new Set());
  for (const [path, file] of Object.entries(entries)) {
    for (const [symbol, info] of scan(file, new Set())) {
      const api = path === "." ? symbol : path + "#" + symbol;
      if (info.typeOnly) {
        types.push(api);
        continue;
      }
      if (info.enumeration) {
        enums.push({ api, file, symbol });
        continue;
      }
      if (info.failure) {
        errors.push({ api, file, symbol });
        continue;
      }
      let target = goName(symbol);
      if (targets.has(target)) target = goName(path) + target;
      if (!/^[A-Z]/.test(target) || targets.has(target)) unresolved.push(api);
      targets.add(target);
      bindings.push({
        api,
        symbol,
        target,
        file,
        params: info.params,
        ...(info.file !== file && info.symbol !== undefined ? { declared: { file: info.file, symbol: info.symbol } } : {}),
      });
    }
  }
  resolveTypes(files, bindings.flatMap((b) => b.params ?? []));
  if (
    pkg.bin !== undefined &&
    !(typeof pkg.bin === "string" && typeof pkg.name === "string") &&
    !(
      pkg.bin &&
      typeof pkg.bin === "object" &&
      !Array.isArray(pkg.bin) &&
      Object.values(pkg.bin).every((v) => typeof v === "string")
    )
  )
    throw Error("Invalid package bin");
  const bins =
    typeof pkg.bin === "string"
      ? [String(pkg.name).split("/").pop()!]
      : Object.keys(pkg.bin ?? {});
  if (bins.some((b) => !b || bindings.some((x) => x.api === "cli:" + b)))
    throw Error("Ambiguous command name");
  const commands: Record<string, string> = {};
  for (const name of bins) {
    const path = typeof pkg.bin === "string" ? pkg.bin : pkg.bin[name];
    if (!/^[a-zA-Z0-9][\w.-]*$/.test(name)) {
      unresolved.push("cli:" + name);
      continue;
    }
    const candidate = [
      path,
      path.replace(/^(\.\/)?(dist|lib|build|out)\//, "src/"),
      "src/bin/" + name,
      "src/" + name + "-bin",
      ...(bins.length === 1 ? ["src/cli", "cli"] : []),
    ]
      .map((s) => resolveFile(files, s))
      .find(Boolean);
    if (candidate) commands[name] = candidate;
  }
  const runtime = [...files].filter(
    ([f]) => /\.[cm]?ts$/.test(f) && !/(?:test|spec)\.[cm]?ts$/.test(f),
  );
  const text = runtime.map(([, s]) => s).join("\n");
  const routes = [
    ...new Set(
      Array.from(
        text.matchAll(
          /\.\s*(get|put|patch|post|delete|options|head)\(\s*['"`]([/*][^'"`]*)['"`]/gi,
        ),
        (m) => m[1].toUpperCase() + " " + m[2],
      ),
    ),
  ];
  const service =
    commandOnly &&
    bins.length === 1 &&
    !!commands[bins[0]] &&
    /\.listen\s*\(/.test(text) &&
    routes.length > 0;
  return {
    entry: entries["."] ?? Object.values(entries)[0] ?? commands[bins[0]],
    runtime: service ? "http" : "package",
    dependencies: Object.keys(pkg.dependencies ?? {}),
    routes,
    entries,
    bindings,
    exports: bindings.map((b) => b.api),
    ...(types.length ? { types } : {}),
    ...(enums.length ? { enums } : {}),
    ...(errors.length ? { errors } : {}),
    bins,
    commands,
    unresolved,
    next: "Implement every public entry in go-port, then run gate on go-port.",
  };
}
export function packagePlan(root: string, check?: (path: string) => string) {
  return analyze(snapshot(root, check).files);
}
