// Dart as a language kit (see kit.ts). The kit writes a main.dart that imports
// every library of the program and compiles it once, so compiler errors show at
// build time; the runner is harness/dart/runner.dart.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type LanguageKit, findTool, harnessDir } from "./kit.js";

const tool = (): string => findTool("dart", { variable: "DART_SDK", sub: "bin" });
/** A part of another library, or one that only runs in a browser or in Flutter. */
const NOT_ALONE = /^\s*part\s+of\b|^\s*import\s+['"](?:dart:(?:html|js\w*|web\w*|indexed_db|svg|ui)|package:(?:web|flutter)\/)/m;
const addressOf = (path: string): string => pathToFileURL(path).href;

/** Where packages are: the list `dart pub get` made, or one that knows only this package. */
function packageConfig(root: string, out: string, name: string, pubspec: string): string {
  const own = join(root, ".dart_tool", "package_config.json");
  if (existsSync(own)) return own;
  const version = /^\s*sdk:\s*['"]?[\^>=\s]*(\d+\.\d+)/m.exec(pubspec)?.[1];
  const file = join(out, "package_config.json");
  writeFileSync(file, JSON.stringify({ configVersion: 2, packages: [{ name, rootUri: addressOf(root), packageUri: "lib/", ...(version === undefined ? {} : { languageVersion: version }) }] }));
  return file;
}

/** `2|name` is a record with two fields without a name and one called name. */
function recordMaker(shape: string): string {
  const [count, names] = shape.split("|") as [string, string];
  const fields = [...Array<string>(Number(count)).fill(""), ...names.split(",").filter((n) => n !== "").map((n) => `${n}: `)].map((n, i) => `${n}v[${i}]`);
  return `'${shape}': (List v) => (${fields.join(", ")}${fields.length === 1 && names === "" ? "," : ""})`;
}

export const dart: LanguageKit = {
  id: "dart",
  title: "Dart",
  file: /\.dart$/,
  test: /(^|\/)(test|integration_test)\/|_test\.dart$/,
  manifest: /^pubspec\.yaml$/,
  toolchain: () => ({
    name: "dart",
    versionQuery: { command: tool(), args: ["--version"] },
    installHint: "Install the Dart SDK, version 3.4 or newer, from https://dart.dev/get-dart and put dart on PATH or set DART_SDK.",
    envVars: ["DART_SDK", "PUB_CACHE"],
  }),
  async prepare({ root, out, files, sh }) {
    const lib = files.filter((f) => f.startsWith("lib/"));
    const code = (lib.length > 0 ? lib : files).filter((f) => !NOT_ALONE.test(readFileSync(join(root, f), "utf8")));
    const pubspec = existsSync(join(root, "pubspec.yaml")) ? readFileSync(join(root, "pubspec.yaml"), "utf8") : "";
    const name = /^name:\s*['"]?(\w+)/m.exec(pubspec)?.[1] ?? "port";
    const packages = packageConfig(root, out, name, pubspec);
    // A library has one address: by package where its own code imports it that way.
    const address = (f: string): string => (f.startsWith("lib/") ? `package:${name}/${f.slice(4)}` : addressOf(join(root, f)));
    const table = (value: (f: string) => string): string => `{${code.map((f) => `${JSON.stringify(address(f))}: ${JSON.stringify(value(f)).replaceAll("$", "\\$")}`).join(", ")}}`;
    const program = join(out, "main.dill");
    const compile = async (shapes: readonly string[]): Promise<void> => {
      const imports = [`import '${addressOf(join(harnessDir("dart"), "runner.dart"))}';`, ...code.map((f, i) => `import '${address(f)}' as p${i};`)];
      writeFileSync(join(out, "main.dart"), `${imports.join("\n")}\n\nFuture<void> main(List<String> args) => run(args, ${table((f) => f)}, ${table((f) => join(root, f))}, {${shapes.map(recordMaker).join(", ")}});\n`);
      await sh(tool(), ["--suppress-analytics", "compile", "kernel", `--packages=${packages}`, join(out, "main.dart"), "-o", program], root);
    };
    await compile([]);
    const shapes = JSON.parse(await sh(tool(), [program, "records"], root)) as string[];
    if (shapes.length > 0) await compile(shapes);
    return { command: tool(), args: [program], cwd: root };
  },
  types: { null: "void", bool: "bool", int: "int", float: "double", decimal: "String", str: "String", bytes: "Uint8List", datetime: "DateTime", list: "List<T>", set: "Set<T>", map: "Map<K, V>" },
  optional: "T?",
  any: "Object?",
  record: (name, fields) => `class ${name} { ${fields.map((f) => `final ${f.type} ${f.name};`).join(" ")} ${name}({${fields.map((f) => `${f.optional ? "" : "required "}this.${f.name}`).join(", ")}}); }`,
  words: "assert await break case catch class const continue default do else enum extends false final finally for if in is new null rethrow return super switch this throw true try var void while with yield",
  int: { min: "-9223372036854775808", max: "9223372036854775807" },
  errors: {
    general: ["Exception", "StateError"],
    value: ["ArgumentError", "FormatException"],
    range: ["RangeError", "ArgumentError"],
    type: ["TypeError", "ArgumentError", "NoSuchMethodError"],
    index: ["RangeError", "IndexError"],
    key: ["ArgumentError", "StateError"],
    zero: ["IntegerDivisionByZeroException", "UnsupportedError"],
    syntax: ["FormatException", "ArgumentError"],
    unsupported: ["UnsupportedError", "UnimplementedError"],
  },
  naming: "camel",
  declare: (name, params, returns) => {
    const [given, left] = [params.filter((p) => !p.optional), params.filter((p) => p.optional)].map((ps) => ps.map((p) => `${p.type} ${p.name}`).join(", ")) as [string, string];
    return `${returns} ${name}(${[given, left && `[${left}]`].filter((s) => s !== "").join(", ")})`;
  },
  rules: [
    "Write top-level functions, or static methods of a class, in lib/ or in one folder. A package needs the .dart_tool folder that dart pub get makes.",
    "Throw where the original throws, with exactly the same message: ArgumentError, RangeError, FormatException or StateError. An Exception class named like the original error also counts.",
    "Objects are classes with public final fields and a constructor that takes them, or records with named fields. Keep the original names. Return null for undefined.",
    "1.0.toString() is '1.0' where JavaScript prints 1, List.sort is not stable, and int wraps at 64 bits.",
  ],
};
