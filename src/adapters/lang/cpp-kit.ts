// C++ as a language kit (see kit.ts). C++ cannot list its functions and fields,
// so a parser finds their names, and every public function, struct and enum gets
// one added line. The types come from the compiler: the templates in
// harness/cpp/rewa.hpp know how to read, write and describe them. What the
// compiler refuses in the added lines is left out again, with its reason, so one
// unusual function does not keep the others from being checked.

import { parser } from "@lezer/cpp";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { cacheFolder } from "../../temp.js";
import { basename, join } from "node:path";
import { type LanguageKit, KitBuildError, type Shell, findTool, harnessDir } from "./kit.js";

type Node = ReturnType<typeof parser.parse>["topNode"];

// ---------------------------------------------------------------------------
// The program

interface Param {
  name?: string;
  type: string;
  optional: boolean;
}

interface Fn {
  /** Namespaces around it. */
  space: string[];
  /** Classes around it. */
  owner: string[];
  name: string;
  file: string;
  params: Param[];
  error?: string;
}

/** A struct or an enum: `line` tells the runner its fields or names. */
interface Data {
  file: string;
  line: string;
}

export interface CppProgram {
  functions: Fn[];
  data: Data[];
  /** Function bodies, by name. */
  bodies: Map<string, { file: string; params: Param[] }[]>;
}

/** Namespaces that libraries use for what is not part of their interface. */
const PRIVATE_SPACE = /^(?:details?|internal|impl|_\w*|)$/;
const TEXT_LIMIT = 200;

const code = (s: string): string => s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ").replace(/\s+/g, " ").trim();

function* children(n: Node): Generator<Node> {
  for (let c = n.firstChild; c !== null; c = c.nextSibling) yield c;
}
const all = (n: Node, name: string): Node[] => [...children(n)].filter((c) => c.name === name);

/** The function declarator in `f()`, `& f()` or `* f()`. */
function functionIn(n: Node): Node | null {
  const inner = n.getChild("ReferenceDeclarator") ?? n.getChild("PointerDeclarator");
  return n.getChild("FunctionDeclarator") ?? (inner === null ? null : functionIn(inner));
}

/** The name a parameter or field declares: the identifier inside its declarators. */
function nameIn(n: Node, before: number): Node | undefined {
  for (const c of children(n)) {
    if (c.from >= before) return undefined;
    if (c.name === "Identifier" || c.name === "FieldIdentifier") return c;
    const inner = /Declarator$/.test(c.name) ? nameIn(c, before) : undefined;
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/** `headers`: whether the public functions are the ones in header files. */
export function readCppProgram(files: ReadonlyMap<string, string>): CppProgram {
  const p: CppProgram = { functions: [], data: [], bodies: new Map() };
  const headers = [...files.keys()].some((f) => HEADER.test(f));

  for (const [file, raw] of files) {
    // The parser reads a preprocessor line only up to "\n".
    const text = raw.replace(/\r\n?/g, "\n");
    const at = (n: Node): string => text.slice(n.from, n.to);
    const header = HEADER.test(file);

    const paramsOf = (list: Node): Param[] => [...children(list)].filter((c) => /ParameterDeclaration$/.test(c.name)).map((c): Param => {
      const own = at(c);
      const equal = c.name === "OptionalParameterDeclaration" ? own.indexOf("=") : -1;
      const end = equal === -1 ? c.to : c.from + equal;
      const id = nameIn(c, end);
      return { type: code(id === undefined ? text.slice(c.from, end) : `${text.slice(c.from, id.from)} ${text.slice(id.to, end)}`), optional: equal !== -1, ...(id === undefined ? {} : { name: at(id) }) };
    }).filter((x) => x.type !== "void");

    const functionOf = (item: Node, space: string[], owner: string[], template: boolean, open: boolean): void => {
      const declarator = functionIn(item);
      const list = declarator?.getChild("ParameterList");
      if (declarator === null || list == null || /=\s*delete\s*;?$/.test(at(item))) return;
      const params = paramsOf(list);
      const scoped = declarator.getChild("ScopedIdentifier");
      const id = declarator.getChild("Identifier") ?? declarator.getChild("FieldIdentifier") ?? scoped?.lastChild;
      if (id == null || !/^\w+$/.test(at(id))) return;
      const name = at(id);
      if (item.name === "FunctionDefinition") p.bodies.set(name, [...(p.bodies.get(name) ?? []), { file, params }]);
      if (!open || scoped !== null || name === "main") return;
      const error = template || params.some((x) => /\bauto\b/.test(x.type)) ? "it is a template; give it a plain function with fixed types" : /\.\.\.\s*\)$/.test(at(list)) ? "it takes any number of arguments" : undefined;
      p.functions.push({ space, owner, name, file, params, ...(error === undefined ? {} : { error }) });
    };

    const dataOf = (item: Node, space: string[], owner: string[], name: string, template: Node | undefined): void => {
      const path = [...space, ...owner, name].join("::");
      const list = item.getChild("FieldDeclarationList");
      const values = item.getChild("EnumeratorList");
      if (values !== null && template === undefined) {
        const names = all(values, "Enumerator").map((e) => at(e.firstChild!));
        // kFast is the usual style for a constant with the name Fast.
        const shown = names.every((n) => /^k[A-Z]/.test(n)) ? names.map((n) => n.slice(1)) : names;
        if (names.length > 0) p.data.push({ file, line: `template <> struct rewa::Names<${path}> { static constexpr std::pair<${path}, const char*> all[] = {${names.map((n, i) => `{${path}::${n}, "${shown[i]}"}`).join(", ")}}; };` });
      }
      if (list === null || item.getChild("BaseClassClause") !== null) return;
      const fields: { name: string; optional: boolean }[] = [];
      let open = item.name === "StructSpecifier";
      for (const c of children(list)) {
        if (c.name === "AccessSpecifier") open = at(c).startsWith("public");
        if (c.name !== "FieldDeclaration" || c.getChild("static") !== null || functionIn(c) !== null) continue;
        const ids = all(c, "FieldIdentifier");
        const declared = c.getChild("PointerDeclarator") ?? c.getChild("ReferenceDeclarator") ?? c.getChild("ArrayDeclarator");
        // After `double x = 0,` the parser reads `y{1};` as a type with a value.
        const names = ids.length > 0 ? ids : [declared === null ? undefined : nameIn(declared, c.to), c.getChild("InitializerList") === null ? undefined : c.getChild("TypeIdentifier")].filter((x) => x != null).slice(0, 1);
        if (names.length > 0 && !open) return;
        for (const n of names) fields.push({ name: at(n), optional: /^\s*[={]/.test(text.slice(n.to, c.to)) });
      }
      const params = template === undefined ? [] : [...children(template.getChild("TemplateParameterList")!)].filter((c) => /Declaration$/.test(c.name));
      const names = params.map((x) => /(\w+)\s*(?:=.*)?$/s.exec(at(x))?.[1] ?? "");
      if (fields.length === 0 || names.includes("") || params.some((x) => at(x).includes("..."))) return;
      const type = names.length === 0 ? path : `${path}<${names.join(", ")}>`;
      const head = `template <${params.map((x) => code(at(x)).replace(/=.*$/, "")).join(", ")}>`;
      p.data.push({ file, line: `${head} struct rewa::Object<${type}> { static constexpr const char* name = "${name}"; static constexpr std::tuple fields{${fields.map((f) => `rewa::Field{"${f.name}", &${type}::${f.name}, ${f.optional}}`).join(", ")}}; };` });
    };

    const walk = (node: Node, space: string[], owner: string[], openIn: boolean): void => {
      let open = openIn;
      for (const c of children(node)) {
        const template = c.name === "TemplateDeclaration" ? c : undefined;
        for (const item of template === undefined ? [c] : children(c)) {
          const typedef = item.name === "TypeDefinition" ? item.getChild("TypeIdentifier") : null;
          for (const type of [item, ...children(item)]) {
            if (!/^(?:Struct|Class|Enum)Specifier$/.test(type.name)) continue;
            const id = type.getChild("TypeIdentifier") ?? typedef;
            if (id === null || (owner.length > 0 && !open)) continue;
            dataOf(type, space, owner, at(id), template);
            const list = type.getChild("FieldDeclarationList");
            if (list !== null && template === undefined) walk(list, space, [...owner, at(id)], type.name === "StructSpecifier");
          }
          if (item.name === "AccessSpecifier") open = at(item).startsWith("public");
          else if (item.name === "NamespaceDefinition") {
            const names = [...children(item)].filter((x) => /Identifier$/.test(x.name)).map(at);
            const body = item.getChild("CompoundStatement");
            if (body !== null) walk(body, [...space, ...names], owner, open && names.length > 0 && !names.some((n) => PRIVATE_SPACE.test(n)));
          } else if (item.name === "LinkageSpecification") walk(item.getChild("CompoundStatement") ?? item, space, owner, open);
          else if (owner.length === 0 && (item.name === "Declaration" || item.name === "FunctionDefinition")) functionOf(item, space, owner, template !== undefined, open && (headers ? header : item.getChild("static") === null));
          else if (owner.length > 0 && (item.name === "FieldDeclaration" || item.name === "FunctionDefinition")) functionOf(item, space, owner, template !== undefined, open && item.getChild("static") !== null && (header || !headers));
        }
      }
    };
    walk(parser.parse(text).topNode, [], [], true);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Added lines

interface Added {
  /** The file that has to be included for it. */
  file: string;
  line: string;
  /** The line to use when the compiler refuses the other one. */
  refused?: (reason: string) => string;
}

const text = (s: string): string => JSON.stringify(s);

function addedLines(p: CppProgram): Added[] {
  const out: Added[] = p.data.map((d) => ({ file: d.file, line: d.line }));
  // One function may be declared more than once; the first declaration has the defaults.
  const functions = new Map<string, Fn>();
  for (const f of p.functions) {
    const key = `${[...f.space, ...f.owner, f.name].join("::")}(${f.params.map((x) => x.type.replace(/\s/g, "")).join(",")})`;
    if (!functions.has(key)) functions.set(key, f);
  }
  const count = new Map<string, number>();
  const pathOf = (f: Fn): string => [...f.space, ...f.owner, f.name].join("::");
  for (const f of functions.values()) count.set(pathOf(f), (count.get(pathOf(f)) ?? 0) + 1);
  for (const f of functions.values()) {
    const path = pathOf(f);
    const overloaded = count.get(path)! > 1;
    const types = f.params.map((x) => x.type);
    const symbol = overloaded ? `${path}(${types.join(",")})` : path;
    const body = p.bodies.get(f.name)?.find((b) => b.params.length === f.params.length) ?? p.bodies.get(f.name)?.[0];
    const names = f.params.map((x, i) => x.name ?? body?.params[i]?.name ?? `arg${i}`);
    const file = body?.file ?? f.file;
    const head = JSON.stringify({ owner: [...f.space, ...f.owner].join("::") || basename(file).replace(/\..*$/, ""), name: f.name, symbol, file }).slice(0, -1);
    const refused = (reason: string): string => `static const bool rewa_$ID = ::rewa::enlist(${text(symbol)}, ${text(`${head},"params":${JSON.stringify(names.map((name) => ({ name, type: null })))},"returns":null,"error":${JSON.stringify(reason)}}`)}, nullptr);`;
    const error = f.error ?? (body === undefined ? "no source file defines it" : undefined);
    // In full: `using namespace std` may bring in a function with the same name.
    const own = `::${path}`;
    const result = `decltype(${own}(${types.map((t) => `::std::declval<${t}>()`).join(", ")}))`;
    const at = overloaded ? `static_cast<${result} (*)(${types.join(", ")})>(&${own})` : `&${own}`;
    const needed = f.params.findIndex((x) => x.optional);
    const call = `static const bool rewa_$ID = ::rewa::add<${needed === -1 ? f.params.length : needed}>(${text(symbol)}, ${text(head)}, {${names.map(text).join(", ")}}, ${at}, [](auto&&... x) -> decltype(auto) { return ${own}(static_cast<decltype(x)&&>(x)...); });`;
    const inside = (line: string): string => (f.space.length === 0 ? line : `namespace ${f.space.join("::")} { ${line} }`);
    out.push(error === undefined ? { file: f.file, line: inside(call), refused } : { file: f.file, line: refused(error) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Building

const HEADER = /\.(?:h|hh|hpp|hxx)$/;
/** Included first, because they cannot be inside extern "C". */
const C_HEADERS = ["cctype", "cfloat", "climits", "cmath", "cstdint", "cstdio", "cstdlib", "cstring", "ctime"].map((h) => `#include <${h}>\n`).join("");
const MAX_ROUNDS = 8;
/** Signed overflow, a bad cast (which g++ does not count to undefined), an index out of bounds or an empty optional ends the program instead of giving a wrong value. */
const CHECKS = [
  "-fsanitize=undefined,float-cast-overflow", "-fsanitize-trap=undefined,float-cast-overflow", "-D_GLIBCXX_ASSERTIONS", "-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE",
  // Zig switches the assertions of its libc++ off here.
  "-D_LIBCPP_ASSERTION_SEMANTIC_DEFAULT=_LIBCPP_ASSERTION_SEMANTIC_HARDENING_DEPENDENT",
];

/** Compilers to try: $CXX, then those on PATH. */
function compilers(): string[][] {
  const own = (process.env.CXX ?? "").trim();
  const found = [["clang++"], ["g++"], ["zig", "c++"]].map(([name, ...rest]) => [findTool(name!), ...rest]).filter(([tool]) => existsSync(tool!));
  const all = [...(own === "" ? [] : [existsSync(own) ? [own] : own.split(/\s+/)]), ...found];
  return all.length > 0 ? all : [["clang++"]];
}

interface Compiler {
  command: string;
  flags: string[];
  /** Folder with rewa.hpp, its precompiled form and the compiled main.cpp. */
  kit: string;
}

/** The compiler that works, with the newest standard it knows, and the runner's own part, compiled once per machine. */
let chosen: { key: string; ready: Promise<Compiler> } | undefined;

async function choose(sh: Shell): Promise<Compiler> {
  const sources = ["rewa.hpp", "main.cpp"].map((f) => [f, readFileSync(join(harnessDir("cpp"), f), "utf8")] as const);
  let first: unknown;
  for (const [command, ...before] of compilers()) {
    for (const checks of [CHECKS, ["-ftrapv", ...CHECKS.slice(2)]]) {
      for (const standard of ["-std=c++23", "-std=c++20"]) {
        // A product and a sum are rounded one after the other, as in other languages, also on a processor that can do both at once.
        const flags = [...before, standard, "-O0", "-g0", "-w", "-ffp-contract=off", ...checks];
        try {
          const version = await sh(command!, [...before, "--version"], tmpdir());
          const kit = join(cacheFolder("rewa-cpp"), createHash("sha256").update(JSON.stringify([command, flags, version, sources])).digest("hex").slice(0, 16));
          const made = [["rewa.hpp.gch", "-x", "c++-header", "rewa.hpp"], ["main.o", "-c", "main.cpp"]] as const;
          if (![...sources, ...made].every(([f]) => existsSync(join(kit, f)))) {
            mkdirSync(kit, { recursive: true });
            // Another process may do the same now, so no file changes once it is there.
            for (const [f, content] of sources) if (!existsSync(join(kit, f))) try { writeFileSync(join(kit, f), content, { flag: "wx" }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
            await Promise.all(made.map(async ([to, ...args]) => {
              const own = `${process.pid}-${to}`;
              await sh(command!, [...flags, ...args, "-o", own], kit);
              try { renameSync(join(kit, own), join(kit, to)); } catch { rmSync(join(kit, own), { force: true }); }
            }));
          }
          return { command: command!, flags, kit };
        } catch (e) {
          if (!(e instanceof KitBuildError)) throw e;
          first ??= e;
        }
      }
    }
  }
  throw first;
}

async function compiler(sh: Shell): Promise<Compiler> {
  const key = JSON.stringify(compilers());
  if (chosen?.key !== key) {
    const ready = choose(sh);
    chosen = { key, ready };
    ready.catch(() => { if (chosen?.ready === ready) chosen = undefined; });
  }
  return chosen.ready;
}

/** Runs the jobs, a few at a time; throws the first error in their order. */
async function inParallel(jobs: readonly (() => Promise<unknown>)[]): Promise<void> {
  const errors: unknown[] = [];
  const left = [...jobs.entries()];
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
    for (let job = left.shift(); job !== undefined; job = left.shift()) await job[1]().catch((e: unknown) => { errors[job![0]] = e; });
  }));
  for (const e of errors) if (e !== undefined) throw e;
}

/** Lines of `file` that the compiler's errors come from, with the first error for each. */
function refusedLines(said: string, file: string): Map<number, string> {
  const out = new Map<number, string>();
  let error = "";
  for (const l of said.split("\n")) {
    error = /\berror: (.*)$/.exec(l)?.[1] ?? error;
    const at = l.startsWith(`${file}:`) ? /^:(\d+):/.exec(l.slice(file.length))?.[1] : undefined;
    if (at !== undefined && !out.has(Number(at))) out.set(Number(at), error || (/\berror: (.*)/.exec(said.slice(said.indexOf(l)))?.[1] ?? "the compiler refused it"));
  }
  return out;
}

async function prepare({ root, out, files, sh }: { root: string; out: string; files: string[]; sh: Shell }): Promise<{ command: string; args: string[]; cwd: string }> {
  const read = new Map(files.filter((f) => FILE.test(f)).map((f) => [f, readFileSync(join(root, f), "utf8")]));
  // A file with `main` is a program that uses the library.
  const sources = new Map([...read].filter(([, s]) => !/^\s*(?:int|auto)\s+main\s*\(/m.test(s)));
  const program = readCppProgram(sources);
  const added = addedLines(program);
  if (!added.some((a) => /::rewa::(?:add|enlist)/.test(a.line))) throw new KitBuildError(1, "no public function: REWA calls functions that a header declares, or without a header the functions of the .cpp files that are not static");
  const cxx = await compiler(sh);
  const object = (i: number | string): string => join(out, `${i}.o`);
  const folders = new Set([...sources.keys()].flatMap((f) => [...f.matchAll(/(?<=^|\/)(?:include|inc|src)(?=\/)/g)].map((m) => f.slice(0, m.index + m[0].length))));
  // Only for #include "...": a file such as src/string.h must not stand in for the one of the system.
  const quoted = [".", ...folders].flatMap((d) => ["-iquote", join(root, d)]);
  const flags = [...cxx.flags, ...quoted, ...[...folders].filter((d) => !d.endsWith("src")).map((d) => `-I${join(root, d)}`)];
  const vars = Object.fromEntries(["CPATH", "LIBRARY_PATH"].flatMap((v) => (process.env[v] === undefined ? [] : [[v, process.env[v]!]])));
  const slash = (path: string): string => path.replaceAll("\\", "/");
  const code = [...sources.keys()].filter((f) => !HEADER.test(f));
  const headers = [...new Set(added.map((a) => a.file).filter((f) => HEADER.test(f)))];
  // C code is compiled as C. Its header gets extern "C", unless it has that itself.
  const isC = (f: string): boolean => f.endsWith(".c") || (HEADER.test(f) && !/extern\s+"C"/.test(sources.get(f)!) && program.functions.some((x) => x.file === f && program.bodies.get(x.name)?.[0]?.file.endsWith(".c")));
  const include = (fs: readonly string[]): string => fs.map((f) => (isC(f) ? `${C_HEADERS}extern "C" {\n#include ${text(slash(join(root, f)))}\n}\n` : `#include ${text(slash(join(root, f)))}\n`)).join("");

  // The program as it was written, so its own errors come first and in the compiler's words. Without a header the
  // functions of a file are only known inside it, so the added lines include it and it is compiled a second time.
  const own = code.map((f, i) => () => sh(cxx.command, [...(f.endsWith(".c") ? [...flags.filter((x) => !x.startsWith("-std=")), "-x", "c"] : flags), "-c", f, "-o", object(i)], root, vars));
  if (headers.some((f) => !isC(f))) {
    writeFileSync(join(out, "headers.cpp"), include(headers.filter((f) => !isC(f))));
    own.push(() => sh(cxx.command, [...flags, "-c", join(out, "headers.cpp"), "-o", object("headers")], root, vars));
  }

  const units = (headers.length > 0 ? [headers] : code.map((f) => [f])).map((from, i) => ({ from, name: `calls-${i}.cpp`, lines: added.filter((a) => from.includes(a.file)), refused: new Map<number, string>() }));
  const compile = async (u: (typeof units)[number]): Promise<void> => {
    const before = include(u.from);
    const skip = before.split("\n").length;
    const path = join(out, u.name);
    for (let round = 0; ; round++) {
      writeFileSync(path, `${before}${u.lines.map((a, i) => (!u.refused.has(i) ? a.line : (a.refused?.(`REWA cannot call it: ${u.refused.get(i)}`.slice(0, TEXT_LIMIT)) ?? "")).replaceAll("$ID", String(i))).join("\n")}\n`);
      try {
        await sh(cxx.command, [...flags, "-include", join(cxx.kit, "rewa.hpp"), "-c", path, "-o", object(u.name)], root, vars);
        return;
      } catch (e) {
        if (!(e instanceof KitBuildError) || e.exitCode >= 124 || round >= MAX_ROUNDS) throw e;
        const lines = [...refusedLines(e.log ?? e.output, path)].filter(([line]) => line >= skip && !u.refused.has(line - skip));
        if (lines.length === 0) throw e;
        for (const [line, reason] of lines) u.refused.set(line - skip, reason);
      }
    }
  };
  await inParallel([...own, ...units.map((u) => () => compile(u))]);
  const exe = join(out, process.platform === "win32" ? "runner.exe" : "runner");
  const objects = [join(cxx.kit, "main.o"), ...units.map((u) => object(u.name)), ...(headers.length > 0 ? code.map((_, i) => object(i)) : [])];
  await sh(cxx.command, [...flags, ...objects, "-o", exe, ...(process.platform === "win32" ? ["-Wl,--stack,268435456"] : ["-pthread"])], out, vars);
  return { command: exe, args: [out], cwd: root };
}

const FILE = /\.(?:c|cpp|cc|cxx|h|hh|hpp|hxx)$/;

export const cpp: LanguageKit = {
  id: "cpp",
  utf8Text: true,
  sortedTables: true,
  zeroEndsMessage: true,
  title: "C++",
  file: FILE,
  test: /(^|\/)([Tt]ests?|testing|benchmarks?|examples?)\/|(^|\/)test_\w+\.\w+$|[_.-](?:tests?|spec)\.\w+$|[a-z\d]Tests?\.\w+$/,
  manifest: /^CMakeLists\.txt$/,
  toolchain: () => {
    const [command, ...before] = compilers()[0]!;
    return {
      name: "c++",
      versionQuery: { command: command!, args: [...before, "--version"] },
      installHint: "Install a C++20 compiler (clang++, g++, or Zig from https://ziglang.org/download/) and put it on PATH or set CXX.",
      envVars: ["CXX"],
    };
  },
  prepare,
  types: { null: "void", bool: "bool", int: "std::int64_t", float: "double", decimal: "std::string", str: "std::string", bytes: "std::vector<std::uint8_t>", datetime: "std::chrono::system_clock::time_point", list: "std::vector<T>", set: "std::set<T>", map: "std::map<K, V>" },
  optional: "std::optional<T>",
  any: "std::variant<...>",
  anyOf: (types) => `std::variant<${types.join(", ")}>`,
  record: (name, fields) => `struct ${name} { ${fields.map((f) => `${f.type} ${f.name};`).join(" ")} };`,
  words: "alignas alignof and and_eq asm auto bitand bitor bool break case catch char char8_t char16_t char32_t class compl concept const consteval constexpr constinit const_cast continue co_await co_return co_yield decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast requires return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while xor xor_eq",
  int: { min: "-9223372036854775808", max: "9223372036854775807" },
  errors: {
    general: ["runtime_error", "logic_error", "exception", "Error"],
    value: ["invalid_argument", "domain_error"],
    range: ["out_of_range", "range_error", "length_error", "overflow_error", "underflow_error", "invalid_argument"],
    type: ["invalid_argument", "bad_variant_access", "bad_optional_access"],
    index: ["out_of_range"],
    key: ["out_of_range", "invalid_argument"],
    zero: ["domain_error"],
    syntax: ["invalid_argument"],
    unsupported: ["logic_error", "runtime_error"],
  },
  naming: "snake",
  declare: (name, params, returns) => `${returns} ${name}(${params.map((p) => `${/^(?:bool|double|std::int64_t)$/.test(p.type) ? p.type : `const ${p.type}&`} ${p.name}${p.optional ? " = std::nullopt" : ""}`).join(", ")})`,
  rules: [
    "Declare the public functions in a header (.hpp) and define them in a .cpp file, or write one .cpp file. REWA compiles them as C++23 or C++20.",
    "Throw where the original throws, with exactly the same message: std::invalid_argument, std::out_of_range, std::runtime_error, or a std::exception class named like the original error.",
    "Objects are plain structs with the original names, std::optional for what may be missing, and enum class for fixed texts. A value of several types is a std::variant.",
    "An argument the original changes in place is a non-const reference. Signed overflow, an index out of bounds and a crash fail the check.",
  ],
};
