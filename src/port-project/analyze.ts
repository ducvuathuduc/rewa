import type * as ts from "typescript";
import { compiler } from "../compiler.js";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";

export type Param = {
  name: string;
  type: string;
  optional: boolean;
  rest: boolean;
  properties: string[];
  fields?: { name: string; type: string; optional: boolean }[];
};
export type Binding = {
  api: string;
  symbol: string;
  file: string;
  target: string;
  params?: Param[];
};
export type Sources = Map<string, string>;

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

function exportedName(name: string) {
  return name
    .split(/[^a-zA-Z0-9]+/)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("");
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
    return {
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
  });
}

export function analyze(files: Sources) {
  const ts = compiler();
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
  if (!Object.keys(entries).length && !subkeys.length && !commandOnly && !unresolved.some((u) => u.includes(" (declared ")))
    throw Error("No TypeScript package entry found");
  const bindings: Binding[] = [];
  const targets = new Set<string>();
  function scan(
    file: string,
    seen: Set<string>,
  ): Map<string, { params?: Param[]; file: string }> {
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
    const values = new Map<string, { params?: Param[]; file: string }>();
    const declared = new Map<ts.Statement, string[]>();
    const result = new Map<string, { params?: Param[]; file: string }>();
    const types = new Set<string>();
    for (const n of sf.statements) {
      const mods = ts.canHaveModifiers(n) ? ts.getModifiers(n) : undefined;
      // `declare` statements and overload signatures have no runtime value.
      if (mods?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) continue;
      if (ts.isFunctionDeclaration(n) && !n.body) continue;
      const exposed = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
      function add(name: string, params?: Param[]) {
        const v = { file, params };
        values.set(name, v);
        if (exposed) declared.set(n, [...(declared.get(n) ?? []), name]);
      }
      if (ts.isFunctionDeclaration(n) && n.body)
        add(n.name?.text ?? "default", parameters(n, sf));
      else if (ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n))
        types.add(n.name.text);
      else if (ts.isVariableStatement(n))
        for (const v of n.declarationList.declarations) {
          if (!ts.isIdentifier(v.name)) {
            if (exposed) unresolved.push(v.name.getText(sf));
            continue;
          }
          const init = v.initializer;
          add(
            v.name.text,
            init && (ts.isFunctionExpression(init) || ts.isArrowFunction(init))
              ? parameters(init, sf)
              : undefined,
          );
        }
      else if (exposed && (ts.isEnumDeclaration(n) || ts.isClassDeclaration(n)))
        add(n.name?.text ?? "default");
      else if (exposed && !ts.isExportDeclaration(n))
        unresolved.push(n.getText(sf).slice(0, 100));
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
          if (name !== "default") result.set(name, v);
      } else if (ts.isNamedExports(n.exportClause)) {
        for (const item of n.exportClause.elements) {
          const key = item.propertyName?.text ?? item.name.text;
          if (!item.isTypeOnly && (spec || !types.has(key)))
            result.set(
              item.name.text,
              refs.get(key) ?? { file: other || file },
            );
        }
      } else result.set(n.exportClause.name.text, { file: other || file });
    }
    return result;
  }
  // If no configured subpath resolved, diagnose the conventional source
  // barrel too, but never silently expose it as a public root.
  if (!Object.keys(entries).length && files.has("src/index.ts"))
    scan("src/index.ts", new Set());
  for (const [path, file] of Object.entries(entries)) {
    for (const [symbol, info] of scan(file, new Set())) {
      const api = path === "." ? symbol : path + "#" + symbol;
      let target = exportedName(symbol);
      if (targets.has(target)) target = exportedName(path) + target;
      if (!/^[A-Z]/.test(target) || targets.has(target)) unresolved.push(api);
      targets.add(target);
      bindings.push({ api, symbol, target, file, params: info.params });
    }
  }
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
    bins,
    commands,
    unresolved,
    next: "Implement every public entry in go-port. With trusted verification, generate_go_tests records the original package, then verify_go_port checks the implementation.",
  };
}
export function packagePlan(root: string, check?: (path: string) => string) {
  return analyze(snapshot(root, check).files);
}
