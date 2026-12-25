---
name: rewa-gate
description: Check that ported, converted, migrated, rewritten or translated code behaves like the original, with the REWA gate. Records the original, checks the port, turns each mismatch into a native failing test, and verifies the receipt. Use when you port, convert, migrate, rewrite or translate code between languages. Also use when the user asks "is my port correct" or "does the Go version match". In Vietnamese, use it for kiểm bản port, kiểm tra bản port or so sánh bản chuyển đổi.
license: MIT
compatibility: Requires Node.js 22 or later and the toolchain of the language pair: Go for Go targets, Node.js and tsc for TypeScript targets, rustc for Rust targets, Python 3 for Python sources.
---

# Gate a port with REWA

Start this Skill as `/rewa-gate` in clients that list Skills as commands, or by asking for the `rewa-gate` Skill. It applies to one function or a set of owner-pinned functions. For a whole TypeScript package to Go, use the `rewa-package-port` Skill. For a bundled review suite, use the `rewa-review` Skill.

The loop is record, check, witness, native failing test, repair, verify. Run every step. Report each result as the tool printed it.

## 1. Pin the original

Keep the original source, the trace and the contract outside the directory you edit. Never edit them to make a case pass.

Record what the original returns, throws and prints:

```sh
rewa record --pair "typescript->go" --unit "src/dates.ts#addDays" --repo source --approve
```

`--repo` is the original checkout, a git repository with a commit. Run the commands from its parent directory, so the run directories stay outside both the checkout and the port. The command prints the trace file path. Add real inputs with `--fixture <file>` when the user has them. Over MCP, call the `record` tool with `pair`, `unit`, `configPath` and `repoRoot`. It needs a server started with `--approve`.

For a project with several functions, the owner writes a `rewa.project/1` manifest and gives you its SHA-256. Run the preflight first:

```sh
rewa project --manifest project.json --sha256 <owner digest> --preflight
```

Resolve every blocker it lists before the full run. Never compute the digest yourself from the checkout.

## 2. Check the candidate

```sh
rewa check --pair "typescript->go" --unit "src/dates.ts#addDays" --repo source --trace <trace file> --candidate port --json
```

With a contract file, run `rewa check --contract rewa.contract.json --candidate port --json`. Over MCP, call the `check` tool with the same contract and candidate. For one pair and unit you can also call the `gate` tool with `pair`, `unit`, `tracePath` and `portDir`.

Read `status` and the exit code: 0 passed, 1 failed, 3 incomplete. A tool call that succeeds can still report `failed`. An `incomplete` status means a toolchain or input was missing. Run `rewa doctor --task review-go` (or call the `doctor` MCP tool with `task`) and report the unit as unverified.

## 3. Turn each witness into a native failing test

Each entry of `witnesses` in the check result holds an `evidence` id, the `input`, the `expected` and the `actual` value. Page through a whole group:

```sh
rewa evidence show --id <evidence id> --run runs/<check run>
```

Write a test in the target language that calls the port with the witness input and expects the original output. Run it with the native test runner and confirm that it fails. Keep the test in the port's test suite.

## 4. Repair

Fix the port, not the test, the trace or the contract. Never add a branch that matches one witness input. Run the native tests, then run step 2 again until `status` is `passed`.

For a bundled suite repair loop, use the `rewa-repair-guard` Skill so a repair cannot break a case that already passed.

## 5. Verify the receipt

A passing check writes `receipt.json` in its run directory. Replay it with the host copy of the contract and the exact candidate:

```sh
rewa verify --receipt runs/<check run>/receipt.json --contract runs/<check run>/contract.json --candidate port --json
```

The one-unit check above writes its contract into the run directory as `contract.json`. Read `decision`. Over MCP, call the `verify` tool with the receipt, the contract and the candidate. Exit codes are 0 passed, 1 failed, 3 incomplete and 4 invalid.

## 6. Report

Tell the user the status, the receipt path, the native tests you added and what stays unchecked. Name the cases the trace covers. A pass covers the recorded cases only.

## Definition of done

Never report a port as correct unless `check` returns status `passed` and `verify` replays its receipt with decision `passed`.
At any other status, report each witness and the receipt or run path, and stop.
Take the result from the `check` and `verify` output only, never from your own reading of the code.

## Command-line programs

For a whole command-line program, check exit code, stdout, stderr and file effects instead of one function. The owner writes a `rewa.app/1` configuration with the source command, the candidate command, the cases file and the folders each run starts from:

```sh
rewa app record --config rewa.app.json
rewa app replay --config rewa.app.json --json
rewa app verify --receipt runs/<app run>/receipt.json
```

Read `decision`: exit 0 passed, 1 failed, 3 incomplete (an unstable or stale record), 4 invalid receipt. Over MCP, call the `app_replay` tool with `config` after the record exists. It needs a server started with `--approve`.

## How strong are the recorded cases

After a pass, run `rewa mutate --candidate port --contract <contract> --json` (or `--suite <suite>` for a bundled review). It plants small changes in a copy of the port and lists the ones the gate still passes. Add a recorded case for each survivor, or report it as unchecked.

## Before the first port on a machine

Run `rewa selftest` (MCP `selftest`, needs `--approve`). It plants wrong candidates and one correct candidate and shows whether REWA gives each the expected decision here. Exit 3 means a plant was skipped because its toolchain is missing.

## MCP tools

The `rewa` MCP server has these tools. For the gate loop: `list_pairs`, `plan`, `record`, `replay`, `fuzz`, `gate`, `check`, `verify` and `evidence_show`. For suites and projects: `review`, `guard`, `project` and `handoff`. For the machine and the evidence: `doctor`, `selftest`, `app_replay`, `parity_report`, `audit_verify` and `evidence_check`. The read-only tools run without approval. The others need the server's `--approve` start option. An approval field in the arguments is ignored.

## Language pairs

Each registered pair has a reference page with its toolchain, hazards and commands:

- `typescript->go`: [references/typescript-to-go.md](references/typescript-to-go.md)
- `python->go`: [references/python-to-go.md](references/python-to-go.md)
- `javascript->typescript`: [references/javascript-to-typescript.md](references/javascript-to-typescript.md)
- `python->typescript`: [references/python-to-typescript.md](references/python-to-typescript.md)
- `typescript->rust`: [references/typescript-to-rust.md](references/typescript-to-rust.md)
- `python->rust`: [references/python-to-rust.md](references/python-to-rust.md)

Run `rewa pairs` to list the pairs and `rewa pairs --pair "<pair>"` to print its type map and error map.

## When the CLI is not on PATH

Use `npx -y rewa-agents <command>` with the same arguments, for example `npx -y rewa-agents check --help`.
