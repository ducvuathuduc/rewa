/**
 * catalog-traps: runs every expression of src/catalog/traps.ts in its own
 * language and compares the results with the table.
 *
 * Usage: node dist-scripts/scripts/catalog-traps.js [language...]
 *
 * node, python, go and rustc come from PATH, the others from JAVA_HOME,
 * KOTLIN_HOME, DOTNET_ROOT, PHP_HOME, RUBY_HOME and DART_SDK, or from PATH.
 * The C++ compiler is CXX, or zig c++.
 * Exit 0 when every result is as written, 1 otherwise.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TRAPS } from "../src/catalog/traps.js";

interface Case {
  code: string;
  expected: string;
  /** The results of all inputs, for a run that prints every one of them. */
  all?: string;
}

interface Language {
  file: string;
  program(cases: readonly Case[]): string;
  /** Commands to run in the folder of the program; the last one prints the results. */
  commands(): string[][];
  extra?(): Record<string, string>;
}

const tool = (home: string, path: string, name: string): string => (process.env[home] === undefined ? name : join(process.env[home], path));
const java = (...args: string[]): string[] => [tool("JAVA_HOME", "bin/java", "java"), "-Dstdout.encoding=UTF-8", "-Duser.language=en", "-Duser.country=US", ...args];
/** CXX as the C++ kit reads it: a path, or a command with arguments. */
const cxx = (process.env.CXX ?? "").trim() || "zig c++";
const OLD = '"equal items in their old order"';
const NEW = '"equal items in another order"';
const lines = (cases: readonly Case[], one: (code: string, i: number) => string): string => cases.map((c, i) => one(c.code, i)).join("\n");

const LANGUAGES: Readonly<Record<string, Language>> = {
  typescript: {
    file: "main.mjs",
    commands: () => [["node", "main.mjs"]],
    program: (cases) => `const marked = () => Array.from({ length: 50 }, (_, i) => i);
const order = (xs) => (xs.slice(0, 25).every((x, i) => i === 0 || x > xs[i - 1]) ? ${OLD} : ${NEW});
const show = (i, f) => { let r; try { r = f(); } catch { r = "an error"; } console.log(i + "\\t" + (Array.isArray(r) ? r.join(", ") : r)); };
${lines(cases, (code, i) => `show(${i}, () => (${code}));`)}
`,
  },
  python: {
    file: "main.py",
    commands: () => [["python", "-X", "utf8", "main.py"]],
    program: (cases) => `import decimal, json, math, re
from datetime import date
def order(xs): return ${OLD} if xs[:25] == sorted(xs[:25]) else ${NEW}
def show(i, f):
    try: r = f()
    except Exception: r = "an error"
    print(f"{i}\\t{', '.join(map(str, r)) if isinstance(r, list) else r}")
${lines(cases, (code, i) => `show(${i}, lambda: (${code}))`)}
`,
  },
  java: {
    file: "Main.java",
    commands: () => [java("Main.java")],
    program: (cases) => `import java.math.*; import java.nio.charset.StandardCharsets; import java.time.LocalDate; import java.util.*; import java.util.concurrent.Callable; import java.util.regex.Pattern; import java.util.stream.*;
public class Main {
  static String order(List<Integer> xs) { return xs.subList(0, 25).equals(xs.subList(0, 25).stream().sorted().toList()) ? ${OLD} : ${NEW}; }
  static void show(int i, Callable<?> f) {
    Object r; try { r = f.call(); } catch (Throwable e) { r = "an error"; }
    System.out.println(i + "\\t" + (r instanceof Collection<?> c ? c.stream().map(String::valueOf).collect(Collectors.joining(", ")) : r));
  }
  public static void main(String[] args) {
${lines(cases, (code, i) => `    show(${i}, () -> ${code});`)}
  }
}
`,
  },
  kotlin: {
    file: "main.kt",
    commands: () => {
      const home = process.env.KOTLIN_HOME ?? "";
      return [
        java("-cp", join(home, "lib/kotlin-compiler.jar"), "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler", "-kotlin-home", home, "-nowarn", "-include-runtime", "-d", "main.jar", "main.kt"),
        java("-jar", "main.jar"),
      ];
    },
    program: (cases) => `import java.math.BigDecimal
import java.math.RoundingMode
import java.time.LocalDate
import kotlin.math.*
fun order(xs: List<Int>) = if (xs.take(25) == xs.take(25).sorted()) ${OLD} else ${NEW}
fun show(i: Int, f: () -> Any?) {
  val r = try { f() } catch (e: Throwable) { "an error" }
  println("$i\\t" + (if (r is Collection<*>) r.joinToString(", ") else r))
}
fun main() {
${lines(cases, (code, i) => `  show(${i}) { ${code} }`)}
}
`,
  },
  csharp: {
    file: "Program.cs",
    commands: () => [[tool("DOTNET_ROOT", "dotnet", "dotnet"), "run"]],
    extra: () => {
      const version = spawnSync(tool("DOTNET_ROOT", "dotnet", "dotnet"), ["--version"], { encoding: "utf8" }).stdout.split(".")[0];
      return { "main.csproj": `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${version}.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>\n` };
    },
    program: (cases) => `using System.Collections; using System.Globalization; using System.Text; using System.Text.Json; using System.Text.RegularExpressions;
CultureInfo.CurrentCulture = new CultureInfo("en-US");
Console.OutputEncoding = new UTF8Encoding(false);
int one = 1;
string order(List<int> xs) => xs.Take(25).SequenceEqual(xs.Take(25).Order()) ? ${OLD} : ${NEW};
List<int> sortedInPlace() { var xs = Enumerable.Range(0, 50).ToList(); xs.Sort((a, b) => a % 2 - b % 2); return xs; }
void show(int i, Func<object> f) {
  object r; try { r = f(); } catch (Exception) { r = "an error"; }
  Console.WriteLine(i + "\\t" + (r is IEnumerable e and not string ? string.Join(", ", e.Cast<object>()) : r));
}
${lines(cases, (code, i) => `show(${i}, () => ${code});`)}
`,
  },
  php: {
    file: "main.php",
    commands: () => [[tool("PHP_HOME", "php", "php"), "-n", ...(process.env.PHP_HOME === undefined ? [] : ["-d", `extension_dir=${join(process.env.PHP_HOME, "ext")}`, "-d", "extension=mbstring"]), "main.php"]],
    program: (cases) => `<?php
function sorted(array $xs, int $flags = SORT_REGULAR) { sort($xs, $flags); return $xs; }
function usorted(array $xs, callable $f) { usort($xs, $f); return $xs; }
function order(array $xs) { $half = array_slice($xs, 0, 25); return $half === sorted($half) ? ${OLD} : ${NEW}; }
function show(int $i, callable $f) {
  try { $r = $f(); } catch (\\Throwable $e) { $r = "an error"; }
  echo $i, "\\t", is_array($r) ? implode(", ", $r) : (is_bool($r) ? var_export($r, true) : $r), "\\n";
}
${lines(cases, (code, i) => `show(${i}, fn() => ${code});`)}
`,
  },
  ruby: {
    file: "main.rb",
    commands: () => [[tool("RUBY_HOME", "bin/ruby", "ruby"), "-W0", "-Eutf-8", "main.rb"]],
    program: (cases) => `require "date"
require "json"
def order(xs) = xs.first(25) == xs.first(25).sort ? ${OLD} : ${NEW}
def show(i)
  r = begin yield; rescue StandardError; "an error"; end
  puts "#{i}\\t#{r.is_a?(Array) ? r.join(", ") : r}"
end
${lines(cases, (code, i) => `show(${i}) { (${code}) }`)}
`,
  },
  go: {
    file: "main.go",
    commands: () => [["go", "run", "main.go"]],
    program: (cases) => `package main
import ("cmp"; "encoding/json"; "fmt"; "maps"; "math"; "math/big"; "reflect"; "regexp"; "slices"; "sort"; "strconv"; "strings"; "time"; "unicode/utf16"; "unicode/utf8")
var zero, one, nine = 0.0, 1, 9
var _, _, _, _, _, _, _, _, _, _ = cmp.Or[string], json.Marshal, maps.Keys[map[string]int], math.Round, big.NewInt, regexp.MatchString, sort.Slice, strconv.FormatFloat, time.Now, utf16.Encode
var _ = utf8.RuneCountInString
func order(sorter func([]int)) string {
	xs := make([]int, 50)
	for i := range xs { xs[i] = i }
	sorter(xs)
	if slices.IsSorted(xs[:25]) { return ${OLD} }
	return ${NEW}
}
func orders(f func() string) string {
	first := f()
	for range 200 { if f() != first { return "another order on each run" } }
	return first
}
func value(v any, err ...error) any {
	if len(err) > 0 && err[0] != nil { panic(err[0]) }
	if b, ok := v.([]byte); ok { return string(b) }
	if reflect.TypeOf(v).Kind() == reflect.Slice { return strings.Join(strings.Fields(strings.Trim(fmt.Sprint(v), "[]")), ", ") }
	return v
}
func show(i int, f func() any) {
	defer func() { if recover() != nil { fmt.Printf("%d\\tan error\\n", i) } }()
	r := f()
	fmt.Printf("%d\\t%v\\n", i, r)
}
func main() {
${lines(cases, (code, i) => `	show(${i}, func() any { return value(${code}) })`)}
}
`,
  },
  rust: {
    file: "main.rs",
    commands: () => [["rustc", "main.rs", "-o", "main.exe"], ["./main.exe"]],
    program: (cases) => `#![allow(arithmetic_overflow, unconditional_panic, unused)]
use std::{collections::HashMap, fmt::Display, panic::{catch_unwind, AssertUnwindSafe}};
trait Show { fn show(&self) -> String; }
macro_rules! plain { ($($t:ty),*) => { $(impl Show for $t { fn show(&self) -> String { self.to_string() } })* } }
plain!(f64, i32, i64, i128, usize, bool, String, &str);
impl<T: Display> Show for Vec<T> { fn show(&self) -> String { self.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", ") } }
impl<T: Display, E> Show for Result<T, E> { fn show(&self) -> String { match self { Ok(x) => x.to_string(), Err(_) => "an error".into() } } }
fn order(sorter: impl FnOnce(&mut Vec<i32>)) -> String {
    let mut xs: Vec<i32> = (0..50).collect();
    sorter(&mut xs);
    if xs[..25].is_sorted() { ${OLD}.into() } else { ${NEW}.into() }
}
fn orders(f: impl Fn() -> String) -> String {
    let first = f();
    if (0..200).any(|_| f() != first) { "another order on each run".into() } else { first }
}
fn show<T: Show>(i: usize, f: impl FnOnce() -> T) {
    println!("{i}\\t{}", catch_unwind(AssertUnwindSafe(|| f().show())).unwrap_or("an error".into()));
}
fn main() {
    std::panic::set_hook(Box::new(|_| {}));
${lines(cases, (code, i) => `    show(${i}, || ${code});`)}
}
`,
  },
  cpp: {
    file: "main.cpp",
    commands: () => [[...(existsSync(cxx) ? [cxx] : cxx.split(/\s+/)), "-std=c++20", "main.cpp", "-o", "main.exe"], ["./main.exe"]],
    program: (cases) => `${["algorithm", "charconv", "chrono", "cmath", "cstdint", "format", "iostream", "map", "numeric", "optional", "ranges", "regex", "sstream", "string", "utility", "vector"].map((h) => `#include <${h}>\n`).join("")}
template <class T> std::string text(T&& x) {
  if constexpr (std::is_convertible_v<T, std::string>) return x;
  else if constexpr (std::ranges::range<T>) {
    std::string all;
    for (auto&& one : x) {
      if constexpr (std::is_same_v<std::ranges::range_value_t<T>, char>) all += one;
      else all += (all.empty() ? "" : ", ") + text(one);
    }
    return all;
  } else return std::format("{}", x);
}
// A constant expression has no undefined behaviour: the compiler takes the second function for one that has.
template <class F, int = (F{}(), 0)> std::string defined(F f) { return text(f()); }
std::string defined(...) { return "undefined behaviour"; }
std::string digits(double x, std::chars_format format) { char all[400]; return {all, std::to_chars(all, all + 400, x, format).ptr}; }
const auto space = [](unsigned char c) { return std::isspace(c) != 0; };
const auto upper = [](unsigned char c) { return static_cast<char>(std::toupper(c)); };
template <class F> std::string order(F sorter) {
  std::vector<int> xs(50);
  std::iota(xs.begin(), xs.end(), 0);
  sorter(xs);
  return std::is_sorted(xs.begin(), xs.begin() + 25) ? ${OLD} : ${NEW};
}
template <class F> void show(int i, F f) {
  std::string r;
  try { r = text(f()); } catch (const std::exception&) { r = "an error"; }
  std::cout << i << "\\t" << r << "\\n";
}
int main() {
${lines(cases, (code, i) => `  show(${i}, [] { return ${code}; });`)}
}
`,
  },
  dart: {
    file: "main.dart",
    commands: () => [[tool("DART_SDK", "bin/dart", "dart"), "main.dart"]],
    program: (cases) => `import "dart:collection";
import "dart:convert";
import "dart:math";
String order(List<int> xs) => [for (var i = 1; i < 25; i++) xs[i - 1] < xs[i]].every((x) => x) ? ${OLD} : ${NEW};
void show(int i, Object? Function() f) {
  Object? r;
  try { r = f(); } catch (_) { r = "an error"; }
  print("$i\\t\${r is Iterable ? r.join(", ") : r}");
}
void main() {
${lines(cases, (code, i) => `  show(${i}, () => ${code});`)}
}
`,
  },
};

/** The original's result a `use` entry has to give: the first one that this row does not give itself. */
function promised(key: string, own: readonly string[]): string {
  const parts = key.split("|");
  return parts.length === 1 ? key : parts.find((p, i) => p !== own[i])!;
}

function casesOf(language: string): Case[] {
  return TRAPS.flatMap((trap) => {
    const row = trap[language];
    if (row === undefined) return [];
    const own = row.runs.map((r) => r[1]);
    return [
      ...row.runs.map(([code, expected, run]) => ({ code: run ?? code, expected })),
      ...Object.entries(row.use ?? {}).map(([key, [, code]]) => ({ code, expected: promised(key, own), all: key })),
    ];
  });
}

/** Results as the table writes them. */
function written(result: string): string {
  if (result === "") return '""';
  if (/^[\u00a0\ufeff\u0085]x$/.test(result)) return "unchanged";
  if (/^\+?(?:inf|∞)$/i.test(result)) return "Infinity";
  return /^(?:true|false)$/i.test(result) ? result.toLowerCase() : result;
}

function check(id: string, language: Language): number {
  const cases = casesOf(id);
  const dir = mkdtempSync(join(tmpdir(), `catalog-traps-${id}-`));
  try {
    for (const [name, text] of Object.entries({ [language.file]: language.program(cases), ...language.extra?.() })) writeFileSync(join(dir, name), text);
    let out = "";
    for (const [command, ...args] of language.commands()) {
      const path = command!.startsWith("./") ? join(dir, command!) : command!;
      const run = spawnSync(path, args, { cwd: dir, encoding: "utf8", env: { ...process.env, DOTNET_NOLOGO: "1", DOTNET_CLI_TELEMETRY_OPTOUT: "1" } });
      if (run.status !== 0) {
        console.log(`${id}: ${command} failed\n${`${run.error?.message ?? ""}${run.stderr}${run.stdout}`.slice(0, 4000)}`);
        return 1;
      }
      out = run.stdout;
    }
    const results = new Map(out.split(/\r?\n/).filter((line) => line.includes("\t")).map((line) => [Number(line.split("\t")[0]), line.slice(line.indexOf("\t") + 1)]));
    const wrong = cases.filter((c, i) => ![c.expected, c.all].includes(written(results.get(i) ?? "no result")));
    for (const c of wrong) console.log(`${id}: ${c.code}\n  table: ${c.expected}\n  run:   ${written(results.get(cases.indexOf(c)) ?? "no result")}`);
    console.log(`${id}: ${cases.length} expressions, ${wrong.length} wrong`);
    return wrong.length;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const wanted = process.argv.slice(2);
let wrong = 0;
for (const [id, language] of Object.entries(LANGUAGES)) if (wanted.length === 0 || wanted.includes(id)) wrong += check(id, language);
process.exitCode = wrong === 0 ? 0 : 1;
