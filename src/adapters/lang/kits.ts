// The languages REWA reaches through a runner program (see kit.ts). Each entry
// says how to find the toolchain, how to build a program together with its
// runner, and how code in that language looks.

import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { cpp } from "./cpp-kit.js";
import { dart } from "./dart-kit.js";
import { go } from "./go-kit.js";
import { type LanguageKit, KIT_ENV_VARS, KitBuildError, findTool, harnessDir } from "./kit.js";
import { pythonToolchain } from "./python.js";
import { rust } from "./rust-kit.js";

const INT64 = { min: "-9223372036854775808", max: "9223372036854775807" };
const list = (xs: readonly string[]): string => xs.join(", ");
type Named = { name: string; type: string; optional: boolean };
/** `T name`, and `missing` behind the ones a call may leave out. */
const typed = (ps: readonly Named[], missing = ""): string => list(ps.map((p) => `${p.type} ${p.name}${p.optional ? missing : ""}`));
const colon = (ps: readonly Named[], missing: string): string => list(ps.map((p) => `${p.name}: ${p.type}${p.optional ? missing : ""}`));

// ---------------------------------------------------------------------------
// Java and Kotlin: one runner on the JVM

const jdk = (name: string): string => findTool(name, { variable: "JAVA_HOME", sub: "bin" });
/** Jars the program needs, as a class path: REWA_CLASSPATH, and jars in lib/ or target/dependency/. */
function classPath(root: string): string[] {
  const jars = ["lib", "libs", join("target", "dependency")].flatMap((d) => {
    const dir = join(root, d);
    return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".jar")).map((f) => join(dir, f)) : [];
  });
  return [...(process.env.REWA_CLASSPATH ?? "").split(delimiter).filter((p) => p !== ""), ...jars];
}
/** A javac or kotlinc argument file: one quoted path per line. */
const argFile = (out: string, args: readonly string[]): string => {
  const file = join(out, "sources.txt");
  writeFileSync(file, args.map((a) => `"${a.replaceAll("\\", "/")}"`).join("\n"));
  return `@${file}`;
};
/** Start-up flags for a process that lives for seconds. */
const JVM = ["-XX:TieredStopAtLevel=1", "-XX:+UseSerialGC", "-Xss4m", "-Dfile.encoding=UTF-8"];

const jvmErrors: LanguageKit["errors"] = {
  general: ["RuntimeException", "Exception", "IllegalStateException"],
  value: ["IllegalArgumentException", "NumberFormatException", "DateTimeException"],
  range: ["IllegalArgumentException", "IndexOutOfBoundsException", "ArithmeticException"],
  type: ["IllegalArgumentException", "ClassCastException", "NullPointerException"],
  index: ["IndexOutOfBoundsException", "ArrayIndexOutOfBoundsException", "StringIndexOutOfBoundsException"],
  key: ["NoSuchElementException", "IllegalArgumentException"],
  zero: ["ArithmeticException"],
  syntax: ["IllegalArgumentException", "NumberFormatException", "DateTimeParseException", "ParseException"],
  unsupported: ["UnsupportedOperationException"],
};

const java: LanguageKit = {
  id: "java",
  title: "Java",
  file: /\.java$/,
  test: /(^|\/)(src\/test|tests?)\/|(Test|Tests|IT|Spec)\.java$/,
  manifest: /^(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?)$/,
  nullCheck: (name) => new RegExp(`(?<![\\w.])${name}\\s*[!=]=\\s*null\\b|\\bnull\\s*[!=]=\\s*${name}\\b|\\b(?:isNull|nonNull|ofNullable)\\(\\s*${name}\\s*\\)`),
  toolchain: () => ({
    name: "javac",
    versionQuery: { command: jdk("javac"), args: ["-version"] },
    installHint: "Install a JDK, version 21 or newer, from https://adoptium.net/ and put javac on PATH or set JAVA_HOME.",
    envVars: ["JAVA_HOME"],
  }),
  async prepare({ root, out, files, sh }) {
    const classes = join(out, "classes");
    mkdirSync(classes);
    const jars = classPath(root);
    const code = files.filter((f) => basename(f) !== "module-info.java").map((f) => join(root, f));
    // -parameters keeps the names of parameters for the runner.
    const flags = ["-d", classes, "-encoding", "UTF-8", "-parameters", "-nowarn", "-proc:none", ...(jars.length > 0 ? ["-cp", jars.join(delimiter)] : [])];
    await sh(jdk("javac"), [...flags, argFile(out, [...code, join(harnessDir("java"), "RewaRunner.java")])], root);
    return { command: jdk("java"), args: [...JVM, "-cp", [classes, ...jars].join(delimiter), "RewaRunner", classes], cwd: root };
  },
  types: { null: "void", bool: "boolean", int: "long", float: "double", decimal: "BigDecimal", str: "String", bytes: "byte[]", datetime: "Instant", list: "List<T>", set: "Set<T>", map: "Map<K, V>" },
  boxed: { bool: "Boolean", int: "Long", float: "Double" },
  optional: "T /* or null */",
  any: "Object",
  record: (name, fields) => `public record ${name}(${typed(fields)}) {}`,
  words: "abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for goto if implements import instanceof int interface long native new null package private protected public return short static strictfp super switch synchronized this throw throws transient true try void volatile while",
  int: INT64,
  errors: jvmErrors,
  naming: "camel",
  declare: (name, params, returns) => `public static ${returns} ${name}(${typed(params)})`,
  rules: [
    "Write public static methods in public classes, in the usual folder layout or in one folder. REWA compiles the .java files with javac; jars go in lib/ or REWA_CLASSPATH.",
    "Throw an exception where the original throws, with exactly the same message. IllegalArgumentException, IllegalStateException or a class named like the original error all count.",
    "Objects may be records with the original property names, or Map<String, Object>. Return null where the original gives undefined or null.",
  ],
};

/** Folder of an installed Kotlin compiler: KOTLIN_HOME, or where the kotlinc on PATH lives. */
export function kotlinLib(): string | undefined {
  const homes = [process.env.KOTLIN_HOME ?? ""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    for (const name of ["kotlinc", "kotlinc.bat"]) {
      if (dir !== "" && existsSync(join(dir, name))) homes.push(dirname(dirname(realpathSync(join(dir, name)))));
    }
  }
  return homes.filter((h) => h !== "").flatMap((h) => [join(h, "lib"), join(h, "libexec", "lib")]).find((d) => existsSync(join(d, "kotlin-compiler.jar")));
}

const kotlin: LanguageKit = {
  id: "kotlin",
  title: "Kotlin",
  file: /\.kt$/,
  test: /(^|\/)(src\/(test|\w+Test)|tests?)\/|(Test|Tests|Spec)\.kt$/,
  manifest: /^(build\.gradle\.kts|settings\.gradle\.kts)$/,
  toolchain: () => ({
    name: "javac",
    versionQuery: { command: jdk("javac"), args: ["-version"] },
    installHint: "Install a JDK, version 21 or newer, from https://adoptium.net/, and the Kotlin compiler from https://kotlinlang.org/docs/command-line.html; put both on PATH or set JAVA_HOME and KOTLIN_HOME.",
    envVars: ["JAVA_HOME", "KOTLIN_HOME"],
  }),
  async prepare({ root, out, files, sh }) {
    const lib = kotlinLib();
    if (lib === undefined) throw new KitBuildError(127, `the Kotlin compiler was not found. ${kotlin.toolchain().installHint}`);
    const [classes, own] = [join(out, "classes"), join(out, "runner")];
    mkdirSync(classes);
    mkdirSync(own);
    const jars = [join(lib, "kotlin-stdlib.jar"), join(lib, "kotlin-reflect.jar"), join(lib, "kotlinx-coroutines-core-jvm.jar"), ...classPath(root)].filter((j) => existsSync(j));
    const compiler = [...JVM, "-Xmx1g", "-cp", join(lib, "kotlin-compiler.jar"), "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler"];
    await Promise.all([
      sh(jdk("java"), [...compiler, "-no-stdlib", "-no-reflect", "-java-parameters", "-nowarn", "-cp", jars.join(delimiter), "-d", classes, argFile(out, files.map((f) => join(root, f)))], root),
      sh(jdk("javac"), ["-d", own, "-encoding", "UTF-8", "-nowarn", join(harnessDir("java"), "RewaRunner.java")], root),
    ]);
    return { command: jdk("java"), args: [...JVM, "-cp", [own, classes, ...jars].join(delimiter), "RewaRunner", classes], cwd: root };
  },
  types: { null: "Unit", bool: "Boolean", int: "Long", float: "Double", decimal: "BigDecimal", str: "String", bytes: "ByteArray", datetime: "Instant", list: "List<T>", set: "Set<T>", map: "Map<K, V>" },
  optional: "T?",
  any: "Any?",
  record: (name, fields) => `data class ${name}(${list(fields.map((f) => `val ${colon([f], " = null")}`))})`,
  words: "as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while",
  int: INT64,
  errors: jvmErrors,
  naming: "camel",
  declare: (name, params, returns) => `fun ${name}(${colon(params, " = null")})${returns === "Unit" ? "" : `: ${returns}`}`,
  rules: [
    "Write public top-level functions, or functions of an object. REWA compiles the .kt files with kotlinc; jars go in lib/ or REWA_CLASSPATH.",
    "Throw an exception where the original throws, with exactly the same message. IllegalArgumentException, IllegalStateException or a class named like the original error all count.",
    "Objects are data classes with the original property names. A list the original changes in place is a MutableList. Return null where the original gives undefined or null.",
  ],
};

// ---------------------------------------------------------------------------
// C#

const dotnet = (): string => findTool("dotnet", { variable: "DOTNET_ROOT" });
const USINGS = ["System", "System.IO", "System.Linq", "System.Net.Http", "System.Threading", "System.Threading.Tasks", "System.Collections.Generic"];
/** A file of statements without a type: the start of a program, not a part of a library. */
const isScript = (text: string): boolean => !/\b(?:class|struct|record|interface|enum)\s+\w/.test(text);

const csharp: LanguageKit = {
  id: "csharp",
  title: "C#",
  listingRuns: true,
  file: /\.(cs|csproj)$/,
  test: /(^|\/)([\w.]*\.)?(tests?|specs?)\/|(Tests?|Specs?)\.cs(proj)?$/i,
  manifest: /\.(csproj|sln|slnx)$/,
  // `string name` may hold null in a project that never turned nullable types on.
  nullCheck: (name) => new RegExp(`(?<![\\w.])${name}\\s*(?:(?:[!=]=|is(?:\\s+not)?)\\s*null\\b|\\?\\?|\\?\\.)|\\bnull\\s*[!=]=\\s*${name}\\b|\\bIsNullOr(?:Empty|WhiteSpace)\\(\\s*${name}\\s*\\)`),
  toolchain: () => ({
    name: "dotnet",
    versionQuery: { command: dotnet(), args: ["--version"] },
    installHint: "Install the .NET SDK, version 8 or newer, from https://dotnet.microsoft.com/download and put dotnet on PATH or set DOTNET_ROOT.",
    envVars: ["DOTNET_ROOT"],
  }),
  async prepare({ root, out, files, sh }) {
    const quiet = { DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", MSBUILDDISABLENODEREUSE: "1", DOTNET_CLI_USE_MSBUILD_SERVER: "0" };
    const [version, sdks] = await Promise.all([sh(dotnet(), ["--version"], root, quiet), sh(dotnet(), ["--list-sdks"], root, quiet)]);
    const sdk = version.trim();
    const base = sdks.split("\n").map((l) => /^(\S+) \[(.+)\]/.exec(l.trim())).find((m) => m?.[1] === sdk)?.[2];
    const net = `net${sdk.split(".").slice(0, 2).join(".")}`;
    const projects = files.filter((f) => f.endsWith(".csproj")).map((f) => readFileSync(join(root, f), "utf8"));
    const packages = projects.flatMap((p) => p.match(/<PackageReference\b[^>]*?(?:\/>|>[\s\S]*?<\/PackageReference>)/g) ?? []);
    const code = files.filter((f) => f.endsWith(".cs")).map((f) => join(root, f)).filter((f) => !isScript(readFileSync(f, "utf8")));
    const usings = join(out, "Usings.cs");
    writeFileSync(usings, USINGS.map((u) => `global using ${u};`).join("\n"));
    const sources = [...code, join(harnessDir("csharp"), "RewaRunner.cs"), ...(projects.some((p) => /<ImplicitUsings>\s*(disable|false)/i.test(p)) ? [] : [usings])];
    const dll = join(out, "bin", "RewaRunner.dll");
    mkdirSync(join(out, "bin"));
    const packs = base === undefined ? "" : join(base, "..", "packs", "Microsoft.NETCore.App.Ref");
    const pack = existsSync(packs) ? readdirSync(packs).filter((v) => `net${v.split(".").slice(0, 2).join(".")}` === net).at(-1) : undefined;
    if (packages.length === 0 && base !== undefined && pack !== undefined) {
      // The compiler alone takes a third of the time of a project build.
      const refs = join(packs, pack, "ref", net);
      const analyzers = join(packs, pack, "analyzers", "dotnet", "cs");
      const flags = ["-noconfig", "-nostdlib+", "-nologo", "-target:exe", "-main:RewaRunner", "-optimize+", "-nullable:enable", "-langversion:latest", "-unsafe+", "-warn:0", "-utf8output", `-out:"${dll}"`];
      const args = [...flags, ...readdirSync(refs).filter((f) => f.endsWith(".dll")).map((f) => `-r:"${join(refs, f)}"`), ...(existsSync(analyzers) ? readdirSync(analyzers).filter((f) => f.endsWith(".dll")).map((f) => `-analyzer:"${join(analyzers, f)}"`) : []), ...sources.map((f) => `"${f}"`)];
      writeFileSync(join(out, "csc.rsp"), args.join("\n"));
      writeFileSync(join(out, "bin", "RewaRunner.runtimeconfig.json"), JSON.stringify({ runtimeOptions: { tfm: net, framework: { name: "Microsoft.NETCore.App", version: `${net.slice(3)}.0` }, configProperties: { "System.Runtime.TieredPGO": false } } }));
      await sh(dotnet(), ["exec", join(base, sdk, "Roslyn", "bincore", "csc.dll"), `@${join(out, "csc.rsp")}`], root, quiet);
    } else {
      const items = sources.map((f) => `<Compile Include="${f}" />`).join("");
      const properties = { OutputType: "Exe", TargetFramework: net, AssemblyName: "RewaRunner", StartupObject: "RewaRunner", Nullable: "enable", LangVersion: "latest", AllowUnsafeBlocks: "true", EnableDefaultCompileItems: "false", UseAppHost: "false", WarningLevel: "0", TreatWarningsAsErrors: "false" };
      writeFileSync(join(out, "RewaRunner.csproj"), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup>${Object.entries(properties).map(([k, v]) => `<${k}>${v}</${k}>`).join("")}</PropertyGroup><ItemGroup>${items}${packages.join("")}</ItemGroup></Project>`);
      await sh(dotnet(), ["build", join(out, "RewaRunner.csproj"), "-c", "Release", "-o", join(out, "bin"), "-nologo", "-v", "q", "-nr:false", "-p:UseSharedCompilation=false", "-clp:ErrorsOnly"], out, quiet);
    }
    return { command: dotnet(), args: [dll], cwd: root };
  },
  types: { null: "void", bool: "bool", int: "long", float: "double", decimal: "decimal", str: "string", bytes: "byte[]", datetime: "DateTimeOffset", list: "List<T>", set: "HashSet<T>", map: "Dictionary<K, V>" },
  optional: "T?",
  any: "object?",
  record: (name, fields) => `public record ${name}(${list(fields.map((f) => `${f.type} ${f.name.charAt(0).toUpperCase()}${f.name.slice(1)}`))});`,
  words: "abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using virtual void volatile while",
  int: INT64,
  errors: {
    general: ["Exception", "InvalidOperationException", "ApplicationException"],
    value: ["ArgumentException", "FormatException"],
    range: ["ArgumentOutOfRangeException", "OverflowException", "ArgumentException"],
    type: ["ArgumentException", "ArgumentNullException", "InvalidCastException", "NullReferenceException"],
    index: ["ArgumentOutOfRangeException", "IndexOutOfRangeException"],
    key: ["KeyNotFoundException", "ArgumentException"],
    zero: ["DivideByZeroException"],
    syntax: ["FormatException", "ArgumentException", "JsonException"],
    unsupported: ["NotSupportedException", "NotImplementedException"],
  },
  naming: "pascal",
  declare: (name, params, returns) => `public static ${returns} ${name}(${typed(params, " = null")})`,
  rules: [
    "Write public static methods in public static classes. REWA compiles the .cs files; a .csproj is only needed for its PackageReference items.",
    "Throw an exception where the original throws, with exactly the same message: new ArgumentException(text), without a parameter name, because .NET adds that to the message. A class named like the original error also counts.",
    "Objects are records whose properties have the original names in PascalCase; [JsonPropertyName] sets another name. Return null where the original gives undefined or null.",
    "Compare and sort text with StringComparer.Ordinal, and format numbers with CultureInfo.InvariantCulture.",
  ],
};

// ---------------------------------------------------------------------------
// PHP, Ruby and Python: the runner loads the source files itself

const fileList = (out: string, files: readonly string[]): string => {
  const list = join(out, "files.json");
  writeFileSync(list, JSON.stringify(files));
  return list;
};

const phpTool = (): string => findTool("php");
const php: LanguageKit = {
  id: "php",
  utf8Text: true,
  oneArray: true,
  title: "PHP",
  listingRuns: true,
  file: /\.php$/,
  test: /(^|\/)(tests?|specs?)\/|(Test|Spec)\.php$/i,
  manifest: /^composer\.json$/,
  toolchain: () => ({
    name: "php",
    versionQuery: { command: phpTool(), args: ["-n", "-r", "echo PHP_VERSION;"] },
    installHint: "Install PHP, version 8.2 or newer, from https://www.php.net/downloads and put php on PATH.",
    envVars: ["PHPRC", "PHP_INI_SCAN_DIR"],
  }),
  async prepare({ root, out, files, sh }) {
    // An installation without php.ini has its usual extensions switched off.
    const about = JSON.parse(await sh(phpTool(), ["-r", "echo json_encode([php_ini_loaded_file(), extension_loaded('mbstring'), dirname(PHP_BINARY)]);"], root)) as [string | false, boolean, string];
    const ext = join(about[2], "ext");
    const extra = about[0] === false && !about[1] && existsSync(ext) ? ["-d", `extension_dir=${ext}`, ...["mbstring", "intl", "openssl"].flatMap((e) => ["-d", `extension=${e}`])] : [];
    return { command: phpTool(), args: ["-d", "display_errors=stderr", "-d", "memory_limit=1G", ...extra, join(harnessDir("php"), "runner.php"), root, fileList(out, files)], cwd: root };
  },
  types: { null: "void", bool: "bool", int: "int", float: "float", decimal: "string", str: "string", bytes: "string", datetime: "\\DateTimeImmutable", list: "array", set: "array", map: "array" },
  spelled: { list: "list<T>", set: "list<T>", map: "array<K, V>" },
  optional: "?T",
  any: "mixed",
  shape: (fields) => `array{${list(fields.map((f) => `${f.name}${f.optional ? "?" : ""}: ${f.given}`))}}`,
  words: "abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile eval exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch this throw trait try unset use var while xor yield",
  paramWords: "this",
  int: INT64,
  errors: {
    general: ["RuntimeException", "Exception", "LogicException", "Error"],
    value: ["InvalidArgumentException", "ValueError", "DomainException", "UnexpectedValueException"],
    range: ["RangeException", "OutOfRangeException", "InvalidArgumentException", "LengthException", "OverflowException", "ValueError"],
    type: ["TypeError", "InvalidArgumentException"],
    index: ["OutOfBoundsException", "OutOfRangeException"],
    key: ["OutOfBoundsException", "InvalidArgumentException"],
    zero: ["DivisionByZeroError", "ArithmeticError"],
    syntax: ["InvalidArgumentException", "JsonException", "UnexpectedValueException"],
    unsupported: ["BadMethodCallException", "BadFunctionCallException"],
  },
  naming: "camel",
  // PHP itself knows `array`; what one holds stands in the docblock.
  declare: (name, params, returns) => {
    const own = (type: string): string => type.replace(/^(\??)(?:list|array)[<{].*$/, "$1array");
    const doc = [...params.filter((p) => own(p.type) !== p.type).map((p) => `@param ${p.type} $${p.name}`), ...(own(returns) === returns ? [] : [`@return ${returns}`])];
    return `${doc.length === 0 ? "" : `/** ${doc.join(" ")} */ `}function ${name}(${list(params.map((p) => `${own(p.type)} $${p.name}${p.optional ? " = null" : ""}`))}): ${own(returns)}`;
  },
  rules: [
    "Write functions, or public static methods of a class, one class per file. A docblock says what an array holds: @param list<float> $values, @return array{start: int, end: int}.",
    "Throw an exception where the original throws, with exactly the same message. An SPL exception or a class named like the original error counts.",
    "Objects are arrays with the original keys, or classes with public properties. An array the original changes in place is a parameter by reference: array &$items.",
    "Use mb_ functions or preg with /u for text, and strict comparison (===) everywhere.",
  ],
};

const rubyTool = (): string => findTool("ruby");
const ruby: LanguageKit = {
  id: "ruby",
  utf8Text: true,
  title: "Ruby",
  listingRuns: true,
  file: /\.rb$/,
  test: /(^|\/)(tests?|spec|features)\/|_(test|spec)\.rb$|(^|\/)test_\w+\.rb$/,
  manifest: /^(Gemfile|\w[\w-]*\.gemspec)$/,
  nullCheck: (name) => new RegExp(`(?<![\\w.@])${name}(?:\\.nil\\?|&\\.|\\s*[!=]=\\s*nil\\b)|\\bnil\\s*[!=]=\\s*${name}\\b`),
  toolchain: () => ({
    name: "ruby",
    versionQuery: { command: rubyTool(), args: ["--version"] },
    installHint: "Install Ruby, version 3.2 or newer, from https://www.ruby-lang.org/en/downloads/ and put ruby on PATH.",
    envVars: ["GEM_HOME", "GEM_PATH", "BUNDLE_GEMFILE"],
  }),
  prepare: ({ root, out, files }) => Promise.resolve({ command: rubyTool(), args: ["-W0", "-Eutf-8:utf-8", join(harnessDir("ruby"), "runner.rb"), root, fileList(out, files)], cwd: root }),
  types: { null: "nil", bool: "Boolean", int: "Integer", float: "Float", decimal: "BigDecimal", str: "String", bytes: "String", datetime: "Time", list: "Array<T>", set: "Set<T>", map: "Hash{K => V}" },
  optional: "T, nil",
  shape: (fields) => `Hash{Symbol => ${new Set(fields.map((f) => f.given)).size === 1 ? fields[0]!.given : "Object"}}`,
  words: "alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield",
  any: "Object",
  int: "unbounded",
  errors: {
    general: ["RuntimeError", "StandardError"],
    value: ["ArgumentError"],
    range: ["RangeError", "ArgumentError"],
    type: ["TypeError", "ArgumentError", "NoMethodError"],
    index: ["IndexError"],
    key: ["KeyError", "ArgumentError"],
    zero: ["ZeroDivisionError"],
    syntax: ["ArgumentError", "ParserError"],
    unsupported: ["NotImplementedError"],
  },
  naming: "snake",
  declare: (name, params, returns) => `def ${name}(${list(params.map((p) => `${p.name}${p.optional ? " = nil" : ""}`))})  # ${list(params.map((p) => `${p.name} [${p.type}]`))} -> [${returns}]`,
  rules: [
    "Write module functions, class methods or top-level methods. YARD tags (@param values [Array<Float>], @return [Float, nil]) tell REWA the types.",
    "Raise an error where the original throws, with exactly the same message. ArgumentError, RuntimeError or a class named like the original error all count.",
    "A record arrives as a Hash with symbol keys and a dictionary with string keys. Return a Hash, a Struct or a Data; nil stands for undefined and null.",
    "A whole number arrives as an Integer unless the tag says Float: use fdiv or to_f before a division.",
  ],
};

const python: LanguageKit = {
  id: "python",
  title: "Python",
  file: /\.py$/,
  test: /(^|\/)(tests?|testing)\/|(^|\/)test_\w*\.py$|_test\.py$|(^|\/)conftest\.py$/,
  manifest: /^(pyproject\.toml|setup\.(py|cfg)|requirements\.txt)$/,
  targetOnly: true,
  toolchain: () => {
    const { adapter: _, ...rest } = pythonToolchain();
    return rest;
  },
  prepare: ({ root, out, files }) => Promise.resolve({ command: pythonToolchain().versionQuery.command, args: ["-B", join(harnessDir("python"), "rewa_port.py"), root, fileList(out, files)], cwd: root }),
  types: { null: "None", bool: "bool", int: "int", float: "float", decimal: "Decimal", str: "str", bytes: "bytes", datetime: "datetime", list: "list[T]", set: "set[T]", map: "dict[K, V]" },
  optional: "T | None",
  record: (name, fields) => `class ${name}(TypedDict): ${fields.map((f) => `${f.name}: ${f.optional ? `NotRequired[${f.given}]` : f.type}`).join("; ")}`,
  words: "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield",
  any: "object",
  int: "unbounded",
  errors: {
    general: ["RuntimeError", "Exception"],
    value: ["ValueError"],
    range: ["ValueError", "OverflowError"],
    type: ["TypeError", "AttributeError", "ValueError"],
    index: ["IndexError"],
    key: ["KeyError", "ValueError"],
    zero: ["ZeroDivisionError"],
    syntax: ["ValueError", "SyntaxError", "JSONDecodeError"],
    unsupported: ["NotImplementedError"],
  },
  naming: "snake",
  declare: (name, params, returns) => `def ${name}(${colon(params, " = None")}) -> ${returns}:`,
  rules: [
    "Write module functions with annotations: float gets a float, int an int, and a dataclass, NamedTuple, TypedDict or Enum its own type.",
    "Raise an error where the original throws, with exactly the same message. ValueError, RuntimeError or a class named like the original error all count.",
    "An argument the original changes in place must be changed in place too. Return None where the original gives undefined or null.",
    "str(1.0) is '1.0' where JavaScript prints 1, and round() rounds halves to even.",
  ],
};

export const KITS: readonly LanguageKit[] = [java, kotlin, csharp, php, ruby, rust, cpp, dart, python, go];

export const kitOf = (id: string): LanguageKit | undefined => KITS.find((k) => k.id === id);

export { KIT_ENV_VARS, KitBuildError };
