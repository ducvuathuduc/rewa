// What a function uses besides its own text (src/adapters/lang/near.ts).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NearReader, nearText, saidOf } from "../../src/adapters/lang/near.js";

const samples: [string, string][] = [
["parse_duration", `import re
LIMIT = 300
UNITS = {
    "h": 3600,
    "m": 60,
}
PATTERN = re.compile(r"^(\\d+)([hms])$")

def other():
    LIMIT = 7
    return "unrelated"

def _unit(u):
    return UNITS.get(u, 1)

def parse_duration(text):
    m = PATTERN.match(text)
    if not m or int(m.group(1)) > LIMIT:
        return None
    return int(m.group(1)) * _unit(m.group(2))
`],
["Orders.next", `package shop;
public final class Orders {
    private static final int MAX = 25;
    private static final Pattern CODE = Pattern.compile("^[A-Z]{3}-\\\\d{4}$");
    private static final Map<String, Integer> RATES = Map.of("US", 7, "VN", 10);
    static String unrelated() { return "nope"; }
    static int rate(String c) { return RATES.getOrDefault(c, 0); }
    public static int next(String country, int age) {
        if (age > MAX && CODE.matcher(country).matches()) return rate(country);
        return 'x' == country.charAt(0) ? 1 : 0;
    }
}
`],
["Counter.Add", `package shop

const limit = 12

var re = regexp.MustCompile(\`^#?([a-f]{3})$\`)

type Counter struct {
	n int
}

func helper(s string) bool { return s == "deep" }

func (c *Counter) Add(k int) (int, error) {
	if k > limit || helper("x") {
		return 0, errors.New("too many")
	}
	return c.n, nil
}
func Other() string { return "other" }
`],
["slug", `const SEP = "-";
export const MAX_LEN = 80;
const clean = (s: string) => s.replace(/[^a-z0-9]+/g, SEP);
export function slug(text: string, sep = SEP): string {
  return clean(text.toLowerCase()).slice(0, MAX_LEN);
}
export function nope() { return "nope" + 99; }
`],
["next_status", `module Shop
  STATES = %w[open paid].freeze
  NAMES = { "open" => "paid" }
  def self.next_status(status)
    return nil unless status =~ /\\A[a-z]+\\z/
    NAMES[status]
  end
  def self.other
    "other"
  end
end
`],
["money", `<?php
namespace Acme;
const RATE = 1.21;
function helper(string $x): string { return preg_replace('/[^0-9]+/i', '', $x); }
function money(float $v, string $cur = 'EUR'): string {
    if ($v > 1000) return helper('big');
    return number_format($v * RATE, 2) . $cur;
}
`],
];

const SAID: Record<string, { has: string[]; not: string[] }> = {
  parse_duration: { has: ["h", "m", "300", "3600", "60", "^(\\d+)([hms])$"], not: ["unrelated", "7"] },
  "Orders.next": { has: ["US", "VN", "25", "7", "10", "x", "^[A-Z]{3}-\\d{4}$"], not: ["nope"] },
  "Counter.Add": { has: ["deep", "too many", "12"], not: ["other", "^#?([a-f]{3})$"] },
  slug: { has: ["-", "80", "[^a-z0-9]+"], not: ["nope", "99"] },
  next_status: { has: ["open", "paid", "\\A[a-z]+\\z"], not: ["other"] },
  money: { has: ["EUR", "big", "1.21", "1000", "[^0-9]+"], not: [] },
};

const dir = mkdtempSync(join(tmpdir(), "rewa-near-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("what a function says", () => {
  it.each(samples)("%s: its constants, tables, patterns and helpers, and nothing of its neighbours", (symbol, code) => {
    const said = saidOf(nearText(code, symbol))!;
    const all = [...said.strings, ...said.numbers, ...said.patterns];
    expect(all).toEqual(expect.arrayContaining(SAID[symbol]!.has));
    for (const n of SAID[symbol]!.not) expect(all).not.toContain(n);
  });

  it("follows a constant and a helper into another file of the program", () => {
    mkdirSync(join(dir, "shop"));
    writeFileSync(join(dir, "shop", "rates.py"), 'LIMIT = 50\nOTHER = "unused"\n\ndef band(n):\n    return "large" if n > 900 else "small"\n');
    const code = 'from .rates import LIMIT, band\nfrom . import rates\n\ndef quote(n):\n    if n >= LIMIT:\n        return rates.band(n)\n    return "none"\n';
    writeFileSync(join(dir, "shop", "quote.py"), code);
    const said = new NearReader().read(dir, "shop/quote.py", code, "quote")!;
    expect(said.numbers).toEqual(expect.arrayContaining(["50", "900"]));
    expect(said.strings).toEqual(expect.arrayContaining(["large", "small", "none"]));
    expect(said.strings).not.toContain("unused");
  });

  it("knows a function whose last digits no standard fixes", () => {
    const approximate = (text: string) => saidOf(text)?.approximate === true;
    for (const yes of ["return p * (1 + r) ** n", "20 * Math.log10(x)", "math.sin(a)", "x.powi(2)", "std::log(x)", "pow($a, 2)"]) expect(approximate(yes), yes).toBe(true);
    for (const no of ['console.log("x")', "/** a comment */ a * b", "def f(**options): return 1", "logger.log(a)", "a * b + 1"]) expect(approximate(no), no).toBe(false);
  });
});
