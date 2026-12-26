// The Go language kit: what an original in Go may look like, and what its runner answers.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { go } from "../../src/adapters/lang/go-kit.js";
import { createKitSource } from "../../src/adapters/lang/kit.js";
import { bool, bytes, type Canonical, float, int, list, map, nul, object, set, str } from "../../src/engine/canonical.js";
import type { CanonicalType, ObservationView, UnitSignature } from "../../src/engine/types.js";

const { command, args } = go.toolchain().versionQuery;
const installed = spawnSync(command, args).status === 0;
const env = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const STR: CanonicalType = { t: "str" };
const INT64: CanonicalType = { t: "int", range: { min: "-9223372036854775808", max: "9223372036854775807" } };
const maybe = (of: CanonicalType): CanonicalType => ({ t: "union", of: [of, { t: "null" }] });
const day = (ms: string): Canonical => ({ t: "datetime", v: { ms } });

const ROOT = `// Package shop has "func Quoted() int" in a comment.
package shop

import (
	"cmp"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strconv"
	"strings"
	"time"
)

type Level string

const (
	Low  Level = "low"
	High Level = "high"
	Max        = 10
)

type Weekday int

const (
	Sunday Weekday = iota
	Monday
)

type base struct{ ID int64 }
type Point struct {
	base
	X, Y  float64
	Label string \`json:"label,omitempty"\`
	note  string
}
type Node struct{ Children []Node }
type Money struct{ cents int64 }

var ErrRange = errors.New("out of range")

type SyntaxError struct{ Line int }

func (e *SyntaxError) Error() string { return "bad line " + strconv.Itoa(e.Line) }

func Cut(s string, n *uint8) string {
	if n == nil {
		return s
	}
	return s[:*n]
}
func Find(m map[string]int, key string) (int, bool) { v, ok := m[key]; return v, ok }
func Around(s, sep string) (before, after string, found bool) { return strings.Cut(s, sep) }
func Sum(start int64, xs ...int64) int64 {
	for _, x := range xs {
		start += x
	}
	return start
}
func Reversed(b []byte) []byte { slices.Reverse(b); return b }
func Keys(m map[string]bool) map[string]struct{} {
	out := map[string]struct{}{}
	for k := range m {
		out[k] = struct{}{}
	}
	return out
}
func Double(n *int64) { *n *= 2 }
func Sort(xs []float64) { slices.Sort(xs); fmt.Println("sorted", len(xs)) }
func Later(t time.Time, days int) time.Time { return t.AddDate(0, 0, days) }
func Raise(l Level) Level { return map[Level]Level{Low: High}[l] }
func Next(d Weekday) Weekday { return (d + 1) % 7 }
func Move(p Point, by [2]float64) *Point { p.X += by[0]; p.Y += by[1]; return &p }
func Square(n *big.Int) *big.Int { return new(big.Int).Mul(n, n) }
func Largest[T cmp.Ordered](xs []T) (T, bool) {
	if len(xs) == 0 {
		var none T
		return none, false
	}
	return slices.Max(xs), true
}
func Unique[S ~[]E, E comparable](xs S) S { return slices.Compact(xs) }
func Fail(how int, xs []int) (int, error) {
	switch how {
	case 0:
		return 0, errors.New("plain")
	case 1:
		return 0, fmt.Errorf("number 7: %w", ErrRange)
	case 2:
		return 0, &SyntaxError{3}
	case 3:
		panic("stop")
	case 4:
		return xs[how], nil
	case 5:
		return strconv.Atoi("x")
	}
	return how, nil
}
func Apply(f func(int) int) int   { return f(1) }
func Depth(n Node) int            { return len(n.Children) }
func Cost(m Money) int64          { return m.cents }
func Biggest[T fmt.Stringer](x T) string { return x.String() }
func hidden() {}

type Counter struct{ n int }

func (c *Counter) Add(by int) int { c.n += by; return c.n }

type Stack struct{ items map[string]int }

func NewStack() *Stack                      { return &Stack{map[string]int{}} }
func (s Stack) Push(name string) int        { s.items[name]++; return len(s.items) }

type Cache struct{ size int }

func NewCache(size int) *Cache { return &Cache{size} }
func (c *Cache) Size() int     { return c.size }
`;

const TEST = `package shop

import "testing"

func to[T any](v T) *T { return &v }
func ptr[T any](v T) *T { return &v }

type cutTest struct {
	name string
	in   string // the text
	n    *uint8
	want string
}

func TestCut(t *testing.T) {
	tests := []cutTest{
		{"all, of it", "h{e}llo", nil, "h{e}llo"},
		{name: "two", in: "hello", n: ptr[uint8](2), want: "he"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Cut(tt.in, tt.n); got != tt.want {
				t.Error(got)
			}
		})
	}
	n := uint8(1)
	Cut("x", &n)
	Cut("computed"+"x", nil)
}

func TestFind(t *testing.T) {
	type args struct {
		m   map[string]int
		key string
	}
	for name, tt := range map[string]struct {
		args args
		want int
	}{
		"there": {args{map[string]int{"a": 1}, "a"}, 1},
		"empty": {args: args{key: "b"}},
	} {
		if got, _ := Find(tt.args.m, tt.args.key); got != tt.want {
			t.Error(name, got)
		}
	}
}

func TestOthers(t *testing.T) {
	Sum(1)
	Sum(1, 2, 3)
	Sum(1, []int64{4, 5}...)
	Move(Point{X: 1, Label: "a"}, [2]float64{1, 2})
	Reversed([]byte("ab"))
	Reversed([]byte{1, 'a'})
	for _, l := range []Level{"low", "high"} {
		Raise(l)
	}
	for in, want := range map[string]string{"a-b": "a"} {
		if got, _, _ := Around(in, "-"); got != want {
			t.Error(got)
		}
	}
}
`;

describe.skipIf(!installed)("Go kit", () => {
  let dir = "";
  const source = createKitSource(go);
  const signature = (symbol: string): Promise<UnitSignature> => source.readSignature(dir, { file: symbol.startsWith("text.") ? "text/text.go" : "shop.go", symbol });
  const call = async (symbol: string, args: Canonical[]): Promise<ObservationView> => (await source.runCases!(dir, await signature(symbol), [{ origin: "generated", args }], env))[0]!;
  const value = async (symbol: string, ...args: Canonical[]): Promise<Canonical | string> => {
    const o = await call(symbol, args);
    return o.kind === "return" ? o.value : o.kind === "throw" ? `${o.error.kind}: ${o.error.message}` : `missing: ${o.reason}`;
  };
  const harvested = async (symbol: string): Promise<Canonical[][]> => (await source.harvestRealInputs(dir, await signature(symbol))).cases.map((c) => c.args);

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "rewa-go-kit-test-"));
    const files = {
      "go.mod": "module example.com/shop\n\ngo 1.23\n",
      "shop.go": ROOT,
      "shop_test.go": TEST,
      "text/text.go": 'package text\n\nfunc Shout(s string) string { return s + "!" }\n',
      "internal/deep/deep.go": "package deep\n\nfunc Deep() int { return 1 }\n",
      "cmd/shop/main.go": "package main\n\nfunc Run() {}\nfunc main() {}\n",
      "other_plan9.go": "package shop\n\nfunc OnlyPlan9() {}\n",
    };
    for (const [name, code] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), code);
    }
    await source.discoverUnits(dir);
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("lists exported functions and methods of every package of the module", async () => {
    const units = await source.discoverUnits(dir);
    expect(units.map((u) => u.symbol)).toEqual([
      "Cut", "Find", "Around", "Sum", "Reversed", "Keys", "Double", "Sort", "Later", "Raise", "Next", "Move", "Square", "Largest", "Unique", "Fail",
      "Apply", "Depth", "Cost", "Biggest", "Counter.Add", "NewStack", "Stack.Push", "NewCache", "Cache.Size", "deep.Deep", "text.Shout",
    ]);
    expect(units.slice(-2)).toEqual([{ file: "internal/deep/deep.go", symbol: "deep.Deep" }, { file: "text/text.go", symbol: "text.Shout" }]);
  });

  it("says why a function cannot be called", async () => {
    await expect(signature("Apply")).rejects.toThrow("parameter f: the type func(int) int has no value form");
    await expect(signature("Depth")).rejects.toThrow("contains itself");
    await expect(signature("Cost")).rejects.toThrow("Money has no exported fields");
    await expect(signature("Biggest")).rejects.toThrow("REWA has no type for T fmt.Stringer");
    await expect(signature("Cache.Size")).rejects.toThrow("a Cache is made by NewCache, which takes arguments");
  });

  it("reads types: ranges, optional pointers, structs, constants, arrays and results", async () => {
    expect((await signature("Cut")).params).toEqual([{ name: "s", type: STR }, { name: "n", type: maybe({ t: "int", range: { min: "0", max: "255" } }) }]);
    expect((await signature("Find")).returns).toEqual(maybe(INT64));
    expect((await signature("Around")).returns).toEqual({ t: "list", of: { t: "union", of: [STR, { t: "bool" }] }, items: [STR, STR, { t: "bool" }] });
    expect((await signature("Sum")).params[1]).toEqual({ name: "xs", type: { t: "list", of: INT64 }, mutable: true });
    expect((await signature("Raise")).params[0]!.type).toEqual({ t: "str", values: ["low", "high"] });
    expect((await signature("Next")).params[0]!.type).toEqual({ ...INT64, values: ["0", "1"] });
    expect((await signature("Double")).params[0]).toEqual({ name: "n", type: maybe(INT64), mutable: true });
    const move = await signature("Move");
    expect(move.params[0]!.type).toMatchObject({ t: "map", object: true, fields: [{ name: "ID", type: INT64 }, { name: "X" }, { name: "Y" }, { name: "label", type: STR }] });
    expect(move.params[1]!.type).toEqual({ t: "list", of: { t: "float" }, items: [{ t: "float" }, { t: "float" }] });
  });

  it("returns values in the form of their type", async () => {
    expect(await value("Find", map([[str("a"), int(1)]]), str("a"))).toEqual(int(1));
    expect(await value("Find", map([]), str("a"))).toEqual(nul);
    expect(await value("Around", str("a-b"), str("-"))).toEqual(list([str("a"), str("b"), bool(true)]));
    expect(await value("Sum", int(1), list([int(2), int(3)]))).toEqual(int(6));
    expect(await value("Reversed", bytes(Uint8Array.from([1, 2])))).toEqual(bytes(Uint8Array.from([2, 1])));
    expect(await value("Keys", map([[str("a"), bool(true)]]))).toEqual(set([str("a")]));
    expect(await value("Later", day("0"), int(1))).toEqual(day("86400000"));
    expect(await value("Square", int(-5000000000))).toEqual(int(25000000000000000000n));
    expect(await value("Move", object([["ID", int(7)], ["X", float(1)], ["Y", float(0)], ["label", str("a")]]), list([float(1), float(2)]))).toEqual(object([["ID", int(7)], ["X", float(2)], ["Y", float(2)], ["label", str("a")]]));
    expect(await value("Largest", list([float(1.5), float(3)]))).toEqual(float(3));
    expect(await value("Unique", list([str("a"), str("a"), nul]))).toEqual(list([str("a"), nul]));
    expect(await value("text.Shout", str("a"))).toEqual(str("a!"));
    // Half of a character is no text.
    expect(await value("Cut", str("é"), int(1))).toEqual(bytes(Uint8Array.from([0xc3])));
  });

  it("reports what a call changed and printed", async () => {
    expect(await call("Sort", [list([float(2), float(1)])])).toMatchObject({ kind: "return", value: nul, stdout: "sorted 2\n", mutated: [{ position: 0, value: list([float(1), float(2)]) }] });
    expect(await call("Double", [int(4)])).toMatchObject({ mutated: [{ position: 0, value: int(8) }] });
  });

  it("names an error by its variable or type, and keeps a panic apart", async () => {
    const none = list([]);
    expect(await value("Fail", int(0), none)).toBe("Error: plain");
    expect(await value("Fail", int(1), none)).toBe("ErrRange: number 7: out of range");
    expect(await value("Fail", int(2), none)).toBe("SyntaxError: bad line 3");
    expect(await value("Fail", int(3), none)).toBe("panic: stop");
    expect(await value("Fail", int(4), none)).toBe("panic: runtime error: index out of range [4] with length 0");
    expect(await value("Fail", int(5), none)).toBe('NumError: strconv.Atoi: parsing "x": invalid syntax');
    expect(await value("Fail", int(9), none)).toEqual(int(9));
  });

  it("calls a method on a new value every time", async () => {
    const add = await signature("Counter.Add");
    const twice = await source.runCases!(dir, add, [{ origin: "generated", args: [int(2)] }, { origin: "generated", args: [int(2)] }], env);
    expect(twice).toMatchObject([{ value: int(2) }, { value: int(2) }]);
    expect(await value("Stack.Push", str("a"))).toEqual(int(1));
  });

  it("reads the inputs of tests: tables, literals of every kind, variadic calls", async () => {
    expect(await harvested("Cut")).toEqual([[str("h{e}llo"), nul], [str("hello"), int(2)], [str("x"), int(1)]]);
    expect(await harvested("Find")).toEqual([[map([[str("a"), int(1)]]), str("a")], [map([]), str("b")]]);
    expect(await harvested("Sum")).toEqual([[int(1), list([int(2), int(3)])], [int(1), list([int(4), int(5)])]]);
    expect(await harvested("Move")).toEqual([[object([["ID", int(0)], ["X", float(1)], ["Y", float(0)], ["label", str("a")]]), list([float(1), float(2)])]]);
    expect(await harvested("Reversed")).toEqual([[bytes(Uint8Array.from([97, 98]))], [bytes(Uint8Array.from([1, 97]))]]);
    expect(await harvested("Raise")).toEqual([[str("low")], [str("high")]]);
    expect(await harvested("Around")).toEqual([[str("a-b"), str("-")]]);
  });
});
