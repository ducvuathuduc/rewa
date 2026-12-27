// What a rewrite needs to know about each language it can be written in: the
// files of an empty project, the commands that compile it without calling
// anything, and what every writer has to know about its files.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { devNull, homedir, tmpdir } from "node:os";
import { join, posix } from "node:path";
import { KIT_ENV_VARS, findTool, inCase } from "../adapters/lang/kit.js";
import type { AdapterPair, BuildResult } from "../adapters/types.js";
import { currentKeyValues } from "../config.js";
import { childEnv, runChild } from "../engine/child-runner.js";
import { type DoctorTask, doctorReport, doctorText } from "../setup/doctor.js";
import { languageName } from "../toolkit-cli/languages.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { paint } from "../ui.js";
import { slug } from "./plan.js";

export interface NewProject {
  /** What the original is called. */
  name: string;
  /** Folder of the original. */
  root: string;
  /** What the compiler of the new language says about its version; empty when it is not installed. */
  version: string;
  /** A program begins in it. */
  program: boolean;
  /** The files programs begin in, relative to the new project. */
  programs: readonly string[];
  /** It answers HTTP requests. */
  service: boolean;
}

export interface BuildPlace {
  /** The compiler, as REWA starts it for its version. */
  tool: readonly string[];
  /** Folder of the port. */
  dir: string;
  /** Files of the package, relative to `dir`. */
  own: readonly string[];
}

export interface Target {
  /** The files an empty project needs. */
  files?(o: NewProject): Record<string, string>;
  /** Commands that compile the port and call nothing. */
  commands(o: BuildPlace): { run: readonly string[]; vars?: Record<string, string> }[];
  /** REWA's own build of a port compiles or loads all of it, so it says as much as `commands` could. */
  loads?: true;
  /** Files in which a program begins: a build for calling functions leaves them out. */
  program: RegExp;
  /** Body of a function that is declared and not written yet. */
  empty: string;
  /** How the program that begins in the file `main` is built and started, seen from the folder of the original. */
  starts?(o: { out: string; name: string; main: string }): { build?: string[]; run: string[] };
  /** What every writer has to know, `NAME` standing for the name of the project in this language. */
  rules: readonly string[];
  /** What somebody does once in the new project, `OUT` standing for its folder. */
  first?: string;
  /** The question to `rewa doctor` that says what its compiler lacks here. */
  doctor?: DoctorTask;
}

/** The name of a project as this language writes it. */
export function projectName(to: string, name: string): string {
  const plain = slug(name.split("/").at(-1)!).replace(/^(?=\d)/, "app-");
  if (to === "csharp" || to === "php") return inCase(plain, "pascal");
  const taken = /^(?:test|core|std|alloc|main|lib|bin|go|internal|dart|flutter|package|library|import|export)$/.test(plain) ? `${plain}-app` : plain;
  return to === "dart" || to === "python" ? inCase(taken, "snake") : taken;
}

const major = (version: string, or: string): string => /\d+\.\d+/.exec(version)?.[0] ?? or;
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const none = (): [] => [];
/** A folder for compiled crates that stays between checks. */
const cargoTarget = (dir: string): string => join(tmpdir(), "rewa-cargo", `check-${createHash("sha256").update(dir).digest("hex").slice(0, 16)}`);
const NEVER = /^(?!)/;
const EXE = process.platform === "win32" ? ".exe" : "";
/** Where the TypeScript compiler puts a file. */
const compiled = (file: string): string => file.replace(/^src\//, "dist/").replace(/\.tsx?$/, ".js");
const script = (runtime: string) => ({ out, main }: { out: string; main: string }): { run: string[] } => ({ run: [runtime, `${out}/${main}`] });

const PYTHON_SYNTAX = `import sys
bad = 0
for path in sys.argv[1:]:
    try:
        compile(open(path, "rb").read(), path, "exec", dont_inherit=True)
    except (SyntaxError, ValueError) as e:
        bad = 1
        print(f"{path}:{getattr(e, 'lineno', None) or 1}: error: {getattr(e, 'msg', None) or e}")
sys.exit(bad)
`;

const cFamily = (standard: string, language: string): Pick<Target, "commands" | "program"> => ({
  // Zig has no check without an output file.
  commands: ({ tool, own }) => own.filter((f) => /\.(?:c|cc|cpp|cxx)$/.test(f)).map((f) => ({ run: [...tool, `-std=${standard}`, "-w", "-iquote", "src", "-Iinclude", "-x", language, "-c", f, "-o", "rewa-check.o"] })),
  program: NEVER,
});

export const TARGETS: Readonly<Record<string, Target>> = {
  rust: {
    files: ({ name, root }) => ({
      // Without a workspace of its own the package would belong to the one of a Cargo.toml above it.
      "Cargo.toml": `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\n${existsSync(join(root, "Cargo.toml")) ? "\n[workspace]\n" : ""}`,
    }),
    commands: ({ dir }) => [{ run: [findTool("cargo"), "check", "--quiet", "--message-format=short", "--target-dir", cargoTarget(dir)], vars: { RUSTFLAGS: "-Awarnings" } }],
    program: /^src\/(?:main\.rs$|bin\/)/,
    starts: ({ out, name, main }) => ({ build: ["cargo", "build", "--release", "--manifest-path", `${out}/Cargo.toml`], run: [`${out}/target/release/${main === "src/main.rs" ? name : posix.basename(main, ".rs")}${EXE}`] }),
    empty: "todo!()",
    doctor: "review-rust",
    rules: [
      "REWA writes the `pub mod x;` lines in lib.rs and mod.rs. Never write such a line. Reach other files as `crate::folder::file::name`, and from src/main.rs and src/bin as `CRATE::folder::file::name`.",
      "A crate you need goes under [dependencies] in Cargo.toml. Leave the lines of others in place.",
    ],
  },
  go: {
    files: ({ name, version }) => ({ "go.mod": `module ${name}\n\ngo ${major(version, "1.23")}\n` }),
    commands: ({ tool: [go = "go"] }) => [["build", "-o", devNull.replace("\\\\.\\nul", "NUL"), "./..."], ["vet", "./..."]].map((args) => ({ run: [go, ...args], vars: { GOWORK: "off", GOFLAGS: "", GOTOOLCHAIN: "local", CGO_ENABLED: "0" } })),
    program: /^cmd\//,
    starts: ({ out, main }) => ({ build: ["go", "build", "-C", out, "-o", `bin/${posix.basename(posix.dirname(main))}${EXE}`, `./${posix.dirname(main)}`], run: [`${out}/bin/${posix.basename(posix.dirname(main))}${EXE}`] }),
    empty: 'panic("not implemented")',
    rules: [
      "All files of a folder are one Go package. Look at the names the others have taken there, and give your own helpers names that nobody else will choose. Import another folder as \"NAME/folder\".",
      "Add a library with `go get module@version` in the folder of go.mod. Do not run `go mod tidy`: it removes libraries that others are about to use.",
    ],
  },
  typescript: {
    files: ({ name, programs }) => ({
      "package.json": json({ name, version: "0.1.0", private: true, type: "module", scripts: { build: "tsc", ...(programs.length === 1 ? { start: `node ${compiled(programs[0]!)}` } : {}) }, devDependencies: { "@types/node": "^22.0.0", typescript: "^5.6.0" } }),
      "tsconfig.json": json({ compilerOptions: { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", rootDir: "src", outDir: "dist", strict: true, declaration: true, skipLibCheck: true, forceConsistentCasingInFileNames: true }, include: ["src"] }),
    }),
    commands: none,
    loads: true,
    program: NEVER,
    starts: ({ out, main }) => ({ build: ["node", `${out}/node_modules/typescript/bin/tsc`, "-p", out], run: ["node", `${out}/${compiled(main)}`] }),
    empty: 'throw new Error("not implemented")',
    rules: ["Import other files with the ending .js, also when the file ends in .ts: `import { name } from \"../folder/file.js\"`.", "Add a library with `npm install name` in the folder of package.json."],
    first: "Run `npm install` in OUT once, before the first check: the compiler needs the types of Node.",
  },
  python: {
    commands: ({ tool: [python = "python"], own }) => own.filter((f) => f.endsWith("__main__.py")).map((f) => ({ run: [python, "-I", "-B", "-X", "utf8", "-c", PYTHON_SYNTAX, f] })),
    loads: true,
    program: /(?:^|\/)__main__\.py$/,
    // Files of a package find each other only when it is started by its name.
    starts: ({ out, main }) => ({ run: ["python", "-B", "-c", `import runpy, sys; sys.path.insert(0, sys.argv.pop(1)); runpy.run_module("${main.replace(/(?:\/__main__)?\.py$/, "").replaceAll("/", ".")}", run_name="__main__")`, `./${out}`] }),
    empty: "raise NotImplementedError",
    rules: [
      "REWA creates the __init__.py files. Import other files of the project as `from .file import name` or `from ..folder.file import name`.",
      "Loading a file must start nothing: a program starts under `if __name__ == \"__main__\":`. List every library in requirements.txt and install it with pip.",
      "A function that does nothing on purpose has the body `return`: with only `pass` or `...` it counts as not written.",
    ],
  },
  java: {
    commands: none,
    loads: true,
    program: NEVER,
    starts: ({ out, main }) => ({
      build: ["javac", "-encoding", "UTF-8", "-d", `${out}/target/classes`, "-sourcepath", `${out}/src/main/java`, `${out}/${main}`],
      run: ["java", "-cp", `${out}/target/classes`, main.replace(/^src\/main\/java\//, "").replace(/\.java$/, "").replaceAll("/", ".")],
    }),
    empty: 'throw new UnsupportedOperationException("not implemented");',
    rules: ["Each file starts with the package line of its folder and holds one public class with the name of the file."],
  },
  kotlin: {
    commands: none,
    loads: true,
    program: NEVER,
    empty: "TODO()",
    rules: ["Each file starts with the package line of its folder."],
  },
  csharp: {
    files: ({ name, version, program, service }) => ({
      [`${name}.csproj`]: `<Project Sdk="Microsoft.NET.Sdk${service ? ".Web" : ""}">\n\n  <PropertyGroup>\n${program || service ? "    <OutputType>Exe</OutputType>\n" : ""}    <TargetFramework>net${major(version, "8.0")}</TargetFramework>\n    <RootNamespace>${name}</RootNamespace>\n    <Nullable>enable</Nullable>\n    <ImplicitUsings>enable</ImplicitUsings>\n  </PropertyGroup>\n\n</Project>\n`,
    }),
    // Until its first file is there, a program is only a library.
    commands: ({ tool: [dotnet = "dotnet"], dir }) => [{ run: [dotnet, "build", "-nologo", "-v", "q", "-nr:false", "-p:UseSharedCompilation=false", "-clp:ErrorsOnly", ...(existsSync(join(dir, "src", "Program.cs")) ? [] : ["-p:OutputType=Library"])], vars: { DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", MSBUILDDISABLENODEREUSE: "1" } }],
    program: /(?:^|\/)Program\.cs$/,
    starts: ({ out, name }) => ({ build: ["dotnet", "build", out, "-c", "Release", "-o", `${out}/bin/run`], run: ["dotnet", `${out}/bin/run/${name}.dll`] }),
    empty: 'throw new NotImplementedException("not implemented");',
    rules: ["The namespace follows the folder: src/Shop/Cart.cs has `namespace NAME.Shop;`. A class cannot have the name of one of its methods: give it another one then, such as CartTools. Add a library with `dotnet add package Name` in the folder of the .csproj."],
  },
  php: {
    files: ({ name }) => ({ "composer.json": json({ name: `app/${slug(name)}`, autoload: { "psr-4": { [`${name}\\`]: "src/" } } }) }),
    commands: ({ tool: [php = "php"], own }) => own.filter((f) => f.startsWith("bin/")).map((f) => ({ run: [php, "-n", "-l", f] })),
    loads: true,
    program: /^bin\//,
    starts: script("php"),
    empty: 'throw new \\LogicException("not implemented");',
    rules: ["The namespace follows the folder: src/Shop/Cart.php has `namespace NAME\\Shop;` and one class with the name of the file. Loading a file must start nothing; programs are in bin/ and load vendor/autoload.php."],
  },
  ruby: {
    commands: ({ tool: [ruby = "ruby"], own }) => own.filter((f) => f.startsWith("bin/")).map((f) => ({ run: [ruby, "-c", f] })),
    loads: true,
    program: /^bin\//,
    starts: script("ruby"),
    empty: 'raise NotImplementedError, "not implemented"',
    rules: ["Load other files with `require_relative`. Loading a file in lib/ must start nothing; programs are in bin/. List every library in a Gemfile."],
  },
  dart: {
    files: ({ name, version }) => ({ "pubspec.yaml": `name: ${name}\nversion: 0.1.0\npublish_to: none\n\nenvironment:\n  sdk: ^${major(version, "3.4")}.0\n\ndependencies:\n` }),
    commands: ({ tool: [dart = "dart"], dir }) => [...(existsSync(join(dir, ".dart_tool", "package_config.json")) ? [] : [{ run: [dart, "--suppress-analytics", "pub", "get"] }]), { run: [dart, "--suppress-analytics", "analyze", "--no-fatal-warnings"] }],
    program: /^bin\//,
    starts: (o) => ({ build: ["dart", "pub", "get", "-C", o.out], ...script("dart")(o) }),
    empty: 'throw UnimplementedError("not implemented");',
    rules: ["Import other files as `package:NAME/src/folder/file.dart`. Add a library with `dart pub add name` in the folder of pubspec.yaml."],
  },
  cpp: {
    ...cFamily("c++20", "c++"),
    empty: 'throw std::logic_error("not implemented");',
    rules: ["Declare what others use in a header beside the .cpp file, with the same name: src/shop/cart.hpp for src/shop/cart.cpp. Include it with its path below src: `#include \"shop/cart.hpp\"`."],
  },
  c: {
    ...cFamily("c11", "c"),
    empty: "abort();",
    rules: ["Declare what others use in a header beside the .c file, with the same name: src/shop/cart.h for src/shop/cart.c. Include it with its path below src: `#include \"shop/cart.h\"`. All files share their names: begin the ones others can see with the name of the file."],
  },
};

/** A first build may have to download and compile the libraries. */
const BUILD_LIMIT_MS = 600_000;

/**
 * Before the first build of a command: chooses a toolchain that builds here, as the gate does. Every build after that
 * uses it, also the one of the finished program. Without any, no error of a build says something about the port. `again`: the command that needs it.
 */
export async function chooseToolchain(pair: AdapterPair, again: string): Promise<void> {
  const compiler = pair.toolchains.find((t) => t.adapter === "target")!;
  const problem = await compiler.probe?.();
  if (problem === undefined) return;
  const { doctor } = TARGETS[pair.targetLang]!;
  const report = doctor === undefined ? undefined : await doctorReport({ task: doctor, home: homedir(), env: process.env, platform: process.platform });
  const lacking = report?.checks.filter((c) => !c.ok) ?? [];
  const said = lacking.length === 0 ? `${problem}. ${compiler.installHint}` : doctorText({ ...report!, checks: lacking }, paint).trimEnd();
  throw new CliStop(3, `nothing was built, because this computer cannot build ${languageName(pair.targetLang)} programs now. The port is not the reason:\n${said.replace(/^/gm, "    ")}\nThen run ${again} again.`);
}

/** Compiles the port in `dir` and calls nothing. `own`: the files of the package that is checked. */
export async function plainBuild(pair: AdapterPair, dir: string, own: readonly string[]): Promise<BuildResult> {
  const target = TARGETS[pair.targetLang]!;
  const { versionQuery, installHint } = pair.toolchains.find((t) => t.adapter === "target")!;
  const flags = versionQuery.args.findIndex((a) => a.startsWith("-") || a === "version");
  const tool = [versionQuery.command, ...versionQuery.args.slice(0, flags)];
  for (const { run, vars = {} } of target.commands({ tool, dir, own })) {
    const [command = "", ...args] = run;
    const env = childEnv({ toolchainVars: KIT_ENV_VARS, vars, keyValues: currentKeyValues() });
    const r = await runChild({ command, args, cwd: dir }, { stdin: "", env, timeoutMs: BUILD_LIMIT_MS, rawStdoutLimitBytes: 64 * 1024 * 1024 });
    if (r.kind === "spawn error") return { exitCode: 127, output: `"${command}" did not start: ${r.message}. ${installHint}` };
    if (r.kind !== "exited") return { exitCode: 124, output: `${run.slice(0, 3).join(" ")} did not finish within ${BUILD_LIMIT_MS / 60_000} minutes` };
    if (r.code !== 0) return { exitCode: r.code ?? 1, output: `${r.stdout.toString("utf8")}${r.stderr}`.replace(/\r\n/g, "\n") };
  }
  if (!target.loads) return { exitCode: 0, output: "" };
  const adapter = pair.target();
  try {
    return await adapter.build(dir);
  } finally {
    adapter.dispose?.();
  }
}
