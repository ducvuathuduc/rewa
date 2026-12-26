// Ways the gate once said something false about a port, or fell over while saying it.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";
import { goAvailable, pythonAvailable, rustLinks } from "../helpers/toolchains.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const work = mkdtempSync(join(tmpdir(), "rewa-right-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const put = (name: string, files: Record<string, string>): string => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(work, name, file)), { recursive: true });
    writeFileSync(join(work, name, file), text);
  }
  return join(work, name);
};

interface Answer {
  decision: string;
  units: { api: string; verdict: string; examples?: { call: string; original: string; port: string }[] }[];
}

const gate = (pair: string, repo: string, port: string): { status: number | null; answer: Answer; stderr: string } => {
  const r = spawnSync(process.execPath, ["--import", TSX, join(ROOT, "src", "rewa-cli.ts"), "gate", "--pair", pair, "--repo", repo, "--port-dir", port, "--approve", "--json"], { cwd: put("cwd", { "empty.txt": "" }), encoding: "utf8" });
  return { status: r.status, answer: JSON.parse(r.stdout || "{}") as Answer, stderr: r.stderr };
};

const FORMAT = `export interface Options { long?: boolean }
export function format(ms: number, options?: Options): string {
  return options?.long ? \`\${Math.round(ms / 1000)} seconds\` : \`\${Math.round(ms / 1000)}s\`;
}
export function rotate(items: number[]): void { if (items.length > 0) items.push(items.shift()!); }
export function bump(items: bigint[]): void { items.forEach((x, i) => { items[i] = x + 1n; }); }
`;

it.runIf(pythonAvailable())("passes a right port whose original leaves out an argument, moves NaN in a list, or changes a list of bigint", () => {
  const port = put("py", {
    "port.py": `import math
from dataclasses import dataclass


@dataclass
class Options:
    long: bool | None = None


def rounded(x: float) -> str:
    if math.isnan(x):
        return "NaN"
    if math.isinf(x):
        return "Infinity" if x > 0 else "-Infinity"
    r = math.floor(x)
    n = r + (1 if x - r >= 0.5 else 0)
    if abs(n) < 1e21:
        return str(n)
    m, e = repr(float(n)).split("e")
    return f"{m}e{e}"


def format(ms: float, options: Options | None = None) -> str:
    text = rounded(ms / 1000)
    return f"{text} seconds" if options is not None and options.long else f"{text}s"


def rotate(items: list[float]) -> None:
    if items:
        items.append(items.pop(0))


def bump(items: list[int]) -> None:
    for i, x in enumerate(items):
        items[i] = x + 1
`,
  });
  const r = gate("typescript->python", put("orig", { "index.ts": FORMAT }), port);
  expect(r.answer.units.flatMap((u) => u.examples ?? [])).toEqual([]);
  expect(r.answer.units.map((u) => [u.api, u.verdict]).sort()).toEqual([["bump", "parity"], ["format", "parity"], ["rotate", "parity"]]);
  expect(r.status).toBe(0);
}, 120_000);

const WORDS = `export interface Options { upper?: boolean; keep?: string[] }
export function label(text: string, options: Options = {}): string {
  const kept = (options.keep ?? []).includes(text) ? text : text.trim();
  return options.upper ? kept.toUpperCase() : kept;
}
export function first(text: string): string { return text.charAt(0); }
`;
const WORDS_TEST = 'import { first, label } from "../index.ts";\nlabel("a", {});\nlabel(" b ", { keep: [" b "] });\nlabel("c", { upper: true });\nfirst("\u{1f41b}bug");\nfirst("ab");\n';

it.runIf(rustLinks())("gives a plain Rust field false or empty for a property that was left out, and shows U+FFFD for half a surrogate pair", () => {
  const repo = put("words", { "index.ts": WORDS, "test/index.test.ts": WORDS_TEST });
  const crate = (first: string): Record<string, string> => ({
    "Cargo.toml": '[package]\nname = "words"\nversion = "0.1.0"\nedition = "2021"\n',
    "src/lib.rs": `pub struct Options { pub upper: bool, pub keep: Vec<String> }
fn space(c: char) -> bool { c.is_whitespace() && c != '\\u{85}' || c == '\\u{feff}' }
pub fn label(text: &str, options: &Options) -> String {
    let kept = if options.keep.iter().any(|k| k == text) { text } else { text.trim_matches(space) };
    if options.upper { kept.to_uppercase() } else { kept.to_string() }
}
pub fn first(text: &str) -> String { ${first} }
`,
  });
  const right = gate("typescript->rust", repo, put("words-rust", crate("String::from_utf16_lossy(&text.encode_utf16().take(1).collect::<Vec<u16>>())")));
  expect(right.answer.units.flatMap((u) => u.examples ?? [])).toEqual([]);
  expect(right.status).toBe(0);
  const wrong = gate("typescript->rust", repo, put("words-rust-wrong", crate("text.chars().take(1).collect()")));
  expect(wrong.answer.units.find((u) => u.api === "first")!.examples![0]).toMatchObject({ original: 'returns "\ufffd"' });
  expect(wrong.status).toBe(1);
}, 240_000);

it.runIf(goAvailable())("does not blame a Go port for how its own struct writes an argument it left alone", () => {
  const repo = put("words-pkg", { "package.json": JSON.stringify({ name: "words", version: "1.0.0", type: "module", exports: "./index.ts" }), "index.ts": WORDS, "test/index.test.ts": WORDS_TEST });
  const code = (extra: string): Record<string, string> => ({
    "go.mod": "module words\n\ngo 1.24\n",
    "words.go": `package words

import (
	"slices"
	"strings"
	"unicode/utf16"
)

type Options struct {
	Upper bool
	Keep  []string
}

func space(r rune) bool { return strings.ContainsRune("\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000\\u2001\\u2002\\u2003\\u2004\\u2005\\u2006\\u2007\\u2008\\u2009\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff", r) }

func Label(text string, options *Options) string {
	if options == nil {
		options = &Options{}
	}
	kept := text
	if !slices.Contains(options.Keep, text) {
		kept = strings.TrimFunc(text, space)
	}
	if options.Upper {
		kept = strings.ToUpper(strings.ReplaceAll(kept, "ß", "SS"))
	}${extra}
	return kept
}

func First(text string) string {
	units := utf16.Encode([]rune(text))
	if len(units) == 0 {
		return ""
	}
	return string(utf16.Decode(units[:1]))
}
`,
  });
  const right = gate("typescript->go", repo, put("words-go", code("")));
  expect(right.answer.units.flatMap((u) => u.examples ?? []).filter((e) => /leaves argument/.test(e.port))).toEqual([]);
  const wrong = gate("typescript->go", repo, put("words-go-wrong", code('\n\tif len(options.Keep) > 0 {\n\t\toptions.Keep[0] = ""\n\t}')));
  expect(wrong.answer.units.find((u) => u.api === "label")!.examples!.some((e) => /leaves argument 2/.test(e.port))).toBe(true);
  expect(wrong.status).toBe(1);
}, 240_000);

it.runIf(goAvailable())("shows the differing calls of a Go module that has no command", () => {
  const repo = put("pkg", {
    "package.json": JSON.stringify({ name: "half", version: "1.0.0", type: "module", exports: "./index.ts" }),
    "index.ts": "export function half(n: number): number { return Math.round(n / 2); }\n",
    "test/index.test.ts": 'import { half } from "../index.ts";\nhalf(3);\nhalf(-3);\nhalf(8);\n',
  });
  const port = put("go", { "go.mod": "module half\n\ngo 1.24\n", "half.go": 'package half\n\nimport "math"\n\nfunc Half(n float64) float64 { return math.Round(n / 2) }\n' });
  const r = gate("typescript->go", repo, port);
  expect(r.stderr).not.toMatch(/ENOENT/);
  expect(r.status).toBe(1);
  expect(r.answer.units[0]).toMatchObject({ api: "half", verdict: "failed" });
  expect(r.answer.units[0]!.examples![0]!.call).toMatch(/^half\(/);
}, 180_000);
