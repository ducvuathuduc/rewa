// Stack traces belong to the runtime, not to the program: no port in another
// language prints `at Module._compile (node:internal/…)`. The comparison keeps
// the error with its message and leaves the trace out, on both sides.

/** Where a frame stands: a path, an address or a place inside the runtime. */
const PLACE = String.raw`(?:file:|node:|https?:|data:|internal\/|[A-Za-z]:[\\/]|[\\/]|\[CWD\]|\[SANDBOX\]|\[PROJECT\]|<anonymous>|native\b|eval at )`;
const FRAME = new RegExp(
  [
    String.raw`^\s+at (?:async |new )*(?:[^\s(][^(]*\()?${PLACE}.*$`, // JavaScript
    String.raw`^\s+at new Promise \(<anonymous>\)$`,
    String.raw`^\s+at [\w$.<>/]+\((?:[\w$]+\.(?:java|kt|scala|groovy):\d+|Native Method|Unknown Source)\)$`, // Java and Kotlin
    String.raw`^\s+\.\.\. \d+ (?:more|common frames omitted)$`,
    String.raw`^\s{3}at [\w.<>\x60+[\],]+\(.*\)(?: in .*:line \d+)?$`, // .NET
    String.raw`^\s+from .+:\d+:in .*$`, // Ruby
    String.raw`^#\d+ .*(?:\(\d+\): .*|\{main\})$`, // PHP
    String.raw`^\s+\.\.\. \d+ lines matching cause stack trace \.\.\.$`,
    String.raw`^\(Use \x60node --trace-(?:uncaught|warnings|deprecation) .*\)$`,
    String.raw`^Node\.js v\d+\.\d+\.\d+$`,
  ].join("|"),
);
/** The line of a program that threw, as Node.js shows it above the error. */
const EXCERPT = new RegExp(String.raw`^${PLACE}.*:\d+$`);
/** An error with its properties, as Node.js prints one that has no trace. With a trace they stand behind its last frame. */
const WITH_PROPERTIES = /^(.*\b\w*Error\b.*?)\s\{$/;
const PROPERTY = /^\s+\[?['\w$]+\]?: /;
/** Python prints the error that was handled first, then this sentence, then the one that ended the program. */
const CHAINED = /^(?:During handling of the above exception, another exception occurred|The above exception was the direct cause of the following exception):$/;
const ERROR = /^[\w.]*(?:Error|Exception|Exit|Interrupt|Iteration)\b/;
const PYTHON = /^\s*Traceback \(most recent call last\):$/;
const GO = /^goroutine \d+ \[[^\]]*\]:$/;

/** `file.py:3890: FutureWarning: ...`: the place in the original's code, the kind and the words. */
const PYTHON_WARNING = /^(\S.*):\d+: (\w*Warning): (.*)$/;
/** Kinds that Python gives to itself. A program uses UserWarning or a kind of its own. */
const OF_PYTHON = /^(?:(?:Pending)?Deprecation|Future|Syntax|Runtime|Import|Unicode|Bytes|Resource|Encoding)Warning$/;
const LIBRARY = /[\\/](?:site-packages|dist-packages|lib[\\/]python[\d.]*|pythoncore-[^\\/]*[\\/]Lib)[\\/]/i;
/** `(node:1234) [DEP0040] DeprecationWarning: ...`: the number of the process, which changes each time, and the rest. */
const NODE_WARNING = /^\(node:\d+\) ((?:\[\w+\] )?(\w*Warning): .*)$/;
const OF_NODE = /^(?:Deprecation|Experimental|MaxListenersExceeded|Timeout(?:Overflow|Negative|NaN)|PromiseRejectionHandled)Warning$/;
/** Lines that stand behind such a warning. */
const WARNING_HINT = /^(?:\(Use \x60node --trace-(?:warnings|deprecation) .*\)|Timeout duration was set to 1\.|ResourceWarning: Enable tracemalloc to get the object allocation traceback)$/;

/**
 * What a program wrote to stderr, without the warnings that its runtime or a
 * library adds: no user calls them its behavior. A warning of the program
 * itself keeps its words and loses its place, as an error does.
 */
export function withoutWarnings(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let found = false;
  for (let at = 0; at < lines.length; at++) {
    const [line, end] = lines[at]!.endsWith("\r") ? [lines[at]!.slice(0, -1), "\r"] : [lines[at]!, ""];
    const [, place, kind, words] = PYTHON_WARNING.exec(line) ?? [];
    const [, own, type] = NODE_WARNING.exec(line) ?? [];
    if (place === undefined && own === undefined && !WARNING_HINT.test(line)) {
      out.push(lines[at]!);
      continue;
    }
    found = true;
    if (kind !== undefined && !OF_PYTHON.test(kind) && !LIBRARY.test(place!)) out.push(`${kind}: ${words}${end}`);
    if (type !== undefined && !OF_NODE.test(type)) out.push(`${own}${end}`);
    // Python shows the line of the code too, when it is in a file.
    if (place !== undefined && !/^(?:<.*>|sys)$/.test(place) && /^ {2}\S/.test(lines[at + 1] ?? "")) at++;
  }
  return found ? out.join("\n") : text;
}

/** What only one runtime writes, and the names of the programs that start it. */
const WRITTEN_BY: readonly (readonly [RegExp, RegExp])[] = [
  [/\bat [^\n"]{0,200}(?:\bnode:[\w/]+|\.[cm]?[jt]sx?):\d+:\d+\)?/, /^(?:node|deno|bun|tsx|npx|npm)$/],
  [/File \\?"[^"\n]{1,300}\.py\\?", line \d+/, /^(?:python|py|pypy)$/],
  [/[^\s"]{1,300}\.rb:\d+:in [^\n"]{1,80}/, /^ruby$/],
  [/#\d+ [^\n"]{1,300}\.php\(\d+\)/, /^php$/],
  [/\bat [\w$.<>/]+\(\w+\.(?:java|kt|scala):\d+\)/, /^javaw?$/],
];

/**
 * A frame of the original's runtime in a text of the port, which runs on
 * another one: somebody wrote an imitation. `original` and `port` are the
 * names of the programs that start them, such as `node` and `server`.
 */
export function borrowedFrame(text: string, original: string, port: string): string | undefined {
  const found = WRITTEN_BY.flatMap(([frame, program]) => (program.test(original) && !program.test(port) ? (frame.exec(text)?.[0] ?? []) : []))[0];
  return found === undefined || found.length <= 120 ? found : `${found.slice(0, 120)}...`;
}

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === "";

/** A text without the stack traces in it; the same text when it has none. */
export function withoutTraces(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let at = 0;
  /** Where the message of the last Python error begins in `out`. */
  let message: number | undefined;
  /** The line at `i` without the `\r` of Windows. */
  const line = (i: number): string => (lines[i] ?? "").replace(/\r$/, "");
  while (at < lines.length) {
    const l = line(at);
    if (CHAINED.test(l)) {
      while (isBlank(out.at(-1)) && out.length > 0) out.pop();
      // A port that prints the same words has no trace above them: its error is one of the last lines.
      const back = out.slice(-5).reverse().findIndex((x) => ERROR.test(x));
      out.length = message ?? Math.max(0, out.length - 1 - Math.max(0, back));
      at++;
      while (at < lines.length && isBlank(line(at))) at++;
      continue;
    }
    if (PYTHON.test(l)) {
      message = out.length;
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
    const [, error] = WITH_PROPERTIES.exec(l) ?? [];
    if (error !== undefined && PROPERTY.test(line(at + 1))) {
      let end = at + 1;
      while (end < lines.length && line(end) !== "}") end++;
      if (end < lines.length) {
        out.push(`${error}${lines[at]!.endsWith("\r") ? "\r" : ""}`);
        at = end + 1;
        continue;
      }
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
