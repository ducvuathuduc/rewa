// What a runtime adds to an error is left out of the comparison, and the error itself never is.

import { describe, expect, it } from "vitest";
import { borrowedFrame, withoutTraces, withoutWarnings } from "../../src/rewa/app/traces.js";

describe("a stack trace", () => {
  it.each<[string, string, string]>([
    ["of a printed error in Node.js", "Loading x\nError: Unsupported source x\n    at C:\\shop\\load.js:66:13\n    at new Promise (<anonymous>)\n    at module.exports (C:\\shop\\run.js:28:10)\n    at Module._compile (node:internal/modules/cjs/loader:1781:14)\ndone\n", "Loading x\nError: Unsupported source x\ndone\n"],
    ["with the properties of the error", "Error: Cannot find module './a'\nRequire stack:\n- /shop/a.js\n- /shop/b.js\n    at Function._load (node:internal/modules/cjs/loader:1216:25)\n    at require (/shop/a.js:1:1) {\n  code: 'MODULE_NOT_FOUND',\n  requireStack: [\n    '/shop/a.js'\n  ]\n}\nbye\n", "Error: Cannot find module './a'\nbye\n"],
    ["with the properties behind a message that has no trace", "Error: ENOENT: no such file, open 'a.json' {\n  errno: -4058,\n  code: 'ENOENT'\n}\nnext\n", "Error: ENOENT: no such file, open 'a.json'\nnext\n"],
    ["of an error that nobody catches", "[CWD]/main.mjs:3\n  throw new RangeError('too many');\n        ^\n\nRangeError: too many\n    at file:///shop/main.mjs:3:9\n    at async run (node:internal/x:1:1)\n\nNode.js v22.23.5\n", "RangeError: too many\n"],
    ["of Python", 'start\nTraceback (most recent call last):\n  File "/shop/main.py", line 3, in <module>\n    run()\n    ~~~^^\n  File "/shop/main.py", line 2, in run\n    raise ValueError("bad")\nValueError: bad\n', "start\nValueError: bad\n"],
    ["of Python while it handled another error", 'Traceback (most recent call last):\n  File "/shop/a.py", line 3, in f\n    return d["q"]\nKeyError: \'q\'\n\nDuring handling of the above exception, another exception occurred:\n\nTraceback (most recent call last):\n  File "/shop/a.py", line 9, in <module>\n    raise ValueError("bad flag")\nValueError: bad flag\n', "ValueError: bad flag\n"],
    ["of a port that repeats the words of Python", "note\nKeyError: 'q'\n\nDuring handling of the above exception, another exception occurred:\n\nValueError: bad flag\n", "note\nValueError: bad flag\n"],
    ["of Java", 'Exception in thread "main" java.lang.IllegalArgumentException: bad\n\tat Shop.run(Shop.java:4)\n\tat java.base/java.lang.Thread.run(Thread.java:1583)\nCaused by: java.io.IOException: no\n\tat Shop.read(Shop.java:9)\n\t... 2 more\n', 'Exception in thread "main" java.lang.IllegalArgumentException: bad\nCaused by: java.io.IOException: no\n'],
    ["of .NET", "Unhandled exception. System.ArgumentException: bad\n   at Shop.Run(String[] args) in C:\\shop\\Shop.cs:line 4\n   at Shop.Main(String[] args)\n", "Unhandled exception. System.ArgumentException: bad\n"],
    ["of Go", "panic: bad\n\ngoroutine 1 [running]:\nmain.run(...)\n\t/shop/main.go:4\nmain.main()\n\t/shop/main.go:8 +0x1d\n", "panic: bad\n"],
    ["of Ruby", "shop.rb:2:in 'run': bad (ArgumentError)\n\tfrom shop.rb:5:in '<main>'\n", "shop.rb:2:in 'run': bad (ArgumentError)\n"],
  ])("%s goes, the error stays", (_, text, left) => {
    expect(withoutTraces(text)).toBe(left);
    expect(withoutTraces(text.replaceAll("\n", "\r\n"))).toBe(left.replaceAll("\n", "\r\n"));
  });

  it.each(["", "one\n\n\ntwo\n", "if (Error) {\n  stop();\n}\n", "    at 5:30 pm\n", "Meet me\n  at the station (platform 3)\n", "- a\n- b\n", "/usr/bin:3\nnext\n", "  from here to there\n", "#1 best seller\n"])("is not seen in %j", (text) => {
    expect(withoutTraces(text)).toBe(text);
  });
});

describe("a warning of a runtime", () => {
  it.each<[string, string, string]>([
    ["of Python, with the source line", "one\n/shop/lib/re2.py:3890: FutureWarning: Possible nested set at position 1\n  self.re = re.compile(text)\ntwo\n", "one\ntwo\n"],
    ["of Python, on Windows and in a script without an ending", "C:\\My shop\\bin\\tool:12: DeprecationWarning: old\n  import imp\n", ""],
    ["of Python for a program that is no file", "<string>:1: SyntaxWarning: invalid escape sequence\n  two\n", "  two\n"],
    ["of Python for a file that was left open", "/shop/a.py:4: ResourceWarning: unclosed file <_io.TextIOWrapper name='a'>\n  read()\nResourceWarning: Enable tracemalloc to get the object allocation traceback\nend\n", "end\n"],
    ["of a Python library", "/usr/lib/python3/site-packages/requests/__init__.py:109: RequestsDependencyWarning: urllib3 does not match\n  warnings.warn(\nend\n", "end\n"],
    ["of Node.js, with its hint", "a\n(node:1234) [DEP0040] DeprecationWarning: The `punycode` module is deprecated.\n(Use `node --trace-deprecation ...` to show where the warning was created)\nb\n", "a\nb\n"],
    ["of Node.js without a code", "(node:77) ExperimentalWarning: SQLite is an experimental feature\nb\n", "b\n"],
    ["of Node.js with a second line", "(node:77) TimeoutOverflowWarning: 8589934592 does not fit into a 32-bit signed integer.\nTimeout duration was set to 1.\nb\n", "b\n"],
  ])("%s goes", (_, text, left) => {
    expect(withoutWarnings(text)).toBe(left);
    expect(withoutWarnings(text.replaceAll("\n", "\r\n"))).toBe(left.replaceAll("\n", "\r\n"));
  });

  it.each<[string, string, string]>([
    ["in Python", "/shop/a.py:3: UserWarning: the option --old goes away\n  warnings.warn(text)\nend\n", "UserWarning: the option --old goes away\nend\n"],
    ["in Node.js", "(node:22000) [SHOP1] ShopWarning: no file was found\n(Use `node --trace-warnings ...` to show where the warning was created)\nend\n", "[SHOP1] ShopWarning: no file was found\nend\n"],
  ])("that the program itself gives %s keeps its words, and loses its place", (_, text, left) => {
    expect(withoutWarnings(text)).toBe(left);
    expect(withoutWarnings(left)).toBe(left);
  });

  it.each(["", "Warning: no file was found\n", "tool: DeprecationWarning: --old goes away\n", "a.py: 3 warnings\n  in one file\n", "DeprecationWarning: old\n  more\n", "a.py:3: error: FutureWarning: is no type\n", "(node) warning: old\n"])("in another form stays: %j", (text) => {
    expect(withoutWarnings(text)).toBe(text);
  });
});

describe("a frame of the original's runtime in the output of a port", () => {
  const frame = "    at Object.<anonymous> (/shop/a.js:1:2)";
  it.each<[string, string, string, string, string | undefined]>([
    ["from a Rust program", `Error: x\n${frame}\n`, "node", "server", "at Object.<anonymous> (/shop/a.js:1:2)"],
    ["inside of JSON", '{"stack":"Error\\n    at Module._compile (node:internal/modules/cjs/loader:1781:14)"}', "node", "server", "at Module._compile (node:internal/modules/cjs/loader:1781:14)"],
    ["of Python", '  File "/shop/main.py", line 3, in <module>\n', "python", "main", 'File "/shop/main.py", line 3'],
    ["from a port that runs on the same one", frame, "node", "node", undefined],
    ["of another runtime than the original's", frame, "python", "server", undefined],
    ["that is only a sentence", "Meet me at the station (platform 3), at 5:30:10\n", "node", "server", undefined],
  ])("%s", (_, text, original, port, found) => {
    expect(borrowedFrame(text, original, port)).toBe(found);
  });
});
