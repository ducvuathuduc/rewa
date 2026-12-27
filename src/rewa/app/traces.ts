// Stack traces belong to the runtime, not to the program: no port in another
// language prints `at Module._compile (node:internal/…)`. The comparison keeps
// the error with its message and leaves the trace out, on both sides.

/** Where a frame stands: a path, an address or a place inside the runtime. */
const PLACE = String.raw`(?:file:|node:|https?:|data:|internal\/|[A-Za-z]:[\\/]|[\\/]|\[CWD\]|\[SANDBOX\]|<anonymous>|native\b|eval at )`;
const FRAME = new RegExp(
  [
    String.raw`^\s+at (?:async |new )*(?:[^\s(][^(]*\()?${PLACE}.*$`, // JavaScript
    String.raw`^\s+at new Promise \(<anonymous>\)$`,
    String.raw`^\s+at [\w$.<>/]+\((?:[\w$]+\.(?:java|kt|scala|groovy):\d+|Native Method|Unknown Source)\)$`, // Java and Kotlin
    String.raw`^\s+\.\.\. \d+ (?:more|common frames omitted)$`,
    String.raw`^\s{3}at [\w.<>\x60+[\],]+\(.*\)(?: in .*:line \d+)?$`, // .NET
    String.raw`^\s+from .+:\d+:in .*$`, // Ruby
    String.raw`^#\d+ .*(?:\(\d+\): .*|\{main\})$`, // PHP
    String.raw`^Node\.js v\d+\.\d+\.\d+$`,
  ].join("|"),
);
/** The line of a program that threw, as Node.js shows it above the error. */
const EXCERPT = new RegExp(String.raw`^${PLACE}.*:\d+$`);
const PYTHON = /^\s*Traceback \(most recent call last\):$/;
const GO = /^goroutine \d+ \[[^\]]*\]:$/;

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === "";

/** A text without the stack traces in it; the same text when it has none. */
export function withoutTraces(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let at = 0;
  /** The line at `i` without the `\r` of Windows. */
  const line = (i: number): string => (lines[i] ?? "").replace(/\r$/, "");
  while (at < lines.length) {
    const l = line(at);
    if (PYTHON.test(l)) {
      at++;
      while (at < lines.length && /^\s+\S/.test(line(at))) at++;
      continue;
    }
    if (GO.test(l)) {
      at++;
      while (at < lines.length && !isBlank(line(at))) at++;
      continue;
    }
    if (EXCERPT.test(l)) {
      const caret = [2, 3, 4, 5].find((n) => /^\s*\^+\s*$/.test(line(at + n)));
      if (caret !== undefined) {
        at += caret + (isBlank(line(at + caret + 1)) ? 2 : 1);
        continue;
      }
    }
    if (l === "Require stack:") {
      at++;
      while (/^- /.test(line(at))) at++;
      continue;
    }
    if (FRAME.test(l)) {
      at++;
      // An error with more properties goes on after its last frame: `{ code: 'ENOENT', … }`.
      if (/\{$/.test(l)) {
        while (at < lines.length && line(at) !== "}") at++;
        at++;
      }
      continue;
    }
    out.push(lines[at]!);
    at++;
  }
  if (out.length === lines.length) return text;
  // The empty line that stood in front of a trace went with it.
  while (out.length > 1 && isBlank(out.at(-1)) && isBlank(out.at(-2))) out.splice(-2, 1);
  return out.join("\n");
}
