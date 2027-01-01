# Architecture

This page is for contributors. It follows one `rewa gate` through the source files and then explains how to add a language.

## The parts

| Part | Files | What it does |
| --- | --- | --- |
| Commands | `src/rewa-cli.ts`, `src/toolkit-cli.ts`, `src/toolkit-cli/commands/` | Reads the flags and prints the answer. One file per command. |
| MCP server | `src/mcp/main.ts`, `server.ts`, `tools.ts`, `call-worker.ts` | Offers the same commands to agents. Each call that runs code gets a process of its own. |
| Package gate | `src/port-project/package-gate.ts` | Records and compares every public function and builds one result. |
| Engine | `src/engine/` | Chooses inputs, runs both programs and compares answers. It names no language. |
| Languages | `src/adapters/lang/`, `src/adapters/scan/`, `harness/` | Everything that depends on a language. |
| Pairs | `src/adapters/pairs/`, `src/adapters/index.ts` | Joins an original and a target, with the tables of types and errors. |
| Whole projects | `src/rewrite/` | Plans a rewrite, writes the brief of each part and checks every part. |
| Whole programs | `src/rewa/app/`, `src/rewa/web/` | `rewa app` and `rewa web`. |
| Home screen | `src/tui/` | The interactive screen of `rewa` without a command. |
| Contracts and suites | `src/rewa/` | `check`, `verify`, `project`, `review` and the Repair Guard. |
| Setup and texts for agents | `src/setup/`, `src/catalog/`, `templates/` | Writes agent settings. Generates `skills/` and `plugins/`. |

Do not edit `skills/` and `plugins/` by hand. Change `templates/` and run `npm run build:scripts`, then `npm run catalog-gen`.

## What happens in a gate

This is the path of `rewa gate --repo <original> --port-dir <port> --approve`.

1. **Read the command.** `src/toolkit-cli/commands/gate.ts` parses the flags. `src/adapters/detect.ts` finds the pair from manifests and file names when `--pair` is missing.
2. **Ask for permission.** `src/engine/sandbox.ts` holds the rule that a run writes only into its own folder and only with `--approve`. Without it, the gate stops before a compiler runs.
3. **Check the tools.** `src/adapters/registry.ts` runs the version command of each compiler that the pair needs.
4. **List the functions.** The source adapter lists the public functions with their types. `gateUnits` in `package-gate.ts` removes what cannot be called and keeps the reason.
5. **Compare four functions at a time.** `gatePackage` gives each function to `src/engine/engine-run.ts`, which does steps 6 to 9.
6. **Choose inputs.** The source adapter finds calls in the tests of the original. `edge-set.ts` holds the edge values of each type. `fuzzer.ts` adds values from the source code and seeded random values.
7. **Record the original.** `recorder.ts` runs each input twice in separate processes. When the two answers differ, the function is not deterministic. The result says so instead of comparing.
8. **Build and run the port.** `replayer.ts` builds the port once, and all functions share that build. Then it runs the recorded inputs.
9. **Compare.** `differ.ts` compares the value, error, changed arguments and stdout. `parity-gate.ts` decides from these facts. A failed build, no usable input or one difference is enough to refuse a pass.
10. **Print.** `src/toolkit-cli/gate-summary.ts` prints the short text and writes `.rewa/last/report.md` and `report.json`.

A TypeScript package with a `package.json` that goes to Go leaves this path after step 3. `src/port-project/run.ts` generates Go tests for the whole package instead. See [TypeScript packages to Go](package-go.md).

## Values that cross languages

Both sides speak the same small set of values, defined in `src/engine/canonical.ts`: null, undefined, bool, int, float, decimal, text, bytes, date, list, set and map. A number carries its type, so 1 and 1.0 stay different where the language can tell them apart. Floats keep every bit.

The engine and a runner exchange one JSON line per call. `src/engine/harness-protocol.ts` defines the lines.

## Add a language

Most languages are a **kit**: one object of type `LanguageKit` in `src/adapters/lang/kit.ts`, and one small runner program under `harness/`. Dart is a short example: `src/adapters/lang/dart-kit.ts` and `harness/dart/runner.dart`.

### Write the runner

The runner is a program in the new language. It is built together with the original or the port and has two commands:

- `list` prints one JSON line for each public function: its name, a unique symbol, its parameters, its return type and, when it cannot be called, the reason.
- `run` reads calls, runs them and prints one line for each: the value or the error, stdout and the changed arguments.

The comment at the top of `kit.ts` holds the exact format.

### Fill in the kit

| Field | What to give |
| --- | --- |
| `id`, `title` | The name in pair names, and the name for people |
| `file`, `test`, `manifest` | Patterns for source files, test files and the project file |
| `toolchain` | The version command and one sentence that says how to install the compiler |
| `prepare` | Compiles the program with the runner and returns the command that starts it. Throw `KitBuildError` when the compiler refuses. |
| `types`, `optional`, `any`, `int` | How each shared value is written in this language |
| `errors` | The error classes of this language by meaning, such as "value" or "index" |
| `naming`, `declare` | How names and declarations look |
| `rules` | What an agent must know before it writes a port in this language |

`kit.ts` does the rest for every language. It builds once per program, matches names such as `isValid` and `is_valid`, reads test files for inputs and turns answers into the shared form.

### Register and test it

1. Add the kit to `KITS` in `src/adapters/lang/kits.ts`. `src/adapters/pairs/kits.ts` then makes a pair with every other language.
2. Add an entry to the install table in `src/setup/doctor.ts` when a package manager can install the compiler.
3. Write the sample library in the new language under `tests/fixtures/kits/<language>/`. Copy the nine functions of a language that you know.
4. Add nine planted mistakes for the language to `bench/language-matrix/mistakes.mjs`.
5. Measure the traps: calls that give another answer in the new language. They live in `src/catalog/traps.ts`, and `rewa plan` prints them.
6. Run the pairs of the new language:

```bash
npm run build
node bench/language-matrix/run.mjs --from dart
node bench/language-matrix/run.mjs --to dart
```

Every right port must pass, and every planted mistake must be named. [Language matrix](../bench/language-matrix/README.md) explains the output.

### Languages with their own adapter

TypeScript and JavaScript use `node.ts` and `harness/node/`. Python uses `python.ts` as an original, and Go uses `go.ts` as a port. These adapters implement the interfaces in `src/adapters/types.ts` directly. Python as a port, Go as an original and Rust on both sides are kits.

Rattle (`rattle.ts`, `harness/rattle/`) is experimental. It is a Rust dialect that runs only on Linux x86-64, and no port has been built with a real Rattle compiler yet. Set `REWA_RATTLE_HOME` to a built checkout to try it.

## What you can trust

| Who | Trust it for | Do not trust it for |
| --- | --- | --- |
| REWA | Running both programs and comparing the answers | Showing that REWA itself is right. Keep a separate installation for CI. |
| The person who reviews | The original, the contract and the inputs that matter | |
| The agent that writes the port | Nothing | Its receipts, tests and claims |
| A receipt | Repeating a result | Naming its author. A receipt has no signature. |

REWA is not a sandbox. It limits the environment variables and the time of each process, but both programs run with your permissions. Run code that you do not trust on a machine without passwords or keys.

The MCP server refuses unknown fields and ignores approval fields in a call. It reads only inside its working folder and its runs folder, and it writes each call to a log with a hash chain.
