// The C++ language kit: what a port may look like, and what the runner answers.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runChild } from "../../src/engine/child-runner.js";
import { KIT_ENV_VARS, createKitSource, createKitTarget } from "../../src/adapters/lang/kit.js";
import { cpp } from "../../src/adapters/lang/cpp-kit.js";
import { bool, bytes, type Canonical, float, int, list, map, nul, object, set, str, undef } from "../../src/engine/canonical.js";
import type { CanonicalType, ObservationView, ParamSignature, UnitSignature } from "../../src/engine/types.js";

const { command, args: version } = cpp.toolchain().versionQuery;
const vars = Object.fromEntries(KIT_ENV_VARS.flatMap((v) => (process.env[v] === undefined ? [] : [[v, process.env[v]!]])));
const asked = await runChild({ command, args: version, cwd: tmpdir() }, { stdin: "", env: vars, timeoutMs: 30_000, rawStdoutLimitBytes: 1_000_000 });
const compiles = asked.kind === "exited" && asked.code === 0;
const env = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const STR: CanonicalType = { t: "str" };
const NUM: CanonicalType = { t: "float" };
const INT: CanonicalType = { t: "int" };
const listOf = (of: CanonicalType): CanonicalType => ({ t: "list", of });
const maybe = (of: CanonicalType): CanonicalType => ({ t: "union", of: [of, { t: "null" }] });
const record = (fields: Record<string, CanonicalType>): CanonicalType => ({ t: "map", key: STR, value: NUM, object: true, fields: Object.entries(fields).map(([name, type]) => ({ name, type })) });

const PORT = `
#include <algorithm>
#include <array>
#include <chrono>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <expected>
#include <functional>
#include <iostream>
#include <map>
#include <memory>
#include <numeric>
#include <optional>
#include <set>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <variant>
#include <vector>

namespace {
std::string hidden(int n) { return std::to_string(n); }
}
static int own(int n) { return n; }

namespace port {
struct Options { std::optional<bool> trim; std::optional<std::string> sep; int max_length = 100; };
enum class Order { Ascending, Descending };
enum Level { kLow = 1, kHigh = 5 };
struct Circle { double radius; };
struct Square { double side; };
using Shape = std::variant<Circle, Square>;
struct Value { std::variant<std::monostate, double, std::string, std::vector<Value>> of; };
struct Any : std::variant<std::monostate, bool, double, std::string, std::vector<Any>> { using variant::variant; };
struct Money { const double amount; };
struct Failure { std::string message; Order kind; };
class RangeError : public std::range_error { using std::range_error::range_error; };
enum class Fault { Empty, TooLong };
template <class T> struct Page { std::vector<T> items; int total; };
class Counter { public: static int next(int n) { return n + 1; } int value() const { return n_; } struct Step { int by; }; static Step step(Step s) { return {s.by * 2}; } private: static int secret(int n) { return n; } int n_ = 0; };

std::string join(const std::vector<std::string>& parts, const Options& options = {}) {
  std::string s;
  for (std::string p : parts) {
    if (options.trim == true) { p.erase(0, p.find_first_not_of(' ')); p.erase(p.find_last_not_of(' ') + 1); }
    s += (s.empty() ? "" : options.sep.value_or(",")) + p;
  }
  return s.substr(0, options.max_length);
}
std::vector<double> sorted(std::vector<double> xs, Order order) {
  std::sort(xs.begin(), xs.end());
  if (order == Order::Descending) std::reverse(xs.begin(), xs.end());
  return xs;
}
Order flip(Order order) { return order == Order::Ascending ? Order::Descending : Order::Ascending; }
Level level(Level l) { return l == kLow ? kHigh : kLow; }
std::string describe(const Any& v) {
  return std::visit([]<class T>(const T& x) -> std::string {
    if constexpr (std::is_same_v<T, std::monostate>) return "null";
    else if constexpr (std::is_same_v<T, bool>) return x ? "yes" : "no";
    else if constexpr (std::is_same_v<T, double>) return "n" + std::to_string(static_cast<int>(x));
    else if constexpr (std::is_same_v<T, std::string>) return "t" + x;
    else return std::accumulate(x.begin(), x.end(), std::string(), [](std::string s, const Any& a) { return s + describe(a); });
  }, static_cast<const Any::variant&>(v));
}
Any wrap(Any v) { return std::vector<Any>{v, Any{}}; }
double area(const Shape& shape) { return std::holds_alternative<Circle>(shape) ? std::get<Circle>(shape).radius * 3 : std::get<Square>(shape).side; }
Shape grow(Shape shape) { if (auto* c = std::get_if<Circle>(&shape)) return Square{c->radius}; return Circle{std::get<Square>(shape).side}; }
void push(std::vector<std::int64_t>& xs, std::int64_t x) { std::cout << "push " << x << "\\n"; std::printf("done\\n"); xs.push_back(x); }
int negate(std::span<double> xs) { for (double& x : xs) x = -x; return static_cast<int>(xs.size()); }
void bump(int* n) { if (n != nullptr) ++*n; }
double first(const Options* o, std::span<const double> xs) { return o == nullptr || xs.empty() ? -1 : xs[0]; }
const Options* find(const std::vector<Options>& all, int at) { return at < static_cast<int>(all.size()) ? &all[at] : nullptr; }
std::unique_ptr<Circle> circle(std::shared_ptr<Square> s) { return s ? std::make_unique<Circle>(s->side) : nullptr; }
std::unordered_map<std::string, int> counts(const std::vector<std::string>& words) { std::unordered_map<std::string, int> m; for (const auto& w : words) m[w]++; return m; }
std::set<std::string> keys(const std::map<std::string, std::int64_t>& m) { std::set<std::string> s; for (const auto& [k, v] : m) s.insert(k); return s; }
std::unordered_set<int> odd(std::unordered_set<int> xs) { std::erase_if(xs, [](int x) { return x % 2 == 0; }); return xs; }
std::pair<double, std::string> swapped(std::pair<std::string, double> p) { return {p.second, p.first}; }
std::array<int, 3> third(std::tuple<int, int, int> t) { return {std::get<2>(t), std::get<1>(t), std::get<0>(t)}; }
std::vector<std::uint8_t> reversed(std::span<const std::uint8_t> b) { return {b.rbegin(), b.rend()}; }
std::vector<std::byte> same(const std::vector<std::byte>& b) { return b; }
std::chrono::system_clock::time_point later(std::chrono::system_clock::time_point t) { return t + std::chrono::milliseconds(1500); }
Money twice(Money m) { return {m.amount * 2}; }
Page<std::string> page(const Page<std::string>& p) { return {p.items, p.total + 1}; }
char next_char(char c) { return static_cast<char>(c + 1); }
const char* greeting(const char* name) { return name == nullptr ? nullptr : "hello"; }
std::vector<std::string_view> words(std::string_view s) { return {s.substr(0, 1), s.substr(1)}; }
std::vector<bool> bits(const std::vector<bool>& xs) { return xs; }
float half(float x) { return x / 2; }
std::nullopt_t nothing() { return std::nullopt; }
int fail(int how) {
  switch (how) {
    case 0: throw std::out_of_range("too low");
    case 1: throw RangeError("out of range");
    case 2: throw std::string("a text");
    case 3: throw "a literal";
    case 4: throw 42;
    default: return how;
  }
}
std::expected<int, std::string> told(bool bad) { if (bad) return std::unexpected("bad"); return 1; }
std::expected<void, Failure> filed(bool bad) { if (bad) return std::unexpected(Failure{"wrong", Order::Descending}); return {}; }
std::expected<int, Fault> faulty(bool bad) { if (bad) return std::unexpected(Fault::TooLong); return 1; }
int add(int a, int b) { return a + b; }
int at(const std::vector<int>& xs, int i) { return xs[i]; }
int cast(double x) { return static_cast<int>(x); }
int value_of(std::optional<int> x) { return *x; }
int deep(int n) { return n == 0 ? 0 : 1 + deep(n - 1); }
std::uint32_t small(std::uint32_t n) { return n; }
std::string shown(int n) { return "int " + std::to_string(n); }
std::string shown(double x, int digits = 2) { return "double " + std::to_string(static_cast<int>(x * digits)); }
int apply(const std::function<int(int)>& f) { return f(1); }
void print_to(std::ostream& out) { out << 1; }
template <class T> T largest(const std::vector<T>& xs) { return *std::max_element(xs.begin(), xs.end()); }
namespace detail { int inner(int n) { return n; } }
}
int main_like(int n) { return own(n) + static_cast<int>(hidden(n).size()); }
`;

describe.skipIf(!compiles)("C++ kit", () => {
  let dir = "";
  const target = createKitTarget(cpp);
  const write = (root: string, files: Record<string, string>): string => {
    for (const [name, code] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), code);
    }
    return root;
  };
  const call = async (symbol: string, types: CanonicalType[], returns: CanonicalType, args: Canonical[], mutable = false): Promise<ObservationView> => {
    const params = types.map((type, i): ParamSignature => ({ name: `p${i}`, type, ...(mutable ? { mutable: true } : {}) }));
    const signature: UnitSignature = { unit: { file: "src/a.ts", symbol }, params, returns };
    return (await target.runCases!(dir, signature, [{ origin: "generated", args }], env))[0]!;
  };
  const value = async (...a: Parameters<typeof call>): Promise<Canonical | string> => {
    const o = await call(...a);
    return o === undefined ? "no answer" : o.kind === "return" ? o.value : o.kind === "throw" ? `${o.error.kind}: ${o.error.message}` : `missing: ${o.reason}`;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "rewa-cpp-kit-test-"));
    write(dir, { "port.cpp": PORT });
    expect(await target.build(dir)).toEqual({ exitCode: 0, output: "" });
  }, 180_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("fills structs by property name, with std::optional or a default for what is missing", async () => {
    const options = record({ trim: maybe({ t: "bool" }), sep: maybe(STR), maxLength: maybe(NUM) });
    expect(await value("join", [listOf(STR), maybe(options)], STR, [list([str(" a"), str("b ")]), object([["trim", bool(true)], ["maxLength", float(2)]])])).toEqual(str("a,"));
    expect(await value("join", [listOf(STR), maybe(options)], STR, [list([str("a"), str("b")]), undef])).toEqual(str("a,b"));
    expect(await value("join", [listOf(STR), maybe(options)], STR, [list([str("a"), str("b")]), nul])).toEqual(str("a,b"));
    expect(await value("join", [listOf(STR), maybe(options)], STR, [list([]), object([["unknown", bool(true)]])])).toContain("Options has no field for the property unknown");
    expect(await value("page", [record({ items: listOf(STR), total: NUM })], record({ items: listOf(STR), total: NUM }), [object([["items", list([str("x")])], ["total", float(1)]])])).toEqual(object([["items", list([str("x")])], ["total", float(2)]]));
    expect(await value("twice", [record({ amount: NUM })], record({ amount: NUM }), [object([["amount", float(2)]])])).toEqual(object([["amount", float(4)]]));
    expect(await value("twice", [record({ amount: NUM })], NUM, [object([])])).toEqual(object([["amount", float(0)]]));
  });

  it("maps texts to enumerators and back to the spelling of the original", async () => {
    const order: CanonicalType = { t: "str", values: ["ascending", "descending"] };
    expect(await value("sorted", [listOf(NUM), order], listOf(NUM), [list([float(1), float(2)]), str("descending")])).toEqual(list([float(2), float(1)]));
    expect(await value("flip", [order], order, [str("ascending")])).toEqual(str("descending"));
    expect(await value("flip", [order], order, [str("sideways")])).toContain('the text "sideways" does not fit port::Order');
    expect(await value("level", [{ t: "str", values: ["low", "high"] }], { t: "str", values: ["low", "high"] }, [str("low")])).toEqual(str("high"));
    expect(await value("level", [NUM], { t: "str", values: ["low", "high"] }, [float(5)])).toEqual(str("low"));
  });

  it("passes a value of several types as a std::variant and an object with a tag as a struct", async () => {
    const any: CanonicalType = { t: "union", of: [{ t: "null" }, { t: "bool" }, NUM, STR, listOf({ t: "union", of: [{ t: "null" }, NUM, STR] })] };
    expect(await value("describe", [any], STR, [list([float(1), str("x"), nul, bool(true)])])).toEqual(str("n1txnullyes"));
    expect(await value("wrap", [any], any, [str("x")])).toEqual(list([str("x"), nul]));
    const shape: CanonicalType = { t: "union", of: [record({ kind: { t: "str", values: ["circle"] }, radius: NUM }), record({ kind: { t: "str", values: ["square"] }, side: NUM })] };
    expect(await value("area", [shape], NUM, [object([["kind", str("circle")], ["radius", float(2)]])])).toEqual(float(6));
    expect(await value("grow", [shape], shape, [object([["kind", str("circle")], ["radius", float(2)]])])).toEqual(object([["kind", str("square")], ["side", float(2)]]));
  });

  it("reports what a call did to its arguments and what it printed", async () => {
    expect(await call("push", [listOf(INT), INT], { t: "null" }, [list([int(1)]), int(2)], true)).toMatchObject({ kind: "return", value: nul, stdout: "push 2\ndone\n", mutated: [{ position: 0, value: list([int(1), int(2)]) }, { position: 1, value: int(2) }] });
    expect(await call("negate", [listOf(NUM)], NUM, [list([float(1)])], true)).toMatchObject({ value: float(1), mutated: [{ position: 0, value: list([float(-1)]) }] });
    expect(await call("bump", [INT], { t: "null" }, [int(1)], true)).toMatchObject({ value: nul, mutated: [{ position: 0, value: int(2) }] });
    expect(await call("bump", [maybe(INT)], { t: "null" }, [nul], true)).toMatchObject({ value: nul, mutated: [{ position: 0, value: nul }] });
  });

  it("takes pointers for what may be missing", async () => {
    const options = record({ trim: maybe({ t: "bool" }), sep: maybe(STR), maxLength: NUM });
    expect(await value("first", [maybe(options), listOf(NUM)], NUM, [object([]), list([float(4)])])).toEqual(float(4));
    expect(await value("first", [maybe(options), listOf(NUM)], NUM, [nul, list([float(4)])])).toEqual(float(-1));
    expect(await value("find", [listOf(options), NUM], maybe(options), [list([object([["sep", str("x")]])]), float(0)])).toEqual(object([["trim", nul], ["sep", str("x")], ["maxLength", float(100)]]));
    expect(await value("find", [listOf(options), NUM], maybe(options), [list([]), float(0)])).toEqual(nul);
    expect(await value("circle", [maybe(record({ side: NUM }))], maybe(record({ radius: NUM })), [object([["side", float(3)]])])).toEqual(object([["radius", float(3)]]));
    expect(await value("circle", [maybe(record({ side: NUM }))], maybe(record({ radius: NUM })), [nul])).toEqual(nul);
    expect(await value("greeting", [maybe(STR)], maybe(STR), [str("x")])).toEqual(str("hello"));
    expect(await value("greeting", [maybe(STR)], maybe(STR), [nul])).toEqual(nul);
  });

  it("converts maps, sets, tuples, arrays, bytes, dates and views", async () => {
    const dictionary: CanonicalType = { t: "map", key: STR, value: NUM };
    expect(await value("counts", [listOf(STR)], dictionary, [list([str("a"), str("a")])])).toEqual(map([[str("a"), float(2)]]));
    expect(await value("keys", [dictionary], { t: "set", of: STR }, [map([[str("k"), int(1)]])])).toEqual(set([str("k")]));
    expect(await value("odd", [{ t: "set", of: INT }], { t: "set", of: INT }, [set([int(1), int(2)])])).toEqual(set([int(1)]));
    expect(await value("swapped", [{ t: "list", of: STR, items: [STR, NUM] }], { t: "list", of: STR, items: [NUM, STR] }, [list([str("a"), float(1)])])).toEqual(list([float(1), str("a")]));
    expect(await value("third", [listOf(INT)], listOf(INT), [list([int(1), int(2), int(3)])])).toEqual(list([int(3), int(2), int(1)]));
    expect(await value("reversed", [{ t: "bytes" }], { t: "bytes" }, [bytes(Uint8Array.from([1, 2, 255, 0]))])).toEqual(bytes(Uint8Array.from([0, 255, 2, 1])));
    expect(await value("reversed", [listOf(NUM)], listOf(NUM), [list([float(1), float(2)])])).toEqual(list([float(2), float(1)]));
    expect(await value("same", [{ t: "bytes" }], { t: "bytes" }, [bytes(Uint8Array.from([7]))])).toEqual(bytes(Uint8Array.from([7])));
    expect(await value("later", [{ t: "datetime" }], { t: "datetime" }, [{ t: "datetime", v: { ms: "-1" } }])).toEqual({ t: "datetime", v: { ms: "1499" } });
    expect(await value("words", [STR], listOf(STR), [str("a\"\\\u0001é🕤")])).toEqual(list([str("a"), str("\"\\\u0001é🕤")]));
    expect(await value("bits", [listOf({ t: "bool" })], listOf({ t: "bool" }), [list([bool(true), bool(false)])])).toEqual(list([bool(true), bool(false)]));
    expect(await value("next_char", [STR], STR, [str("a")])).toEqual(str("b"));
    expect(await value("next_char", [STR], STR, [str("ab")])).toContain('the text "ab" does not fit char');
    expect(await value("nothing", [], { t: "null" }, [])).toEqual(nul);
  });

  it("reads the class and text of an exception, and the error of a std::expected", async () => {
    expect(await value("fail", [NUM], NUM, [float(0)])).toBe("out_of_range: too low");
    expect(await value("fail", [NUM], NUM, [float(1)])).toBe("RangeError: out of range");
    expect(await value("fail", [NUM], NUM, [float(2)])).toBe("Error: a text");
    expect(await value("fail", [NUM], NUM, [float(3)])).toBe("Error: a literal");
    expect(await value("fail", [NUM], NUM, [float(4)])).toBe("Error: ");
    expect(await value("fail", [NUM], NUM, [float(5)])).toEqual(float(5));
    expect(await value("told", [{ t: "bool" }], NUM, [bool(true)])).toBe("Error: bad");
    expect(await value("told", [{ t: "bool" }], NUM, [bool(false)])).toEqual(float(1));
    expect(await value("filed", [{ t: "bool" }], { t: "null" }, [bool(true)])).toBe("DescendingError: wrong");
    expect(await value("filed", [{ t: "bool" }], { t: "null" }, [bool(false)])).toEqual(nul);
    expect(await value("faulty", [{ t: "bool" }], NUM, [bool(true)])).toBe("TooLongError: TooLong");
  });

  it("does not let undefined behaviour pass, and goes on after a crash", async () => {
    const lost = /^(?:no answer|missing: .*)/;
    expect(await value("add", [NUM, NUM], NUM, [float(2147483647), float(1)])).toMatch(lost);
    expect(await value("at", [listOf(NUM), NUM], NUM, [list([float(1)]), float(3)])).toMatch(lost);
    expect(await value("cast", [NUM], NUM, [float(1e300)])).toMatch(lost);
    expect(await value("value_of", [maybe(NUM)], NUM, [nul])).toMatch(lost);
    const signature: UnitSignature = { unit: { file: "a.ts", symbol: "add" }, params: [{ name: "a", type: NUM }, { name: "b", type: NUM }], returns: NUM };
    const some = await target.runCases!(dir, signature, [[1, 1], [2147483647, 1], [2, 2]].map((xs) => ({ origin: "generated", args: xs.map((x) => float(x)) })), env);
    expect([some[0], some[2]]).toMatchObject([{ value: float(2) }, { value: float(4) }]);
    expect(await value("deep", [NUM], NUM, [float(500_000)])).toEqual(float(500_000));
  });

  it("does not round a number the declared type cannot hold", async () => {
    expect(await value("small", [NUM], NUM, [float(1.5)])).toMatch(/^missing: input cannot be built: parameter n: 1\.5 does not fit unsigned int$/);
    expect(await value("small", [NUM], NUM, [float(-0)])).toContain("-0 does not fit unsigned int");
    expect(await value("small", [NUM], NUM, [float(-1)])).toContain("-1 does not fit unsigned int");
    expect(await value("half", [NUM], NUM, [float(0.1)])).toContain("0.1 does not fit float");
    expect(await value("half", [NUM], NUM, [float(-0)])).toEqual(float(-0));
    expect(await value("half", [NUM], NUM, [float(Number.NaN)])).toEqual(float(Number.NaN));
  });

  it("finds static member functions and keeps overloads apart by their number of parameters", async () => {
    expect(await value("Counter.next", [NUM], NUM, [float(1)])).toEqual(float(2));
    expect(await value("Counter.step", [record({ by: NUM })], record({ by: NUM }), [object([["by", float(2)]])])).toEqual(object([["by", float(4)]]));
    expect(await value("shown", [NUM], STR, [float(3)])).toEqual(str("int 3"));
    expect(await value("shown", [NUM, maybe(NUM)], STR, [float(3), nul])).toEqual(str("double 6"));
    for (const name of ["hidden", "own", "secret", "inner"]) expect(await value(name, [NUM], NUM, [float(1)])).toContain(`no public function for ${name}`);
  });

  it("keeps a function it cannot call out of the way of the others and says why", async () => {
    expect(await value("apply", [NUM], NUM, [float(1)])).toMatch(/the type std::function<int\s?\(int\)> has no value form REWA knows/);
    expect(await value("print_to", [NUM], NUM, [float(1)])).toMatch(/the type std::\S*ostream\S* has no value form REWA knows/);
    expect(await value("largest", [listOf(NUM)], NUM, [list([float(1)])])).toContain("it is a template; give it a plain function with fixed types");
  });

  it("gives the compiler's own words for a port that does not compile", async () => {
    const broken = write(mkdtempSync(join(dir, "broken-")), { "port.cpp": "#include <string>\nstd::string f(int x) { return x; }\nvoid g() {}\n" });
    const built = await target.build(broken);
    expect(built.exitCode).toBe(1);
    expect(built.output).toMatch(/port\.cpp:2:\d+: error: (?:no viable conversion|could not convert)/);
    expect(built.output).not.toContain("rewa::");
    const alone = write(mkdtempSync(join(dir, "alone-")), { "port.cpp": "std::string f(int x) { return {}; }\n" });
    expect((await target.build(alone)).output).toContain("port.cpp:1:");
  }, 60_000);

  it("leaves out only the function the compiler refuses", async () => {
    const odd = write(mkdtempSync(join(dir, "odd-")), {
      "lib.hpp": "#pragma once\nnamespace lib {\nint good(int n);\nint lost(int n);\n#ifdef NEVER\nint gone(int n);\n#endif\nclass Shut { struct In { int x; }; public: static int open(In in) { return in.x; } static int fine(int x) { return x; } };\n}\n",
      "lib.cpp": '#include "lib.hpp"\nint lib::good(int n) { return n + 1; }\nint gone(int n) { return n; }\n'.replaceAll("\n", "\r\n"),
      "main.cpp": '#include "lib.hpp"\nint main() { return lib::good(1); }\n',
    });
    const source = createKitSource(cpp);
    expect(await target.build(odd)).toEqual({ exitCode: 0, output: "" });
    const good = await source.readSignature(odd, { file: "lib.cpp", symbol: "lib::good" });
    expect(await source.runCase(odd, good, { origin: "real", args: [int(1)] }, env)).toMatchObject({ kind: "return", value: int(2) });
    await expect(source.readSignature(odd, { file: "lib.hpp", symbol: "lib::lost" })).rejects.toThrow("no source file defines it");
    await expect(source.readSignature(odd, { file: "lib.cpp", symbol: "lib::gone" })).rejects.toThrow("REWA cannot call it: ");
    expect((await source.readSignature(odd, { file: "lib.hpp", symbol: "lib::Shut::fine" })).returns).toMatchObject({ t: "int" });
  }, 60_000);

  it("accepts using namespace std, and structs that hold their tag", async () => {
    const root = write(mkdtempSync(join(dir, "std-")), {
      "port.cpp": '#include <algorithm>\n#include <string>\n#include <variant>\n#include <vector>\nusing namespace std;\nstruct Circle { string kind = "circle"; double radius; };\nstruct Square { string kind = "square"; double side; };\nvoid rotate(vector<double>& xs) { rotate(xs.begin(), xs.begin() + 1, xs.end()); }\nvariant<Circle, Square> grow(const variant<Circle, Square>& s) { if (holds_alternative<Circle>(s)) return Square{.side = get<Circle>(s).radius}; return Circle{.radius = get<Square>(s).side}; }\n',
    });
    expect(await target.build(root)).toEqual({ exitCode: 0, output: "" });
    const shape: CanonicalType = { t: "union", of: [record({ kind: { t: "str", values: ["circle"] }, radius: NUM }), record({ kind: { t: "str", values: ["square"] }, side: NUM })] };
    const run = (symbol: string, type: CanonicalType, returns: CanonicalType, arg: Canonical) => target.runCase(root, { unit: { file: "a.ts", symbol }, params: [{ name: "x", type, mutable: true }], returns }, { origin: "generated", args: [arg] }, env);
    expect(await run("rotate", listOf(NUM), { t: "null" }, list([float(1), float(2)]))).toMatchObject({ kind: "return", mutated: [{ value: list([float(2), float(1)]) }] });
    expect(await run("grow", shape, shape, object([["kind", str("circle")], ["radius", float(2)]]))).toMatchObject({ value: object([["kind", str("square")], ["side", float(2)]]) });
  }, 60_000);

  it("compiles C as C and calls it", async () => {
    const root = write(mkdtempSync(join(dir, "c-")), {
      "point.h": "#include <math.h>\n#include <stddef.h>\ntypedef struct { double x; double y; } Point;\ndouble length(const Point *p);\nPoint scale(Point p, double by);\nvoid move(Point *p, int by);\nchar *twice(const char *s);\nint first(const char *s);\n",
      "point.c": '#include "point.h"\n#include <stdlib.h>\n#include <string.h>\ndouble length(const Point *p) { return sqrt(p->x * p->x + p->y * p->y); }\nPoint scale(Point p, double by) { Point class = { p.x * by, p.y * by }; return class; }\nvoid move(Point *p, int by) { p->x += by; }\nchar *twice(const char *s) { char *t = malloc(2 * strlen(s) + 1); strcpy(t, s); return strcat(t, s); }\nint first(const char *s) { return s[0]; }\n',
    });
    const source = createKitSource(cpp);
    const run = async (symbol: string, ...args: Canonical[]) => source.runCase(root, await source.readSignature(root, { file: "point.c", symbol }), { origin: "real", args }, env);
    const point = (x: number, y: number): Canonical => object([["x", float(x)], ["y", float(y)]]);
    expect(await run("length", point(3, 4))).toMatchObject({ value: float(5) });
    expect(await run("scale", point(3, 4), float(2))).toMatchObject({ value: point(6, 8) });
    expect(await run("move", point(3, 4), int(2))).toMatchObject({ value: nul, mutated: [{ position: 0, value: point(5, 4) }] });
    expect(await run("twice", str("ab"))).toMatchObject({ value: str("abab") });
    expect(await run("first", str("a"))).toMatchObject({ value: int(97) });
  }, 60_000);

  it("reads an original in C++: types, defaults and the values in its tests", async () => {
    const root = write(mkdtempSync(join(dir, "source-")), {
      "include/o/cut.hpp": "#pragma once\n#include <optional>\n#include <string>\n#include <vector>\nnamespace o {\nstd::string cut(const std::string& s, std::optional<unsigned char> n = std::nullopt);\nint third(const std::vector<int>& xs, int from = 0);\n}\n",
      "src/string.h": "#error not the header of the system\n",
      "src/cut.cpp": '#include <o/cut.hpp>\n#include <string.h>\n#include "util/plus.hpp"\nnamespace o {\nstd::string cut(const std::string& s, std::optional<unsigned char> n) { return s.substr(0, n.value_or(1)); }\nint third(const std::vector<int>& xs, int from) { return xs.at(from + plus); }\n}\n',
      "src/util/plus.hpp": "#pragma once\nconstexpr int plus = 2;\n",
      "tests/cut_test.cpp": '#include <o/cut.hpp>\nint main() { o::cut("abc", 2); o::cut("x", std::nullopt); o::third({1, 2, 3}, 0); o::third(std::vector<int>{4, 5, 6}, 0); }\n',
    });
    const source = createKitSource(cpp);
    expect(await source.discoverUnits(root)).toEqual([{ file: "src/cut.cpp", symbol: "o::cut" }, { file: "src/cut.cpp", symbol: "o::third" }]);
    const cut = await source.readSignature(root, { file: "src/cut.cpp", symbol: "o::cut" });
    expect(cut.params.map((p) => p.type)).toEqual([STR, { t: "union", of: [{ t: "int", range: { min: "0", max: "255" } }, { t: "null" }, { t: "undefined" }] }]);
    expect((await source.harvestRealInputs(root, cut)).cases.map((c) => c.args)).toEqual([[str("abc"), int(2)], [str("x"), nul]]);
    const third = await source.readSignature(root, { file: "src/cut.cpp", symbol: "o::third" });
    expect((await source.harvestRealInputs(root, third)).cases.map((c) => c.args)).toEqual([[list([int(1), int(2), int(3)]), int(0)], [list([int(4), int(5), int(6)]), int(0)]]);
    expect(await source.runCase(root, third, { origin: "real", args: [list([]), undef] }, env)).toMatchObject({ kind: "throw", error: { kind: "out_of_range" } });
  }, 60_000);
});
