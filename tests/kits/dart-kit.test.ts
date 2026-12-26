// The Dart language kit: what an original and a port in Dart may look like, and what the runner answers.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dart } from "../../src/adapters/lang/dart-kit.js";
import { createKitSource, createKitTarget } from "../../src/adapters/lang/kit.js";
import { bool, bytes, type Canonical, float, int, list, map, nul, object, set, str, undef } from "../../src/engine/canonical.js";
import type { CanonicalType, ObservationView, ParamSignature, UnitSignature } from "../../src/engine/types.js";

const { command, args } = dart.toolchain().versionQuery;
const installed = spawnSync(command, args).status === 0;
const env = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const STR: CanonicalType = { t: "str" };
const NUM: CanonicalType = { t: "float" };
const INT: CanonicalType = { t: "int", range: { min: "-9223372036854775808", max: "9223372036854775807" } };
const maybe = (of: CanonicalType): CanonicalType => ({ t: "union", of: [of, { t: "null" }] });
const listOf = (of: CanonicalType): CanonicalType => ({ t: "list", of });
const day = (ms: string): Canonical => ({ t: "datetime", v: { ms } });

const LIB = `import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

part 'src/more.dart';

enum Order { ascending, descending }

abstract class Shape {
  final String? label;
  const Shape({this.label});
}

class Square extends Shape {
  final double side;
  final List<int>? tags;
  const Square(this.side, {super.label, this.tags = const []});
}

class Opaque {
  final int _secret;
  Opaque(this._secret);
}

class Node {
  final List<Node> children;
  Node(this.children);
}

typedef Span = ({int start, int? end});

class NameError implements Exception {
  final String message;
  NameError(this.message);
}

String cut(String s, [int? n, String tail = '']) => (n == null ? s : s.substring(0, n)) + tail;
String join(List<String?> parts, {required String sep, bool upper = false}) => upper ? parts.join(sep).toUpperCase() : parts.join(sep);
List<double> sorted(List<double> xs, Order order) => order == Order.ascending ? (xs..sort()) : (xs..sort((a, b) => b.compareTo(a)));
Order flip(Order o) => Order.values[1 - o.index];
Square grow(Square s, num by) => Square(s.side * by, label: s.label, tags: [...?s.tags, 1]);
Span widen(Span s) => (start: s.start - 1, end: s.end);
(double, String) swap((String, double) p) => (p.$2, p.$1);
Set<String> keys(Map<String, List<int>> m) => m.keys.toSet();
Iterable<int> evens(int n) sync* { for (var i = 0; i < n; i += 2) yield i; }
BigInt square(BigInt n) => n * n;
DateTime later(DateTime t, int days) => t.add(Duration(days: days));
Uint8List reversed(Uint8List b) => Uint8List.fromList(b.reversed.toList());
Future<int> soon(int n) async { await Future<void>.delayed(Duration.zero); print('soon'); stdout.write('er'); return n + 1; }
Object? echo(Object? x) => x;
T firstOf<T>(List<T> xs) => xs.first;
int fail(int how) => switch (how) {
  0 => throw Exception('plain'),
  1 => throw ArgumentError('bad'),
  2 => throw NameError('mine'),
  3 => throw StateError('closed'),
  4 => <int>[][how],
  5 => 1 ~/ (how - 5),
  6 => throw 'text',
  _ => how,
};
int apply(int Function(int) f) => f(1);
int depth(Node n) => n.children.length;
int secret(Opaque o) => o._secret;
String _hidden() => '';
int get answer => 42;

extension Loud on String {
  String loud(int times) => toUpperCase() * times;
}

class Counter {
  int _n = 0;
  int add([int by = 1]) => _n += by;
  static int twice(int x) => x * 2;
}

class Groups<K, V> {
  int size(Map<K, List<V>>? groups, {Set<K> only = const {}}) => (groups ?? {}).length + only.length;
}

abstract class Measure<E> {
  int of(E e);
}

class Length implements Measure<String> {
  int of(String e) => e.length;
}

class Named {
  final String name;
  Named(this.name);
  String greet() => 'hi $name';
}
`;

const TEST = `import 'package:shop/shop.dart';

void main() {
  test('shop', () {
    expect(cut('hello', 2), 'he');
    expect(cut("it's"), "it's");
    expect(join(['a', null], sep: '-'), 'a-null');
    expect(keys({'a': [1]}), {'a'});
  });
}
`;

describe.skipIf(!installed)("Dart kit", () => {
  let dir = "";
  const source = createKitSource(dart);
  const target = createKitTarget(dart);
  const write = (root: string, files: Record<string, string>): string => {
    for (const [name, code] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), code);
    }
    return root;
  };
  const signature = (symbol: string, file = "lib/shop.dart"): Promise<UnitSignature> => source.readSignature(dir, { file, symbol });
  const call = async (symbol: string, args: Canonical[]): Promise<ObservationView> => (await source.runCases!(dir, await signature(symbol), [{ origin: "generated", args }], env))[0]!;
  const shown = (o: ObservationView): Canonical | string => (o.kind === "return" ? o.value : o.kind === "throw" ? `${o.error.kind}: ${o.error.message}` : `missing: ${o.reason}`);
  const value = async (symbol: string, ...args: Canonical[]): Promise<Canonical | string> => shown(await call(symbol, args));

  beforeAll(async () => {
    dir = write(mkdtempSync(join(tmpdir(), "rewa-dart-kit-test-")), {
      "pubspec.yaml": "name: shop\nenvironment:\n  sdk: ^3.4.0\n",
      "lib/shop.dart": LIB,
      "lib/src/more.dart": "part of '../shop.dart';\n\nString shout(String s) => '$s!';\n",
      "lib/src/other.dart": "import 'package:shop/shop.dart';\n\nOrder flip(Order o) => Order.ascending;\n",
      "lib/src/browser.dart": "import 'dart:js_interop';\n\nint width() => 1;\n",
      "bin/main.dart": "void main() {}\n",
      "test/shop_test.dart": TEST,
    });
    await source.discoverUnits(dir);
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("lists the public functions of every library that runs outside a browser", async () => {
    expect((await source.discoverUnits(dir)).map((u) => u.symbol)).toEqual([
      "shout", "cut", "join", "sorted", "flip", "grow", "widen", "swap", "keys", "evens", "square", "later", "reversed", "soon", "echo", "firstOf", "fail",
      "apply", "depth", "secret", "Loud.loud", "Counter.add", "Counter.twice", "Groups.size", "Length.of", "other.flip",
    ].sort((a, b) => (a === "shout" ? -1 : b === "shout" ? 1 : 0)));
  });

  it("says why a function cannot be called", async () => {
    await expect(signature("apply")).rejects.toThrow("parameter f: a function has no value form");
    await expect(signature("depth")).rejects.toThrow("contains itself");
    await expect(signature("secret")).rejects.toThrow("Opaque has no public fields");
    await expect(signature("Loud.loud")).rejects.toThrow("REWA cannot call a method of an extension");
  });

  it("reads types: null safety, defaults, enums, classes and records", async () => {
    expect((await signature("cut")).params).toEqual([{ name: "s", type: STR }, { name: "n", type: maybe(INT) }, { name: "tail", type: maybe(STR) }]);
    expect((await signature("join")).params).toEqual([{ name: "parts", type: listOf(maybe(STR)), mutable: true }, { name: "sep", type: STR }, { name: "upper", type: maybe({ t: "bool" }) }]);
    expect((await signature("flip")).returns).toEqual({ t: "str", values: ["ascending", "descending"] });
    expect((await signature("grow")).params[0]!.type).toMatchObject({ t: "map", object: true, fields: [{ name: "label", type: maybe(STR) }, { name: "side", type: NUM }, { name: "tags", type: maybe(listOf(INT)) }] });
    expect((await signature("widen")).returns).toMatchObject({ t: "map", object: true, fields: [{ name: "end", type: maybe(INT) }, { name: "start", type: INT }] });
    expect((await signature("swap")).params[0]!.type).toEqual({ t: "list", of: { t: "union", of: [STR, NUM] }, items: [STR, NUM], });
    expect((await signature("soon")).returns).toEqual(INT);
    expect((await signature("Length.of")).params).toEqual([{ name: "e", type: STR }]);
    expect((await signature("Groups.size")).params.map((p) => p.type)).toMatchObject([{ t: "union", of: [{ t: "map", value: { t: "list" } }, { t: "null" }] }, { t: "union", of: [{ t: "set" }, { t: "null" }] }]);
  });

  it("builds arguments and writes results of every kind", async () => {
    expect(await value("cut", str("hello"), int(2), nul)).toEqual(str("he"));
    expect(await value("cut", str("hello"), nul, str("!"))).toEqual(str("hello!"));
    expect(await value("join", list([str("a"), nul]), str("-"), bool(true))).toEqual(str("A-NULL"));
    expect(await value("sorted", list([float(1), float(2)]), str("descending"))).toEqual(list([float(2), float(1)]));
    expect(await value("flip", str("ascending"))).toMatchObject(str("descending"));
    expect(await value("grow", object([["side", float(2)], ["tags", list([int(3)])]]), float(1.5))).toEqual(object([["label", nul], ["side", float(3)], ["tags", list([int(3), int(1)])]]));
    expect(await value("widen", object([["start", int(1)], ["end", nul]]))).toEqual(object([["end", nul], ["start", int(0)]]));
    expect(await value("swap", list([str("a"), float(1)]))).toEqual(list([float(1), str("a")]));
    expect(await value("keys", map([[str("a"), list([int(1)])]]))).toEqual(set([str("a")]));
    expect(await value("evens", int(5))).toEqual(list([int(0), int(2), int(4)]));
    expect(await value("square", int(10n ** 20n))).toEqual(int(10n ** 40n));
    expect(await value("later", day("0"), int(1))).toEqual(day("86400000"));
    expect(await value("reversed", bytes(Uint8Array.from([1, 255])))).toEqual(bytes(Uint8Array.from([255, 1])));
    expect(await value("echo", list([int(1), str("a")]))).toEqual(list([int(1), str("a")]));
    expect(await value("echo", float(-0))).toEqual(float(-0));
    expect(await value("firstOf", list([str("a")]))).toEqual(str("a"));
    expect(await value("Counter.twice", int(4))).toEqual(int(8));
    expect(await value("Counter.add", int(4))).toEqual(int(4));
    expect(await value("Groups.size", map([[str("a"), list([int(1)])]]), set([int(1), int(2)]))).toEqual(int(3));
    expect(await value("Groups.size", nul, nul)).toEqual(int(0));
    expect(await value("cut", str("a"), float(1.5), nul)).toBe("missing: input cannot be built: the number 1.5 does not fit int");
  });

  it("waits for a Future and keeps what was printed and changed", async () => {
    expect(await call("soon", [int(1)])).toMatchObject({ kind: "return", value: int(2), stdout: "soon\ner" });
    expect(await call("sorted", [list([float(2), float(1)]), str("ascending")])).toMatchObject({ mutated: [{ position: 0, value: list([float(1), float(2)]) }] });
  });

  it("reads the name and message of an error", async () => {
    expect(await value("fail", int(0))).toBe("Exception: plain");
    expect(await value("fail", int(1))).toBe("ArgumentError: bad");
    expect(await value("fail", int(2))).toBe("NameError: mine");
    expect(await value("fail", int(3))).toBe("StateError: closed");
    expect(await value("fail", int(4))).toMatch(/^RangeError: /);
    expect(await value("fail", int(5))).toMatch(/^IntegerDivisionByZeroException: /);
    expect(await value("fail", int(6))).toBe("Exception: text");
    expect(await value("fail", int(7))).toEqual(int(7));
  });

  it("reads the inputs of tests", async () => {
    const harvested = async (symbol: string): Promise<Canonical[][]> => (await source.harvestRealInputs(dir, await signature(symbol))).cases.map((c) => c.args);
    expect(await harvested("keys")).toEqual([[map([[str("a"), list([int(1)])]])]]);
    expect(await harvested("cut")).toEqual([[str("hello"), int(2), nul], [str("it's"), nul, nul]]);
    expect(await harvested("join")).toEqual([[list([str("a"), nul]), str("-"), nul]]);
  });

  it("takes a port as loose files, with the names of the original", async () => {
    const port = write(mkdtempSync(join(dir, "port-")), { "port.dart": "class Line {\n  final double unitPrice;\n  final String? note;\n  Line(this.unitPrice, [this.note]);\n}\n\ndouble totalPrice(List<Line> lines, [double rate = 1]) => lines.fold(0.0, (s, l) => s + l.unitPrice * rate);\nLine first(List<Line> lines) => lines[0];\n" });
    expect(await target.build(port)).toEqual({ exitCode: 0, output: "" });
    const line: CanonicalType = { t: "map", key: STR, value: NUM, object: true, fields: [{ name: "unit_price", type: NUM }, { name: "note", type: STR, optional: true }] };
    const run = async (symbol: string, types: CanonicalType[], returns: CanonicalType, args: Canonical[]): Promise<Canonical | string> =>
      shown((await target.runCases!(port, { unit: { file: "a.py", symbol }, params: types.map((type, i): ParamSignature => ({ name: `p${i}`, type })), returns }, [{ origin: "generated", args }], env))[0]!);
    const lines = list([object([["unit_price", int(2)]])]);
    expect(await run("total_price", [listOf(line), maybe(NUM)], NUM, [lines, undef])).toEqual(float(2));
    expect(await run("total_price", [listOf(line), maybe(NUM)], NUM, [lines, float(0.5)])).toEqual(float(1));
    expect(await run("first", [listOf(line)], line, [lines])).toEqual(object([["unit_price", float(2)]]));
    expect(await run("missing", [], NUM, [])).toContain("the Dart port has no public function for missing");
  });

  it("gives the compiler's own words for a port that does not compile", async () => {
    const built = await target.build(write(mkdtempSync(join(dir, "broken-")), { "port.dart": "int f(String s) => s;\n" }));
    expect(built.exitCode).not.toBe(0);
    expect(built.output).toMatch(/port\.dart:1:20: Error: A value of type 'String' can't be returned from a function with return type 'int'/);
  });
});
