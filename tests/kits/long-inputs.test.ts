// A port that answers every short input and hangs or crashes on a long one fails; right ports in three languages pass.
// An original that is slow itself is compared with what it answers quickly.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { goOnPath, pythonAvailable, rustLinks } from "../helpers/toolchains.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const work = mkdtempSync(join(tmpdir(), "rewa-long-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const put = (name: string, files: Record<string, string>): string => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, name, file)), { recursive: true });
    writeFileSync(join(work, name, file), text);
  }
  return join(work, name);
};

interface Gated {
  units: { api: string; verdict: string; cases: number; examples?: { call: string; original: string; port: string }[] }[];
  notChecked: unknown[];
}
const gate = (pair: string, repo: string, port: string): { text: string; result: Gated } => {
  const cwd = put(`cwd-${port.replace(/\W/g, "")}`, { "empty.txt": "" });
  const r = spawnSync(process.execPath, ["--import", TSX, join(ROOT, "src", "rewa-cli.ts"), "gate", "--pair", pair, "--repo", repo, "--port-dir", port, "--approve"], { cwd, encoding: "utf8" });
  return { text: r.stdout + r.stderr, result: JSON.parse(readFileSync(join(cwd, ".rewa", "last", "report.json"), "utf8")) as Gated };
};
const matching = (r: Gated): string[] => r.units.filter((u) => u.verdict === "parity").map((u) => u.api).sort();

const original = put("original", {
  "ranges.ts": `/** The comparators of a range in one form, or null. */
export function validRange(range: string): string | null {
  const parts = range.trim().split(/\\s+/);
  return parts.every((p) => /^[<>=^~]*\\d+(\\.\\d+){0,2}$/.test(p)) ? parts.join(" ") : null;
}
export function spaces(text: string): number {
  let n = 0;
  for (const c of text) if (c === " ") n++;
  return n;
}
export function turn(items: number[]): void {
  items.reverse();
}
`,
  "ranges.test.ts": `import { spaces, turn, validRange } from "./ranges";
test("ranges", () => {
  expect(validRange("^1.2.3 <2.0.0")).toBe("^1.2.3 <2.0.0");
  expect(spaces("a b")).toBe(1);
  turn([1, 2, 3]);
});
`,
});
const LAST = 'pub fn spaces(text: &str) -> f64 { text.chars().filter(|c| *c == \' \').count() as f64 }\npub fn turn(items: &mut Vec<f64>) { items.reverse(); }\n';
/** `fits`: how the port finds out that the characters `c` are one comparator. */
const rust = (fits: string): string => `fn space(c: char) -> bool { c.is_whitespace() && c != '\\u{85}' || c == '\\u{feff}' }
fn digits(c: &[char], from: usize) -> usize { c[from..].iter().take_while(|c| c.is_ascii_digit()).count() }
/// Whether a comparator goes from \`from\` to the end.
fn whole(c: &[char], from: usize) -> bool {
    let mut i = from + c[from..].iter().take_while(|c| "<>=^~".contains(**c)).count();
    for n in 0..3 {
        let many = digits(c, i);
        if many == 0 { return false; }
        i += many;
        if i == c.len() { return true; }
        if n == 2 || c[i] != '.' { return false; }
        i += 1;
    }
    false
}
pub fn valid_range(range: &str) -> Option<String> {
    let parts: Vec<&str> = range.trim_matches(space).split(space).filter(|p| !p.is_empty()).collect();
    if parts.is_empty() || !parts.iter().all(|p| { let c: Vec<char> = p.chars().collect(); ${fits} }) { return None; }
    Some(parts.join(" "))
}
${LAST}`;
const cargo = '[package]\nname = "ranges"\nversion = "0.1.0"\nedition = "2021"\n';

describe("long inputs", () => {
  it.runIf(rustLinks())("fails a Rust port that starts again at each place of the text, and says so with a call that can be made again", () => {
    const port = put("rust-hangs", { "Cargo.toml": cargo, "src/lib.rs": rust("(0..c.len()).filter(|from| whole(&c, *from)).min() == Some(0)") });
    const { text, result } = gate("typescript->rust", original, port);
    expect(matching(result)).toEqual(["spaces", "turn"]);
    const [example] = result.units.find((u) => u.api === "validRange")!.examples!;
    expect(example).toMatchObject({ call: 'validRange("0" repeated 100,000 times)', original: expect.stringMatching(/^answers in \d+(?:\.\d+)? s$/), port: expect.stringMatching(/^did not answer in \d+ s$/) });
    expect(text).toMatch(/validRange\("0" repeated 100,000 times\)\s+original answers in \S+ s,(?:\s|port)+did not answer in \d+ s/);
  }, 120_000);

  it.runIf(pythonAvailable())("fails a Python port that calls itself for every character", () => {
    const port = put("python-deep", { "ranges.py": PYTHON.replace('return text.count(" ")', 'return 0 if text == "" else (text[0] == " ") + spaces(text[1:])') });
    const { result } = gate("typescript->python", original, port);
    expect(matching(result)).toEqual(["turn", "validRange"]);
    expect(result.units.find((u) => u.api === "spaces")!.examples![0]).toMatchObject({ call: expect.stringMatching(/^spaces\(".+" repeated [\d,]+ times\)$/), original: expect.stringMatching(/^returns /), port: expect.stringMatching(/^throws RecursionError/) });
  }, 120_000);

  it.runIf(rustLinks())("passes a right Rust port", () => {
    const { result } = gate("typescript->rust", original, put("rust-right", { "Cargo.toml": cargo, "src/lib.rs": rust("whole(&c, 0)") }));
    expect([matching(result), result.notChecked]).toEqual([["spaces", "turn", "validRange"], []]);
  }, 120_000);

  it.runIf(pythonAvailable())("passes a right Python port", () => {
    const { result } = gate("typescript->python", original, put("python-right", { "ranges.py": PYTHON }));
    expect([matching(result), result.notChecked]).toEqual([["spaces", "turn", "validRange"], []]);
  }, 120_000);

  it.runIf(goOnPath())("passes a right Go port", () => {
    const { result } = gate("typescript->go", original, put("go-right", { "go.mod": "module ranges\n\ngo 1.22\n", "ranges.go": GO }));
    expect([matching(result), result.notChecked]).toEqual([["spaces", "turn", "validRange"], []]);
  }, 120_000);
});

it.runIf(rustLinks())("bounds the time for an original that counts up to its argument, and says that most inputs are left out", () => {
  const slow = put("slow", {
    "count.ts": `export function fib(n: number): number { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
export function rounds(n: number, step: number): number { let r = 0; for (let left = n; left > 0; left -= step) r++; return r; }
export function pairs(text: string): number { let n = 0; for (const a of text) for (const b of text) if (a === b) n++; return n; }
`,
    "count.test.ts": 'import { fib, rounds } from "./count";\ntest("count", () => { expect(fib(10)).toBe(55); expect(rounds(10, 3)).toBe(4); });\n',
  });
  // `pairs` counts each character once and squares the counts: the original is the slow one here, not the port.
  const port = (base: string): string => `pub fn fib(n: f64) -> f64 { if n < ${base} { n } else { fib(n - 1.0) + fib(n - 2.0) } }
pub fn rounds(n: f64, step: f64) -> f64 { let (mut r, mut left) = (0.0, n); while left > 0.0 { r += 1.0; left -= step; } r }
pub fn pairs(text: &str) -> f64 { let mut counts = std::collections::HashMap::new(); for c in text.chars() { *counts.entry(c).or_insert(0.0) += 1.0; } counts.values().fold(0.0, |acc, n| acc + n * n) }
`;
  const started = Date.now();
  const right = gate("typescript->rust", slow, put("slow-right", { "Cargo.toml": cargo, "src/lib.rs": port("2.0") }));
  expect(Date.now() - started).toBeLessThan(60_000);
  expect(matching(right.result)).toEqual(["fib", "pairs", "rounds"]);
  expect(right.text).toContain("! pairs: the original itself needs more than a second for long texts and lists, so REWA did not try them on the port");
  expect(right.result.units.find((u) => u.api === "fib")!.cases).toBeGreaterThan(100);
  expect(right.text).toMatch(/! rounds: \d+ of \d+ inputs are left out, because the original itself took too long for them or ran out of stack or memory\. Add calls that it answers quickly to its tests/);
  expect(matching(gate("typescript->rust", slow, put("slow-wrong", { "Cargo.toml": cargo, "src/lib.rs": port("1.0") })).result)).toEqual(["pairs", "rounds"]);
}, 180_000);

const PYTHON = `import re

SPACE = " \\t\\n\\r\\x0b\\x0c\\u00a0\\u1680\\u2000\\u2001\\u2002\\u2003\\u2004\\u2005\\u2006\\u2007\\u2008\\u2009\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"


def valid_range(text: str) -> str | None:
    parts = re.split(f"[{SPACE}]+", text.strip(SPACE))
    return " ".join(parts) if all(re.fullmatch(r"[<>=^~]*[0-9]+(\\.[0-9]+){0,2}", p) for p in parts) else None


def spaces(text: str) -> int:
    return text.count(" ")


def turn(items: list) -> None:
    items.reverse()
`;
const GO = `package ranges

import (
	"regexp"
	"slices"
	"strings"
)

var part = regexp.MustCompile(\`^[<>=^~]*[0-9]+(\\.[0-9]+){0,2}$\`)

func space(r rune) bool {
	return strings.ContainsRune(" \\t\\n\\r\\v\\f\\u00a0\\u1680\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff", r) || r >= 0x2000 && r <= 0x200a
}

func ValidRange(text string) *string {
	parts := strings.FieldsFunc(text, space)
	for _, p := range parts {
		if !part.MatchString(p) {
			return nil
		}
	}
	if len(parts) == 0 {
		return nil
	}
	all := strings.Join(parts, " ")
	return &all
}

func Spaces(text string) int { return strings.Count(text, " ") }

func Turn(items []float64) { slices.Reverse(items) }
`;
