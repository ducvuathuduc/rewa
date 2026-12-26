// Go as the original (see kit.ts). As a port Go has an adapter of its own,
// go.ts; both build the same runner, harness/go/runner/main.go.tmpl. Here
// harness/go/scan reads what the module exports, and list.go.tmpl tells the
// types.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { goBin } from "../../config.js";
import { goToolchain, maxGoVersion, renderRunnerTemplate, writeRunnerModule } from "./go.js";
import { type LanguageKit, harnessDir } from "./kit.js";

/** The build uses what is on this machine: no other toolchain, no network, no C compiler. */
const LOCAL = { GOFLAGS: "", GOTOOLCHAIN: "local", GOPROXY: "off", CGO_ENABLED: "0" };

export const go: LanguageKit = {
  id: "go",
  title: "Go",
  file: /\.go$/,
  test: /_test\.go$/,
  manifest: /^go\.mod$/,
  sourceOnly: true,
  toolchain: () => {
    const { adapter: _, ...rest } = goToolchain();
    return rest;
  },
  async prepare({ root, out, sh }) {
    const harness = harnessDir("go");
    const fields = JSON.parse(await sh(goBin(), ["run", "./scan", goBin(), root], harness, { ...LOCAL, GOWORK: "off" })) as Record<string, string>;
    const template = (name: string): string => renderRunnerTemplate(readFileSync(join(harness, "runner", name), "utf8"), fields);
    const runner = join(out, "runner");
    mkdirSync(runner);
    writeFileSync(join(runner, "main.go"), template("main.go.tmpl"));
    writeFileSync(join(runner, "list.go"), template("list.go.tmpl"));
    const work = writeRunnerModule(out, root, harness, maxGoVersion("1.23", fields.GoVersion ?? ""));
    const exe = join(out, process.platform === "win32" ? "runner.exe" : "runner.bin");
    await sh(goBin(), ["build", "-o", exe, "."], runner, { ...LOCAL, GOWORK: work });
    return { command: exe, args: [], cwd: root };
  },
  types: { null: "nil", bool: "bool", int: "int64", float: "float64", decimal: "string", str: "string", bytes: "[]byte", datetime: "time.Time", list: "[]T", set: "map[T]struct{}", map: "map[K]V" },
  optional: "*T",
  // The words of the language, and the two names a function body needs most.
  words: "break case chan const continue default defer else fallthrough for func go goto if import interface len map package range return select string struct switch type var",
  any: "any",
  int: { min: "-9223372036854775808", max: "9223372036854775807" },
  errors: {
    // Go programs name their errors freely, so any other one (`*`) may become a general one; a panic is how they stop on a mistake of the caller.
    general: ["Error", "panic", "*"],
    value: ["ErrValue", "ErrInvalid", "ValueError", "NumError"],
    range: ["ErrRange", "RangeError", "ErrOutOfRange", "OutOfRangeError"],
    type: ["ErrType", "TypeError"],
    index: ["ErrIndex", "IndexError"],
    key: ["ErrKey", "KeyError", "ErrNotFound", "NotFoundError"],
    zero: ["ErrDivByZero", "ErrDivisionByZero"],
    syntax: ["ErrSyntax", "SyntaxError", "ParseError"],
    unsupported: ["ErrUnsupported", "UnsupportedError"],
  },
  naming: "pascal",
  declare: (name, params, returns) => `func ${name}(${params.map((p) => `${p.name} ${p.type}`).join(", ")})${returns === "nil" ? "" : ` ${returns}`}`,
  rules: [],
};
