---
title: CLI reference
summary: Run REWA from your terminal or let your agent choose the command. Start with a demo, then check a candidate against your own inputs.
---

# CLI reference

```bash
npx rewa-agents --help
```

## Review

Compare a candidate with the original and reduce the first mismatch to a regression test.

```bash
npx rewa-agents review --help
```

| Option | What it selects |
| --- | --- |
| `--suite` | `escape`, `date`, `integer` or `float` |
| `--target` | `go`, `rust`, `cargo` or `python` for a compatible suite |
| `--candidate` | Directory containing your implementation |
| `--member` | Package in a Cargo workspace |
| `--challenge` | Reviewer cases and required sequences |
| `--schedule full` | Complete call schedule |
| `--json` | Structured result for automation |

[Try a complete example](../getting-started/#catch-a-cache-bug).

## Verify

For a bundled review, use the printed `review --verify` command with the same suite, target and candidate. For a project contract, use `check` to create the receipt and `verify` to replay it. Use `evidence show` to inspect a group of differences.

## Guard

For the Go escape example, save a copy outside the port. Reuse the same directory on the next attempt.

```bash
npx rewa-agents guard accept ./port --suite escape --store ./repairs
```

The result includes the retained path and score. Check the receipt for a passing result before merging.

A new attempt is kept only when it fails no case that the stored copy passes and no failure count rises. A repair that fixes two cases but breaks a third is rejected with `broken.count`, up to three short samples and `broken.detail`, a file under the store with every broken case. Pass `--retention count` (MCP `retention: "count"`) to compare failure counts only, as releases before 0.2.0-beta.3 did. The mode belongs to the store, so use a new store to switch. A store written by beta.2 is migrated on first use by scoring its stored copy once.

## Project

Run several contracts from one manifest. Pin its digest before reviewing changes. Each passing result gets an independent replay. Add `--preflight` to list what blocks the run (missing or empty oracles, uncovered entries, missing candidates or source checkouts) without running any code; it exits 0 when ready and 3 when blocked.

```bash
npx rewa-agents project --help
```

## Command-line apps

Check a whole program by what it does: exit code, stdout, stderr and the files it creates, changes or removes. Write a `rewa.app/1` configuration with the source command, the candidate command, the folders each run starts from and a JSONL file of cases.

```bash
npx rewa-agents app record --config rewa.app.json
npx rewa-agents app replay --config rewa.app.json
npx rewa-agents app verify --receipt runs/app-ID/receipt.json
```

`app record` runs the source twice per case and exits 3 when the two runs differ; add `timestamps`, `uuids` or `crlf` to `normalize` when the difference is expected. `app replay` builds the candidate once, runs every recorded case in a fresh folder and exits 0, 1 or 3. `app verify` recomputes the receipt's digests (exit 4 when one changed; the reason says stale when the source moved on) and replays a pass again. `app drift --config rewa.app.json` runs the source and the candidate on every recorded case, also on a stale record, and lists each case whose answer changed: source changed, candidate still old, both differ, or a candidate regression. It exits 0 without drift and 1 with drift.

## Drift

`npx rewa-agents drift --pair <pair> --unit <unit> --repo <source> --trace <trace>` records the source again on exactly the inputs, zones and locales of a trace, under its pinned environment, and lists each recorded case whose answer changed, with the old and the new answer. Add `--candidate <dir>` to check the candidate against both recordings: the verdict says whether it is still old, follows the changed source, differs from both or regressed. `--out <file>` keeps the new recording. It exits 0 without drift, 1 with drift and 3 when the source could not be recorded again. `verify` of a receipt whose source changed stays `invalid` and says the receipt is stale.

## Mutation testing

`npx rewa-agents mutate --candidate port --suite escape` (or `--contract <file>` for `check`) copies a candidate that passes, plants one small change at a time (a flipped comparison, `+` for `-`, an integer one higher, `true` for `false`, `&&` for `||`) and runs the same gate on each copy. A change the gate still passes survived: no recorded case tells it apart. Add a case for each survivor, or confirm the change is equivalent. It exits 0 when every mutant was killed, 1 when one survived and 3 when the run was incomplete. Your files are never changed.

## Self test and toolchains

`npx rewa-agents selftest` plants wrong candidates and one correct candidate and runs each through REWA. It exits 0 when every plant got its expected decision, 1 when one was missed and 3 when one was skipped for a missing toolchain. `npx rewa-agents doctor --task review-go` checks only what a task needs (also `review-rust`, `review-python`, `project`, `hooks`) and exits 5 when something is missing.

## CI reports and known failures

`check`, `project`, `review` and `app replay` take `--junit <file>` and `--sarif <file>`. Writing them never changes the exit code. `check --known-failures <jsonl> --known-sha256 <digest>` lists the failing cases an owner already accepted; the status stays `failed`. `coverage --contract <file>` lists comparison constants in the code that no recorded case reaches at c-1, c or c+1, and can write fixture lines for them.

## Upgrade

Give REWA two Node executables, two standalone JavaScript modules and a JSON array of inputs. Each module reads the array from stdin and prints one result per input in a JSON array.

```bash
npx rewa-agents upgrade --help
```

Read `runtime` for changes caused by Node, `code` for changes introduced by the rewrite, and `endToEnd` for the result a caller sees.

On Windows, try the command below with `node22.exe` and `node24.exe` in the current folder. Save `[1.0001,2]` in `inputs.json`. For a runtime-only comparison, use this same program in both `original.mjs` and `candidate.mjs`.

```js
import { readFileSync } from "node:fs";
const values = JSON.parse(readFileSync(0, "utf8"));
const convert = x => typeof Float16Array === "function"
  ? new Float16Array([x])[0] : x;
console.log(JSON.stringify(values.map(convert)));
```

```bash
npx rewa-agents upgrade --old-node ./node22.exe --new-node ./node24.exe --original original.mjs --candidate candidate.mjs --inputs inputs.json
```

On Node 22.23.5 and 24.24.0, the first value changed from `1.0001` to `1`. The code comparison stayed empty. The command exits with code 1 to flag the runtime change.

## Handoff

Start from a reconstructed C# billing rule. An optional REA Evidence record identifies its origin. Supply observations from all three programs to compare the original, reconstruction and Go target.

```bash
npx rewa-agents handoff --help
```

With the supported `Recovered.cs` template in the current folder, preview the Go translation and the inputs to measure.

```bash
npx rewa-agents handoff --source Recovered.cs
```

## Record and replay

Use these commands for your own [language pair](../language-pairs/). Open the command's help for its required files and flags.

| Command | Action |
| --- | --- |
| `init` | Create a run configuration |
| `pairs` | Inspect available pairs and type mappings |
| `plan` | Identify functions to move |
| `record` | Capture the original answers, exceptions and output |
| `replay` | Run the candidate on the same inputs |
| `fuzz` | Generate edge cases and reduce differences |
| `gate` | Decide whether the recorded cases match |
| `port` | Generate and check a port with a configured model |
| `report` | Read the comparison report |
| `audit verify` | Verify a run's audit log |
| `bench` | Compare benchmark runs |

To reuse an existing recording, choose the Rust Anything or Go Anything engine. For the escape example, REWA can import unary string calls and replay their order.

## Find affected callers

Use `graph build` to index a contract and its recorded runs. Use `graph next` to prioritize callers, or `graph query` for a read-only query.
