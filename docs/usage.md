# Command reference

This page lists the commands of `rewa`, with the flags you need most. Run `rewa <command> --help` for every flag of one command.

Without a global installation, write `npx -y rewa-agents` in place of `rewa`. In a source checkout, run `npm run build` once and write `node dist/rewa-cli.js`.

## Exit codes

| Code | Meaning |
| ---: | --- |
| 0 | Passed. Everything that REWA compared is equal and nothing was left out. |
| 1 | The port differs, or it does not build. |
| 2 | The command line or a configuration file is wrong. |
| 3 | Incomplete. Nothing differs, but REWA could not compare something. It lists each item with the reason. |
| 4 | A receipt is not valid, because a file or a digest in it changed. Only the `verify` commands use this code. |

When REWA itself stops with an error, it prints the reason and exits with 3, because it compared nothing. Treat every code other than 0 as "not passed" in CI.

## Write and check a port

### rewa plan

Prints what the port needs before you write it: the declaration of each public function, the conventions, and the calls in your source that behave differently.

```bash
rewa plan --pair "typescript->rust" --repo .
```

- `--pair` names the original and the port language. It is required.
- `--repo` is the folder of the original. Default: the current folder.
- `--json` prints one JSON document.
- `--approve` is needed for originals in C#, PHP and Ruby. REWA loads their files to list the functions, and that runs code in them.

This is the end of a plan for a package with two functions:

```text
src/menu.ts#shorten
  original  shorten(title: string): string
  port      pub fn shorten(title: &str) -> String

- Calls in this source that behave differently in Rust:
  - `Math.round(-2.5)` gives -2. In the port, `(-2.5_f64).round()` gives -3. Use `x.floor()`, plus 1 when the rest is at least 0.5, then `r.copysign(x)`.
  - `"é😀".length` gives 3. In the port, `"é😀".len()` gives 6. Use `s.encode_utf16().count()`.
```

### rewa gate

Checks every public function of a port against the original.

```bash
rewa gate --repo . --port-dir rust-port --approve
```

- `--port-dir` is the folder of the port. It is required.
- `--repo` is the folder of the original. Default: the current folder.
- `--pair` names the languages. By default REWA reads them from the files. Name the pair when a folder holds more than one language.
- `--unit shorten` checks one function. Use `src/menu.ts#shorten` when several files have a function with that name.
- `--budget` sets the number of random inputs for each function. Default: 200.
- `--seed` sets the seed of the random inputs.
- `--config` reads a configuration file. `rewa init` writes one with the defaults.
- `--trace` compares with a recording of one function. It needs `--unit`.
- `--json` prints one JSON document with the first differing calls of each function.
- `--approve` allows REWA to run both programs. Without it, the gate stops with exit code 3.

The answer goes to stdout and the progress to stderr. REWA writes the full list of differing calls to `.rewa/last/report.md` and `.rewa/last/report.json` in the current folder.

A function usually gets 250 to 350 inputs. They come from these sources:

- calls in the tests of the original
- edge values of each type, and only the listed values of a type such as `"asc" | "desc"`
- numbers and texts written in the source, and the numbers one below and one above
- equal values and swapped parts of known texts
- random values with a seed

REWA compares the return value, the error, the arguments changed in place and stdout. It compares the text of an error when the original wrote that text itself. When answers depend on earlier calls, REWA also runs both programs call by call in one process. It leaves out a generated call whose answer is larger than 512 KB and says how many there were.

A TypeScript package that you port to Go takes another path with more checks. See [TypeScript packages to Go](package-go.md).

### rewa pairs

Prints the languages of the originals and of the ports. With `--pair`, it prints how types and errors map from one language to the other.

```bash
rewa pairs --pair "typescript->rust"
```

## Command-line programs

`rewa app` compares two whole programs in any two languages. It compares the exit code, stdout, stderr and the files each program changes.

Write `rewa.app.json` next to both programs:

```json
{
  "schema": "rewa.app/1",
  "source": { "run": ["python", "original/count.py"] },
  "candidate": { "run": ["node", "port/count.mjs"] },
  "fresh": [],
  "cases": "cases.jsonl",
  "normalize": ["crlf"]
}
```

- `source` is the original and `candidate` is the port. Add `"build"` with a command when the port needs a build.
- `fresh` names the folders that REWA copies anew for each case. It compares the files that a program changes there.
- `normalize` can hold `crlf`, `timestamps` and `uuids`. REWA then treats those differences as equal.

Write one case per line in `cases.jsonl`:

```json
{"name": "two-lines", "args": [], "stdin": "b a\na c\n"}
```

Then record the original once and compare the port as often as you need.

```bash
rewa app record --config rewa.app.json
rewa app replay --config rewa.app.json
```

| Command | What it does |
| --- | --- |
| `rewa app record` | Runs the original twice per case and stores its answers. It refuses a case whose answers change. |
| `rewa app replay` | Builds the port once, runs each case and compares. It records the original when no record exists. |
| `rewa app verify --receipt <file>` | Checks the digests of a receipt and repeats a pass. |
| `rewa app drift --config <file>` | Lists the recorded answers that the original no longer gives. |

`rewa app replay` also writes JUnit XML with `--junit <file>` and SARIF with `--sarif <file>`.

## Web applications

`rewa web` runs the same user flows in Chromium on the original and on the rewrite. At each checkpoint it compares the URL, title, accessibility tree, DOM, API calls and page errors.

This check needs `playwright-core` and its browser. When one is missing, the command prints how to install it.

Write `rewa.web.json` with a server for each side:

```json
{
  "schema": "rewa.web/1",
  "source": { "serve": { "name": "original", "run": ["npm", "start"], "ready": "http://localhost:3000/" } },
  "candidate": { "serve": { "name": "port", "run": ["npm", "start", "--prefix", "port"], "ready": "http://localhost:3001/" } },
  "flows": "flows.json"
}
```

Write the flows in `flows.json`. A `snapshot` step is a checkpoint.

```json
{
  "schema": "rewa.web-flows/1",
  "flows": [
    {
      "name": "login",
      "steps": [
        { "goto": "/" },
        { "fill": { "label": "Email" }, "value": "a@example.org" },
        { "click": { "role": "button", "name": "Sign in" } },
        { "snapshot": "signed-in" }
      ]
    }
  ]
}
```

| Command | What it does |
| --- | --- |
| `rewa web record --config <file>` | Runs each flow twice on the original and stores the checkpoints. |
| `rewa web check --config <file>` | Builds the port once, runs each flow and compares each checkpoint. |
| `rewa web verify --receipt <file>` | Checks the digests of a receipt and repeats a pass. |
| `rewa web pairs` | Lists the framework pairs with extra rules. |

REWA does not compare canvas, video, iframes and WebSockets.

## Set up and check this computer

| Command | What it does |
| --- | --- |
| `rewa setup` | Connects your coding agents. See [agents](agents.md). |
| `rewa doctor` | Lists the compilers and runtimes here, the languages they make ready and how to fix each problem. |
| `rewa doctor --task review-go` | Checks what one task needs. Exits with 0 when it is ready and with 3 when a tool is missing. |
| `rewa demo` | Catches a bundled mistake, runs a native test and repeats a passing receipt. It needs Go. |
| `rewa selftest` | Plants wrong ports and reports whether REWA caught them on this computer. |
| `rewa init` | Writes `rewa.config.json` with the defaults. |
| `rewa mcp` | Serves the checks to an agent over MCP. See [agents](agents.md). |

## One function, step by step

`rewa gate` does these steps for you. Use them when you must keep a recording, for example because the original changes or goes away.

```bash
rewa record --pair "typescript->rust" --unit shorten --approve
```

| Command | What it does |
| --- | --- |
| `rewa record` | Stores what one function of the original returns, throws and prints, in a trace file. |
| `rewa replay` | Runs the port on a trace file and compares each case. |
| `rewa fuzz` | Compares on fresh random inputs and shortens each differing input. |
| `rewa drift` | Records the original again on the inputs of a trace and lists the answers that changed. |
| `rewa report --report <file>` | Prints the report of one function. |
| `rewa audit verify --audit <file>` | Checks the hash chain of a run's log. |

## Contracts and receipts

A contract names the functions and cases that an owner requires. A receipt lets another person repeat the result.

Contracts and receipts work for TypeScript, JavaScript, Python and Go. For the other languages, use `rewa gate`.

| Command | What it does |
| --- | --- |
| `rewa check` | Checks a port against a contract and writes a receipt. |
| `rewa verify` | Recomputes the digests of a receipt and runs the required checks again. |
| `rewa evidence show --id <id>` | Prints the differing calls of a check, five at a time. |
| `rewa project` | Gives one decision for several contracts. See [project checks](project.md). |
| `rewa coverage --contract <file>` | Lists constants in the source that no recorded case reaches. |
| `rewa mutate --candidate <dir>` | Plants small changes in a passing port and lists the ones the check still passes. |

`rewa check` and `rewa project` also accept `--junit <file>` and `--sarif <file>`.

## Bundled suites and guarded repairs

`rewa review` compares a port with a bundled original: `date`, `escape`, `integer` or `float`. It reduces a failure to a short native test.

```bash
rewa review --suite escape --example bad
```

`rewa guard accept` scores a repair and keeps the best port so far. It rejects a repair that breaks a case the best port passes.

## Compare two Node.js versions

`rewa upgrade` runs two programs on two Node.js versions. It separates what the new runtime changed from what your code change did.

```bash
rewa upgrade --old-node ./node22 --new-node ./node24 --original before.mjs --candidate after.mjs --inputs inputs.json
```

Each program is a self-contained ES module. It reads a JSON array on stdin and prints a JSON array with one result per input. In the answer, read `runtime` for the unchanged program and `code` for your change. `endToEnd` holds the whole difference.

## Other commands

| Command | What it does |
| --- | --- |
| `rewa repo` | Lists the public names of a TypeScript package and compares observations that you supply. |
| `rewa handoff` | Compares an original, a reconstruction and a port on rows that you measured. |
| `rewa graph build`, `rewa graph next`, `rewa graph query` | Store the results of contract checks as a call graph and rank what to check next. |
| `rewa port` | Lets a model write the port of one function, then gates it. It needs a model key and makes paid calls. |
| `rewa bench` | Runs the old paid benchmark of this repository. |
