---
title: How REWA works
summary: What REWA records, how the check decides, what a pass does not cover, and how it runs in your agent and in CI.
---

# How REWA works

REWA does not trust an agent's word that a port is done.
It records what the original answers, replays the same calls on the port, and compares every field.

This page says what REWA guarantees and what it does not.
It describes version 0.3.0-beta.9, read from the source on 2 January 2027.

## What REWA records

REWA records behaviour, not a description in words. For each call it stores the input and the observation.

| Recorded | Detail |
| --- | --- |
| Return value | Compared as an exact decimal. |
| Error | Kind and message. |
| Arguments changed in place | Every argument the function modified. |
| Printed output | Standard output of the call. |

Inputs come from five places:

1. Calls that the tests of the original already make.
2. Edge values per type, such as the empty string and the largest integer.
3. Numbers and texts written in the source code, each with one above and one below.
4. Equal values, and parts of a known text in swapped order.
5. Random values from a fixed seed.

A function usually receives 250 to 350 inputs. Time, time zone, locale and seed are pinned for the run.
Each input runs twice in two separate processes. If the two runs differ, REWA marks the function as not compared.

Whole programs are recorded as well. `rewa app` records a command-line program and `rewa http` records a web server. `rewa web` records each page flow in a browser.

Recordings are written into the run folder, never into the original.

## How the check decides

`rewa gate` runs eleven steps. The source files are named in [Architecture](https://github.com/ducvuathuduc/rewa/blob/main/docs/architecture.md).

| Step | What happens |
| ---: | --- |
| 1 | Read the command and find the language pair. |
| 2 | Ask for permission. Without `--approve` the gate stops before a compiler runs. |
| 3 | Check the compilers and runtimes. |
| 4 | List the public functions of the original. Functions with side effects are refused. |
| 5 | Choose the inputs. |
| 6 | Record what the original answers on them. |
| 7 | Build the port once and replay the recorded inputs on it. |
| 8 | Compare every case field by field. |
| 9 | Refuse a port that stubs, copies the answers or reads the harness. |
| 10 | Decide pass, fail or incomplete from measured facts alone. |
| 11 | Show the failure, with a few differing calls and a next step. |

Step 9 has four parts:

- **Stubs.** Markers such as `TODO` or `unimplemented` in a port file fail the gate.
- **Copied answers.** A table of hard-coded answers in the port fails the gate.
- **Harness reading.** Code that reads REWA variables, counts its own calls or opens trace files fails the gate.
- **Canary.** REWA replays up to 5 recorded calls with the expected answer changed. A port that returns the changed answer fails.

Step 10 is a pure function of measured facts, and no model output is an input.
If a required fact is missing, REWA exits with 1 or 3. It never exits with 0 in that case.

## What a pass does not cover

A pass is a check by tests, not a proof.

REWA never compares map order, standard error of a function, speed or memory. It does not check memory safety or foreign-function interfaces. A difference that depends on time or a network service can be missed. See [Limits](../limits/) for the full list.

The stub, table, harness and canary checks read the text of the port. They are heuristics.

## What stays apart

The original and the port run in a sandbox under the runs folder. That folder may not overlap the original's folder.
Every write and every program start must pass the guard. Each allowed action is appended to the run's audit log with a hash chain.

REWA itself cannot write into the original. Nothing stops the file tools of your agent from doing so today. A changed original becomes the baseline of the next check.

There is no undo command yet. The only way back is your own version control on the port folder.

## In your agent

`rewa setup` connects the agents it finds. For Claude Code it writes an MCP server entry, three skills, three sub-agents and a workflow.

The MCP server has five tools: `rewrite`, `plan`, `gate`, `compare` and `doctor`. Their descriptions take about 2,000 tokens of context.

The server starts without permission to run code. A tool that runs code answers with the terminal command, and your agent asks you for permission. See [MCP server](../mcp/).

## In CI

The GitHub Action runs one REWA command and returns its exit code. It accepts `check`, `project`, `review` and `app replay`. It cannot run `gate`, `rewrite`, `http`, `web` or `measure`. See [Exit codes and CI](../exit-codes/).

## What it costs

The checker uses no model tokens. The agent writes the code, so a rewrite costs the agent's own tokens plus the tool calls of REWA.

No benchmark measures how much REWA reduces thinking, quota or time for this version.
The one comparison with and without REWA is older. It ported four small npm packages to Go and Rust, with 14 runs alone and 12 runs with REWA.

| Measure | Agent alone | With REWA |
| --- | ---: | ---: |
| Ports that match on every call REWA tried | 7 | 10 |
| Ports with a difference nobody noticed | 7 | 2 |
| Finished ports | 14 | 12 |

That comparison gives no token or time numbers. Its result files are not in the repository.
Its README states that REWA adds tool calls, and can add time and tokens when the agent alone already writes a right port.
