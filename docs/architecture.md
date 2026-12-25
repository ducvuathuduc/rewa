# Architecture and trust model

Review compares a Go, Rust or Python candidate with a pinned bundled oracle. Check, verify and project compare a candidate with a recorded trace under a reviewed contract. The pair workflow records a function from a source checkout and gates a port against its trace. All three workflows can run offline. The separate CLI `port` command uses a model to propose code before running the same pair gate.

Rust and Python support escape and integer. The Cargo adapter builds a selected Rust library with local and checksum-checked vendored dependencies in a temporary directory. The adapters in `src/rewa/escape-targets.ts` and `src/rewa/cargo.ts` share the planner, oracle, reducer and verifier with Go. They execute trusted user code with the user’s OS permissions.

## Modules

| Responsibility | Files |
| --- | --- |
| Entry points | `src/rewa-cli.ts` (REWA commands), `src/toolkit-cli.ts` (twinport dispatcher), `src/mcp/main.ts`, `src/mcp/rewa-mcp.ts`, `src/mcp/tools.ts` |
| Review engine | `src/rewa/review.ts` (suites, runner protocol, comparison, receipts, regression test), `src/rewa/sequence.ts` (schedule planner, PRNG, ddmin) |
| Pinned review assets | `review/<suite>/contract.json`, `oracle.cjs`, `main.go`, with SHA-256 pins in `review.ts` |
| Contract engine | `src/rewa/contract.ts`, `check.ts`, `verify.ts`, `classify.ts`, `status.ts`, `digest.ts`, `canonical.ts` |
| Project verification | `src/rewa/project.ts`, `src/toolkit-cli/commands/project.ts`, MCP `project` in `src/mcp/tools.ts` |
| Handoff preview | `src/rewa/handoff.ts`, `examples/recovered/` |
| Parity engine | `src/engine/`, `src/adapters/` (four P0 pairs and two experimental Rust targets), `harness/` |
| Graph and retrieval | `src/rewa/graph/` (facts, next obligation, Relate store, TypeScript call graph) |
| Host integration | `templates/`, `src/catalog/`, generated `plugins/`, `skills/rewa-review/` |
| Benchmarks | `src/bench/` (paid harness, approval gates), `bench/fixed-candidates/` (offline), `examples/*-pilot/` |

## Review data flow

1. Load the suite and refuse it unless contract, oracle and runner match their pins.
2. Validate inputs and the challenge file. Snapshot the candidate, including nested Rust modules and the lockfile for Cargo. Refuse output inside the candidate.
3. Plan the schedule from the seed and settings: table, anchor sessions, short sessions, required sequences, warm stream. Bind the receipt to the schedule digest, settings, effects policy, toolchain and engine digest.
4. Build the snapshot with Go, standalone rustc or Cargo, or compile the Python source for syntax checks.
5. Run the oracle once per session with a fresh module instance. Run the candidate once per session in a fresh process; the table and warm stream twice.
6. Compare every call; record stdout, stderr, leftover files and crashes as effects.
7. Reduce the first difference with ddmin, confirm, run the native reproduction against the candidate copy before emitting it.
8. Re-snapshot the candidate, pins and challenge. Write the receipt, or compare with the given receipt.

## Trust model

| Party | Trusted for | Not trusted for |
| --- | --- | --- |
| REWA package (engine, pins, oracles, runners) | Producing observations and decisions | Proving its own correctness; keep an independent installation for CI |
| Reviewer | Choosing suite, challenge file, settings and the manifest digest | — |
| Candidate author or agent | Nothing | Receipts, test files, schedules or claims it supplies |
| Receipt | A record to recompute against | A signature or proof of authorship |

The candidate runs with the current user's operating-system permissions. Review limits the child environment and process time. Only Go review restricts imports and disables module downloads and cgo. Rust and Python code can access local resources with the user’s permissions. It does not provide an operating-system sandbox. Run untrusted candidates in a disposable machine without credentials.

The MCP server rejects unknown argument fields, strips approval-like fields, confines candidate and challenge reads to its working directory and receipt reads to its runs directory, refuses review unless started with `--approve`, and appends every call to a hash-chained session audit log.

### MCP process isolation

The stdio server (`rewa mcp`, `rewa-mcp`) answers `list_pairs`, `plan`, `parity_report`, `audit_verify`, `evidence_check`, `handoff`, `evidence_show` and `doctor` in its own process, one call at a time. Every other tool (`record`, `replay`, `fuzz`, `gate`, `review`, `guard`, `project`, `check`, `verify`, `selftest`, `app_replay` and the trusted package tools) runs in a fresh child process per call (`src/mcp/call-worker.ts`), with its own adapter registry. At most `--max-parallel <n>` children run at once (default: half the CPUs, 1 to 4). The child relays its audit events over IPC and the parent appends them, followed by the call's entry, so one process writes the session hash chain. A client cancel kills the child's process tree and logs the call as `cancelled`. A client that sends a progress token gets a progress notification every 5 seconds. Each result is cut to 24 KiB: the longest lists and strings are shortened, `truncated` names what was cut, and `next` points at the tool that pages the rest. In-process tests use the `inline` mode, which runs every call in the server process.

## Language and capability matrix

| Pair | Source analysis | Build | Unit replay | Caller replay | Stateful replay | Project | Upgrade | Readiness |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| JavaScript (bundled oracle) → Go, review suites | Pinned | Yes | Yes | Public caller | Yes | Via contracts | No | Beta |
| TypeScript → Go, contract engine | Node adapter | Yes | Yes | Traces | Session obligations not yet | `project` | No | Beta |
| TypeScript or Python → Rust, pair workflow | Node or Python adapter | `rustc` | One function | Harvested calls | No | No | No | Experimental |
| Python → Go, JavaScript → TypeScript, Python → TypeScript | Adapters | Yes | Yes | Traces | No | No | No | Earlier release |
| Lodash escape or exact integers → Rust or Python | Pinned | Single file | Yes | escape or calculate | Yes | No | No | Experimental |
| JS → Rust library | Pinned | Frozen Cargo, one selected member | Yes | escape or calculate | Yes | No | No | Experimental |
| C# reconstruction → Go | Narrow grammar | Fixture | Fixture | No | No | No | No | Preview |

## Recording TypeScript and Python for Rust

Use a trusted checkout and a dedicated directory containing a UTF-8 `port.rs`. Export a top-level `pub fn` with the source name or its snake_case spelling. Exact names win. For example, `toFahrenheit(celsius: number): number` maps to `pub fn to_fahrenheit(celsius: f64) -> f64`.

The source adapter discovers functions, reads signatures, scans for nondeterminism and harvests literal test calls. The recorder adds edge cases and seeded inputs. Replay checks the trace digest and unit, builds a typed Rust 2021 runner in a temporary directory and executes each recorded call twice in fresh processes. The runner writes the outcome to a separate file so the differ can compare stdout. Only a passing gate emits a patch. A verdict covers the recorded calls for that unit. Record again when the source changes.

### Reproduce the fixtures

Run `npm run build` from the checkout with dependencies, Node, Python, Rust and a working linker already installed. The existing Go fixtures supply the source functions and test calls. This PowerShell example compiles only Rust targets.

```powershell
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$env:RUSTUP_AUTO_INSTALL = "0"
$env:npm_config_offline = "true"
$cli = "dist/rewa-cli.js"
$runs = Join-Path $env:TEMP ("rewa-proof-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $runs | Out-Null
$config = Join-Path $runs "config.json"
[IO.File]::WriteAllText($config, '{"caseBudget":2,"fuzzSeed":13}')
foreach ($item in @(
  @{ lang="typescript"; id="ts"; unit="src/temperature.ts#toFahrenheit" },
  @{ lang="python"; id="py"; unit="pricing/buckets.py#bucket" }
)) {
  $pair = $item.lang + "->rust"
  $base = "tests/fixtures/pairs/" + $item.id
  $source = "$base-go/source"
  node $cli plan --pair $pair --repo $source --json
  if ($LASTEXITCODE -ne 0) { throw "plan failed" }
  $flags = @("--pair",$pair,"--repo",$source,"--unit",$item.unit,"--config",$config,"--runs-dir",$runs,"--approve")
  $record = node $cli record @flags
  if ($LASTEXITCODE -ne 0) { throw "record failed" }
  $trace = ($record | Select-String '^trace: (.+)$').Matches[0].Groups[1].Value
  node $cli replay @flags --trace $trace --port-dir "$base-rust/correct"
  if ($LASTEXITCODE -ne 0) { throw "replay failed" }
  node $cli gate @flags --trace $trace --port-dir "$base-rust/correct"
  if ($LASTEXITCODE -ne 0) { throw "correct port rejected" }
  $bad = node $cli gate @flags --trace $trace --port-dir "$base-rust/mutant"
  if ($LASTEXITCODE -ne 1 -or $bad -notcontains "verdict: failed (divergence)") { throw "unexpected verdict" }
  $bad
}
```

The built CLI and MCP stdio server agreed on these local Windows runs with Node 22.23.5, Python 3.15.2 and rustc 1.100.1.

| Unit | Harvested + generated | Correct port | Mutant | First real mismatch |
| --- | --- | --- | --- | --- |
| `toFahrenheit` | 3 + 16 | 19 replayed, 0 differences | 14 differences | `100` produced 211 instead of 212 |
| `bucket` | 7 + 26 | 33 replayed, 0 differences | 11 differences | `(-7, 2)` produced −3 instead of −4 |

Start MCP with `node dist/rewa-cli.js mcp --approve --runs-dir <output>`. Use `list_pairs`, then `plan` with `pair` and `repoRoot`. Add `unit` and `configPath` for `record`. Pass its `tracePath` and the candidate's `portDir` to `replay` or `gate` with the same inputs. Require `accepted: true` and `verdict: "parity"`. For failures, inspect `failingCheck`, `buildTail` and the report at `reportPath`. Use `fuzz` with `seed` and `budget` for a fresh recording.

### Rust contract and limits

- Supported values are `bool`, `i64` (Python int or TS bigint), `f64` (Python float or TS number), `String`, `Vec<u8>` and nested homogeneous `Vec<T>`. Inputs may borrow strings and slices. String transport preserves UTF-8 and rejects lone surrogates. Float transport uses the binary64 bits. The engine applies the configured numeric comparison policy.
- Return an owned value or `Result<T, (&'static str, String)>`. Use the source error kind and message. Run `pairs --pair "python->rust"` or `pairs --pair "typescript->rust"` for the mappings. Message matching is opt-in. A panic, missing outcome or nonzero process exit fails comparison. Source timeouts and traces containing unrecordable entries cannot pass.
- Unsupported signatures include unions, optional or omitted parameters, marked mutable parameters, null, undefined, datetime, decimal, maps and sets. Inspect each plan row for errors. This path uses a standalone module with the standard library. Cargo manifests, dependency resolution, application state and cross-call histories are outside its scope.
- The case limit is 10 seconds, stdout is capped at 1 MiB and the encoded Rust outcome at 4 MiB. The runner exposes `TZ`, `REWA_LOCALE`, `REWA_INSTANT` and `REWA_SEED`. It cannot force native clock or randomness calls to use them. File effects, stderr and unmarked argument mutations are outside the comparison. Run trusted code only.
- Regression commands are `npm run typecheck`, `npm run build` and `npm test -- tests/pairs tests/adapters/rust.test.ts --maxWorkers=2 --minWorkers=1`. The CLI generation test supplies an offline completion and executes the resulting Rust code. The record, replay, fuzz and gate fixtures use no model.

### Rattle (experimental)

- `typescript->rattle` and `python->rattle` are experimental and unverified on a real Rattle toolchain. REWA has not built or run a port with Rattle (`github.com/anthropics/rattle`, research preview, written against commit `3237c14`). `pairs` and `list_pairs` show the note and never mark these pairs verified.
- The port is the Rust contract above: one standalone `port.rs` with the same Type_Map, Error_Map and wire. `src/adapters/lang/rattle.ts` fills `harness/rattle/runner.rs.tmpl` and runs `rattle build --unproved --edition runner/2021` against the library `.rti` files. There is no proof verdict (`--unproved`).
- Rattle runs only on x86-64 Linux. Set `REWA_RATTLE_HOME` to the `rattle/` folder of a bootstrapped checkout with `build/rattle` and `bazel-bin/library/<crate>/<crate>.rti`. `REWA_RATTLE` overrides the compiler path and `REWA_RATTLE_BUILD_TIMEOUT_MS` the build limit (default 15 minutes). The toolchain probe builds and runs `fn main() {}` once. On any other host, or when that fails, every gate stops on a missing `rattle` toolchain and never reports parity.
- Rust-dialect differences: integer casts truncate, float-to-integer casts saturate, overflow, division by zero and bad indexes panic, and a panic aborts with SIGILL without unwinding, so it is a missing observation. `HashMap::new()` has a fixed seed. Rattle's library methods win method lookup over a trait's, so the runner calls trait methods by path. Code that rustc accepts can still behave differently, so replay always runs the Rattle binary.
- Rattle is not a target of `review`, `check` or `verify`. The manual workflow `.github/workflows/rattle.yml` bootstraps Rattle on a large Linux runner and runs `tests/adapters/rattle.test.ts` and `tests/pairs/rattle.offline.test.ts` with the toolchain.

## Exit codes

0 passed, 1 failed, 2 usage, 3 incomplete, 4 invalid evidence. The JSON result names the reason in `failure.kind`. MCP `status: "ok"` means the tool ran, not that the candidate passed.
