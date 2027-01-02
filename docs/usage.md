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
| 4 | A receipt or an audit log is not valid, because a file or a digest in it changed. The `verify` commands and `rewa audit verify` use this code. |

When REWA itself stops with an error, it prints the reason and exits with 3, because it compared nothing. Treat every code other than 0 as "not passed" in CI.

## Environment variables

REWA needs none. These change how a run behaves.

| Variable | What it does |
| --- | --- |
| `REWA_NODE_MAX_OLD_SPACE_MB` | Heap of a Node original or port in megabytes. The default is 2048. |
| `REWA_GO_MEMORY_LIMIT` | Soft memory limit of a Go run, such as `2GiB`. The default is `2GiB`. |
| `REWA_PYTHON` | Path of the Python interpreter that runs a Python original. `TWINPORT_PYTHON` is still read. |
| `REWA_RATTLE_HOME` | Folder of a built Rattle checkout. Rattle runs on x86-64 Linux only. |
| `REWA_CACHE_DIR` | Folder for the build caches that REWA reuses between runs. The default is the cache folder of your user. |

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

Before it reports a pass, the gate reads the source files of the port and runs a canary. It fails the result with exit code 1 when the port is a stub, keeps a small table of the original's answers, or reads the harness (a `REWA_*` variable, a call counter, a trace file). The canary replays a few recorded calls with a changed expected answer; a port that returns the changed answer read the answers instead of computing them. `rewa gate --unit`, the MCP gate and `rewa rewrite check` run the same checks.

One run of a function has a time limit, a limit on what it prints and a memory limit: 2 GB of heap for a Node original or port (`REWA_NODE_MAX_OLD_SPACE_MB`), a soft limit of 2 GiB for Go (`REWA_GO_MEMORY_LIMIT`) and 1 GB for PHP.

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

`rewa pairs matrix` lists every registered pair and whether both toolchains are ready here.
`rewa pairs types --pair <pair>` prints the type mapping of one pair, and `rewa pairs errors --pair <pair>` prints its error mapping.

## Command-line programs

`rewa app` compares two whole programs in any two languages. It compares the exit code, stdout, stderr and the files each program changes in the copy of its `fresh` folders, in its home folder and in its temp folder.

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
- `fresh` names the folders that REWA copies anew for each case. REWA compares the files in that copy after each run, and also the files that the program writes to its home folder and its temp folder. Temp files are compared by content, so random names do not matter.
- `normalize` can hold `crlf`, `timestamps` and `uuids`. REWA then treats those differences as equal.

Write one case per line in `cases.jsonl`. A case can set its own `env`. Those values go to both programs and win over the `env` of the configuration:

```json
{"name": "two-lines", "args": [], "stdin": "b a\na c\n"}
{"name": "wide", "args": ["--width", "3"], "env": { "COLUMNS": "20" }}
```

A case whose text holds half of a surrogate pair (a lone surrogate) is refused: UTF-8 text has no such character. Pass raw bytes as `stdinBase64`.

Then record the original once and compare the port as often as you need.

```bash
rewa app record --config rewa.app.json
rewa app replay --config rewa.app.json
```

| Command | What it does |
| --- | --- |
| `rewa app record` | Runs the original twice per case and stores its answers. It keeps an earlier answer when the original still gives it. It refuses a case whose answers change. |
| `rewa app replay` | Builds the port once, runs each case and compares. It records the original when no record exists. |
| `rewa app verify --receipt <file>` | Checks the digests of a receipt and repeats a pass. |
| `rewa app drift --config <file>` | Lists the recorded answers that the original no longer gives. |

- `rewa app replay --extra <n>` sets the number of cases that REWA makes from yours. `--extra 0` makes none.
- `rewa app replay --case <name>` runs one case and prints both answers. It writes no receipt.

`rewa app replay` also writes JUnit XML with `--junit <file>` and SARIF with `--sarif <file>`.

## Web servers

`rewa http` sends the same requests to the original server and to the port. It compares what a client can see: status, headers, cookies, redirects and bodies. It also compares the files that each server writes in its copy of the `fresh` folders.

Write `rewa.http.json` next to both servers. This example has a server in Node.js and its port in Go:

```json
{
  "schema": "rewa.http/1",
  "source": {
    "run": ["node", "server.mjs"],
    "env": { "PORT": "{port}" }
  },
  "candidate": {
    "build": ["go", "build", "-C", "goport", "-o", "server", "."],
    "run": ["./goport/server"],
    "env": { "PORT": "{port}" }
  },
  "fresh": ["data"],
  "requests": "requests.jsonl"
}
```

- `source` is the original and `candidate` is the port. Both can have a `build` command.
- `{port}` is a free port that REWA picks. Write it where the server reads its port, in `env` or in `run`.
- `fresh` lists the files and folders with the data. Each run gets a new copy, so your project does not change.
- `requests` names the file with the requests.

A server starts in a folder that holds only the copies of `fresh`. List every file that the server reads from its current folder. For `python -m uvicorn app.main:app`, that includes the folder `app`.

When the data is in a database server, add `"reset": ["node", "reset-data.mjs"]`. This command of yours puts the test data back. REWA runs it before each run, with the `env` of the side that runs next.

Write one request per line in `requests.jsonl`:

```json
{"name":"list","path":"/posts?limit=10"}
{"name":"create","method":"POST","path":"/posts","json":{"title":"Third post"},"save":{"id":"/id"}}
{"name":"read","path":"/posts/{{id}}"}
{"name":"unknown","path":"/posts/99"}
{"name":"login","method":"POST","path":"/login","json":{"name":"ada"},"save":{"token":"/token","sid":"cookie:sid"}}
{"name":"me","path":"/me","headers":{"authorization":"Bearer {{token}}","cookie":"sid={{sid}}"}}
{"name":"after restart","path":"/posts/{{id}}","restart":true}
{"name":"delete","method":"DELETE","path":"/posts/1"}
```

- Only `path` is required. A body stands in `json`, `text` or `base64`.
- `save` keeps a value of the answer, and `{{id}}` puts it into a later request.
- `save` reads a JSON path (`/id`), a header (`header:location`), a cookie (`cookie:sid`) or a text (`match:value="(.*?)"`).
- `restart` starts the server again on the same data before the request. This finds a port that keeps its data only in memory.
- `session` gives requests with the same name a server and data of their own.

Record the original once. Then check the port as often as you need.

```bash
rewa http record
rewa http check
```

This port sends `null` where the original sends an empty list:

```text
✗ 4 of 8 requests and 21 of 113 extra requests differ   9.6 s

✗ list   GET /posts?limit=10
    body /1/tags   original [], port null   (the port sends null, the original a list)
    the same in create, read, after restart, list without limit, list from another site and 19 more

8 places were compared by kind and not by value, because the original changes them too.

Next: fix this in the port, then run the same command again.
Everything: .rewa/last/http.json
```

Repair the port and run the same command again:

```text
✓ PASSED   8 requests and 113 extra requests match   10.5 s

Compared by kind and not by value, because the original changes them too:
    body /key                           a UUID                                    create, read, after restart and 15 more
    body /createdAt                     a date such as 2026-12-27T04:03:25.387Z   create, read, after restart and 15 more
    cookie sid                          a value that only the server reads        login, login with name of 30 letters é, login with name of 240 letters é and 9 more
    body /token                         48 hex digits                             login, login with name of 30 letters é, login with name of 240 letters é and 9 more
    file data/posts.json /*/key         a UUID                                    the files
    file data/posts.json /*/createdAt   a date such as 2026-12-27T04:03:25.387Z   the files

These requests only: this is strong evidence, not a proof.

Everything: .rewa/last/http.json   Receipt: .rewa/runs/http-20261227-040331-d9c634/receipt.json
```

REWA sends each request to the original twice. A value that changes between the two runs, such as an id or a date, is compared only by its kind. The result lists these places.

The extra requests come from yours: a missing field, an unknown id, broken JSON or another method. Both servers must answer them alike. REWA makes 60 to 300 of them, as many as the original answers in about two seconds. `--extra 1000` sets another number, and `--extra 0` makes none.

The answer shows up to five differences. Find all of them in `.rewa/last/http.json`.

### Get the requests

Write the requests by hand, or let REWA write the file:

```bash
rewa http capture --to http://127.0.0.1:3000 --listen 4000 --out requests.jsonl
rewa http import --openapi openapi.json --out requests.jsonl
```

`rewa http capture` stands between your app and the original. Use your app or run its tests with `http://127.0.0.1:4000`, then press Ctrl+C. The file holds what was typed, passwords included, so use test accounts.

`rewa http import` writes one valid request for each operation of an OpenAPI or Swagger file.

### Leave parts out

A person can leave parts out of the comparison. Every result names them.

```json
{
  "headers": ["etag"],
  "json": ["/took", "/items/*/score"],
  "files": ["data/*.log"],
  "bodies": ["news"],
  "extra": ["another method"]
}
```

Write this object under `ignore` in `rewa.http.json`:

- `headers` also takes `set-cookie` for all cookies and `status text` for the words behind the status.
- In a `json` path, `*` stands for one key or index and `**` for any number of them.
- `bodies` holds names of requests. REWA still compares their status and headers.
- `extra` holds kinds of extra requests.

REWA never compares the headers `Date`, `Connection`, `Transfer-Encoding`, `Server` and `X-Powered-By`. It compares `Content-Length` only for `HEAD`. It names server-sent events and the messages of a WebSocket as not compared.

### More keys

| Key | What it does |
| --- | --- |
| `passEnv` | Names variables of your shell that both servers get. Without it, they get `PATH` and a few others only. |
| `ready` | The path that REWA asks until a server answers. Default: `/`. |
| `port`, for one side | The port of a server that cannot take another one. |
| `cwd`, for one side | The copied folder in which the server starts. |
| `limits` | `readyTimeoutMs`, `timeoutMs`, `bodyBytes` and `fileBytes`. |

On Linux and macOS, both servers run in the time zone UTC. On Windows they use the time zone of the computer, because Go, Rust and .NET read no other one there.

### Commands

Each command reads `rewa.http.json` in the current folder. `--config` names another file, such as `rewa.http.admin.json` for a second server. Each file has a record of its own.

| Command | What it does |
| --- | --- |
| `rewa http record` | Sends the requests to the original twice and stores the answers. |
| `rewa http check` | Builds the port, sends the same requests and compares. It records the original when no record exists. |
| `rewa http capture` | Writes what your app sends to a requests file. |
| `rewa http import --openapi <file>` | Writes requests from an OpenAPI or Swagger file. |
| `rewa http shadow` | Lets the original answer your users, sends a copy of each request to the port and reports the differences. |
| `rewa http verify --receipt <file>` | Checks the digests of a receipt and repeats a pass. |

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
| `rewa web measure --config <file>` | Checks the behaviour first. Then it runs each flow 10 times on the original and on the port and compares how fast they load. `--runs 20` changes the number of runs. It exits with 1 when the port is slower, larger or over a limit in the `performance` block of the configuration. |

REWA does not compare canvas, video, iframes and WebSockets.

## Speed, memory and size
`rewa measure` shows what a port saves. It works with `rewa.http.json` and `rewa.app.json`.

```bash
rewa measure --config rewa.http.json
```

It checks the port first and refuses one that does not pass. Then it runs both servers in turn, ten times each:

```text
✓ Measured: 2.1x more requests per second, starts 3.9x faster, 2.6x less memory, 8.5x smaller to ship   67 s

                               original                port
  Time, 8 requests in order    12.8 ms (12.3-13.5)     5.04 ms (4.79-5.17)      2.5x faster
  Start to first answer        125 ms (120-127)        32.0 ms (30.1-36.6)      3.9x faster
  Peak memory                  76.4 MB (75.6-76.8)     29.9 MB (29.7-30.5)      2.6x less
  Size to ship                 87.1 MB                 10.3 MB                  8.5x smaller
  Requests/s, 1 connection     8,380 (7,850-10,000)    12,400 (10,900-14,700)   1.5x more
    half within (p50)          100 µs (97.0-113)       71.4 µs (68.6-74.6)      1.4x faster
    99 of 100 within (p99)     357 µs (327-379)        242 µs (202-303)         1.5x faster
  Requests/s, 32 connections   11,600 (9,420-13,400)   24,400 (20,800-33,500)   2.1x more
    half within (p50)          2.34 ms (1.79-3.36)     732 µs (663-834)         3.2x faster
    99 of 100 within (p99)     8.53 ms (5.22-16.1)     23.1 ms (2.56-30.0)      no clear difference

10 runs of each side in turn. In brackets: their spread, without the lowest and the highest. A
difference is named only when the two spreads do not touch.
Original: Node.js 22.23.5. Port: Go 1.27.5.
Computer: 12th Gen Intel(R) Core(TM) i7-12700H, 20 threads, 16 GB memory, Windows 11 Home Single
Language x64. Other programs used 9 % of the processors.
To ship. Original: its own files 5.18 kB, Node.js 87.1 MB. Port: the program 10.3 MB.

For a pull request: .rewa/last/measure.md   Everything: .rewa/last/measure.json
```

- Each number is the median of the runs. The brackets hold their spread.
- REWA names a difference only when the two spreads do not touch.
- "At least" and "not clear" stand where the server can do more than the load client asked for.
- "Size to ship" counts the program, its packages and its runtime.

`--runs 20` makes smaller differences clear. Ten runs of a server take about one minute.

Close other programs first. When they use more than half of the processors, REWA waits up to one minute. If they do not stop, it compares memory and size only.

For `rewa.app.json`, the table shows the time of all cases, the start time, memory and size.

REWA writes the table for a pull request to `.rewa/last/measure.md`. All numbers are in `.rewa/last/measure.json`.

## Whole projects

`rewa rewrite` leads the rewrite of a project in another language. It splits the project into packages, gives each one a brief and a check, and compares the finished program.

```bash
rewa rewrite start --to go
```

| Command | What it does |
| --- | --- |
| `rewa rewrite start --to <language>` | Plans the rewrite and creates the empty project. `--only <folder>` takes one part of a large project. On an open rewrite it adds the folder. `--pages` rewrites the pages of an app and their scripts too. `--out <folder>` names the new folder. |
| `rewa rewrite map` | Shows the links between the parts of the project that no import shows. |
| `rewa rewrite next` | Prints the packages that can be written now, with one command for each writer. `--count 10` prints more. |
| `rewa rewrite brief <package>` | Prints the files, the declarations, the rules and the calls that behave differently. The package then belongs to whoever ran it. |
| `rewa rewrite check <package> --approve` | Compiles the package and compares its functions with the original. |
| `rewa rewrite check --all --approve` | Compares every function and the finished program, and writes `.rewa/rewrite/report.md`. It takes over the results of packages that have not changed. `--fresh` compares everything again. |
| `rewa rewrite status` | Shows what is done, in work, waiting and blocked, and which routes, commands and options have no record. |
| `rewa rewrite note "<decision>"` | Adds a decision to every later brief. `--for <package>` tells only the writers of the packages that use this one. |
| `rewa rewrite note --known "<what differs>" --why "<reason>"` | Keeps a difference that you accept. The final check counts and lists it. It changes no result. |
| `rewa rewrite note --skip "<name>" --why "<reason>"` | Takes a route, a command, an option, a function, a file or `"the library"` out of the final check. The report keeps the reason. |
| `rewa rewrite block <package> --why "<reason>"` | Sets a package aside. |
| `rewa rewrite undo <package> --to <n>` | Puts the files of a package back to snapshot `n`. The current files are saved as a new snapshot first. |
| `rewa rewrite restore <package>` | Copies the last files of a package that passed a check or compiled back into the new folder. |
| `rewa rewrite reset` | Removes what the rewrite wrote into the new folder and starts the packages over. It keeps the plan, the notes, the records and the snapshots. It asks first, and needs `--yes` when there is no terminal. |
| `rewa rewrite patch` | Writes `.rewa/rewrite/port.patch` and `port.pr.md` for a person to review and apply. REWA does not commit or push. |

Each time a writer takes a package with `rewa rewrite brief`, REWA copies the files of that package to `.rewa/rewrite/history/<package>/<n>/` and keeps the newest ten.
The port folder is the only place a writer edits; the only way back to an earlier state is these commands or your own version control.

Each command prints the next one to run. `--json` prints data for a script, and `--repo` names a project in another folder. The progress is stored in `.rewa/rewrite/`.

## Set up and check this computer

| Command | What it does |
| --- | --- |
| `rewa setup` | Connects your coding agents. See [agents](agents.md). |
| `rewa doctor` | Lists the compilers and runtimes here, the languages they make ready and how to fix each problem. |
| `rewa doctor --task review-go` | Checks what one task needs. Exits with 0 when it is ready and with 3 when a tool is missing. |
| `rewa demo` | Catches a bundled mistake, runs a native test and repeats a passing receipt. It needs Go. |
| `rewa selftest` | Plants wrong ports and reports whether REWA caught them on this computer. |
| `rewa init` | Writes `rewa.config.json` with the defaults. |
| `rewa init --app` | Writes a starter `rewa.app.json` and `cases.jsonl` that `rewa app record` accepts. |
| `rewa init --http` | Writes a starter `rewa.http.json`, `requests.jsonl` and the `data` folder that `rewa http record` accepts. |
| `rewa init --web` | Writes a starter `rewa.web.json` and `flows.json` that `rewa web record` accepts. |
| `rewa config validate [file...]` | Checks `rewa.config.json`, or the named files, and prints each problem with its key. |
| `rewa skills list` | Lists the skills, sub-agents and plugin files of REWA, with their version and where setup installed them. |
| `rewa cache show` | Shows the cache folder of your user, its size and its sub-folders. |
| `rewa cache clear --yes` | Deletes the cache folder of your user. On a terminal it asks first. |
| `rewa mcp` | Serves the checks to an agent over MCP. See [agents](agents.md). |
| `rewa setup status` | Shows which agents REWA found and which files it manages. It changes nothing. |
| `rewa setup verify` | Checks that every file REWA installed is still the one it wrote. |
| `rewa doctor tools` | Lists only the compilers and runtimes found here, with path and version. |
| `rewa doctor fix` | Prints only the fix for each missing tool. Exits with 3 while a tool is missing. |
| `rewa config schema` | Prints every settings key with its type, allowed values and default, as JSON Schema. |
| `rewa config reset --scope project` | Removes every key set in one scope, so the defaults apply again. |

## Look around

These commands only read. They write no file and run no code of your project.

| Command | What it does |
| --- | --- |
| `rewa inspect` | Shows what REWA sees in this folder: files, languages, likely ports, config files, open rewrite and tools. |
| `rewa languages` | Lists every language REWA has an adapter for and whether it is ready here. |
| `rewa commands` | Lists every command with its group and one-line summary. |
| `rewa keys` | Prints the keys of the home screen. |
| `rewa statusline [items...]` | Chooses which items the footer of the home screen shows, and in what order. |
| `rewa completion <shell>` | Prints a completion script for bash, zsh, fish or PowerShell. |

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
| `rewa graph build`, `rewa graph next` | Store the results of contract checks as a call graph and rank what to check next. |
| `rewa port` | Lets a model write the port of one function, then gates it. It needs a model key and makes paid calls. |
| `rewa bench` | Runs the old paid benchmark of this repository. |
