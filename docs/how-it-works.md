# How REWA works

This page answers what REWA guarantees when a coding agent rewrites a project, what it records, and what it does not check.
It also says how REWA runs inside an agent, in CI, and what a run costs.
Every claim names the file that implements it.

"Today" means version 0.3.0-beta.9, read from the source on 2 January 2027.
The last section lists the protections that do not exist yet.

## The short answers

| Question | Answer |
| --- | --- |
| What keeps an agent from converting code wrongly? | REWA does not trust the agent's word. It records what the original answers, replays the same calls on the port and compares every field. |
| Does it record the behaviour of a function? | Yes. It records return values, errors, arguments changed in place and printed output for 250 to 350 inputs per function. It records no description in words. |
| Is the check a proof? | No. It is a test over the inputs REWA generated. Section 5 lists what it never compares. |
| Can the agent cheat the check? | REWA refuses ports that stub, copy the answers or read the harness. These checks read the port's text, so they are heuristics. |
| Can the original be changed? | REWA's own commands cannot write into it. Nothing stops the agent's own file tools today. |
| Can I go back after a wrong step? | There is no undo command today. Use your own version control. |
| Does REWA save thinking, quota and time? | Not measured for this version. Section 10 gives what exists. |

## 1. What REWA promises

REWA rewrites a project in another language and checks that the new version behaves like the original.
The check runs no model: `src/engine` executes both programs and compares their answers.

A port passes only when all of these hold (`decideVerdict` in `src/engine/parity-gate.ts`):

- the port builds;
- at least one recorded call was replayed;
- no replayed call differs;
- no port function gave two different answers to the same call;
- no recorded call was left out;
- the original did not fail on every call;
- the recording was not changed since it was made.

If one condition fails, REWA does not exit with 0.
It exits with 1 for a difference or a build failure, and with 3 when something could not be compared.
Section 5 lists the inputs and behaviours that REWA does not look at.

## 2. What REWA records

REWA records behaviour, not a description in words.
For each call it stores the input and the observation:

| Recorded | Detail |
| --- | --- |
| Return value | Under the numeric policy: exact decimal, with a last-digit tolerance only where the original uses powers or sine. |
| Error | Kind and message. The message is compared when the original wrote it itself. |
| Arguments changed in place | Every argument the function modified. |
| Printed output | Standard output of the call. |

Inputs come from five places (`src/engine/source-inputs.ts`, `edge-set.ts`, `fuzzer.ts`):

1. Calls that the tests of the original already make.
2. Edge values per type, such as empty strings, zero and the largest integer.
3. Numbers and texts written in the source code, each with one above and one below.
4. Equal values, and parts of a known text in swapped order.
5. Random values from a fixed seed, with a default budget of 200.

A function usually receives 250 to 350 inputs. Answers larger than 512 KB are left out and counted.
Time, time zone, locale and seed are pinned for every run.
Each input runs twice in two separate processes. If the two runs differ, REWA marks the function as not compared.

Whole programs are recorded as well:

| Kind | What a case holds | Code |
| --- | --- | --- |
| Command-line program | Arguments, standard input, exit code, standard output, standard error, files | `src/rewa/app` |
| Web server | Request and answer: status, headers, cookies, redirects, body, files | `src/rewa/http` |
| Web application | Each checkpoint: URL, title, accessibility tree, DOM, API calls, page errors | `src/rewa/web` |

Recordings are written into the run folder, never into the original (`src/engine/sandbox.ts`).

## 3. The loop for a function or library

`rewa gate --repo <original> --port-dir <port> --approve` runs eleven steps.

| Step | What happens | Code |
| ---: | --- | --- |
| 1 | Read the command and find the language pair, from `--pair` or by detection. | `src/adapters/detect.ts` |
| 2 | Ask for permission. Without `--approve` the gate exits with 3 before a compiler runs. | `src/engine/sandbox.ts`, `src/guard.ts` |
| 3 | Check the compilers and runtimes. A missing tool stops the gate with 3 and names the fix. | `src/adapters/registry.ts` |
| 4 | List the public functions of the original. Functions with side effects are refused before anything is called. | `src/engine/side-effects.ts` |
| 5 | Choose the inputs of step 2 above. | `src/engine/fuzzer.ts` |
| 6 | Record what the original answers on those inputs. | `src/engine/recorder.ts` |
| 7 | Build the port once and replay the recorded inputs on it. A differing generated input is shrunk to a small witness. | `src/engine/replayer.ts`, `shrinker.ts` |
| 8 | Compare every case field by field, with no early stop. | `src/engine/differ.ts` |
| 9 | Refuse a port that stubs, copies the answers or reads the harness. | `src/verifier/stub-gate.ts`, `src/rewa/guard.ts` |
| 10 | Decide pass, fail or incomplete from measured facts alone. | `src/engine/parity-gate.ts` |
| 11 | Show the failure: a summary, a few differing calls, what was not compared, and a `Next:` line. | `src/toolkit-cli/gate-summary.ts` |

Step 9 has four parts:

- **Stubs.** Markers such as `TODO`, `unimplemented` or `panic!("todo")` in a port file fail the gate.
- **Copied answers.** A table of hard-coded answers in the port fails the gate.
- **Harness reading.** Code that reads REWA variables, counts its own calls, opens trace files or changes the time zone fails the gate.
- **Canary.** REWA replays up to 5 recorded calls with the expected answer changed (an integer by 1,000,003, a string with a prefix, a boolean flipped). A port that returns the changed answer read the answers and fails with exit 1.

Functions whose code, or whose reachable calls, write files or a database, start programs or use the network are never called with made-up inputs (step 4).

## 4. The loop for a whole project

`rewa rewrite` splits the project into packages and hands one package to each writer sub-agent.
All state is on disk under `.rewa/rewrite/`, so a run resumes after an interruption:

| File or folder | Holds |
| --- | --- |
| `plan.json` | The packages and their files. It does not change after `start`. |
| `state.json` | Which package is open, taken, passed or blocked, and by whom. |
| `briefs/` | The brief of each package. |
| `good/<package>/` | The last files of a package that compiled. |
| `checks/<package>/` | The report and build log of the last check. |
| `stage/` | The private copy in which a check builds the port. |
| `notes.md`, `skipped.json`, `known.json` | Notes, skipped parts and known differences, each with a reason. |
| `log.jsonl` | Every state change. |

The limits of one run are constants in `src/rewrite`:

| Limit | Value |
| --- | ---: |
| Attempt at which a writer starts a package over | 3 |
| Attempt at which a writer sets a package aside | 6 |
| Rounds of the final check | 5 |
| Writer agents per run | 150 (900 when passed as an argument) |
| Writers at the same time | 6 (16 at most) |
| Lines of one brief | 150 |
| Hours before a taken package is free again | 2 |

A whole project counts as passed only when all of these hold (`sumUp` in `src/rewrite/finish.ts`):

- no package fails to build;
- no package differs;
- no blocked package still has a difference;
- every finished program part passes;
- no route, command or option is unrecorded;
- no language of the project is unread;
- no library is uncovered.

## 5. What REWA does not check

This list is the honest boundary of a pass. The full list is in `site/docs-src/limits.md` and the README.

- A pass is a check by tests, not a proof. Inputs that did not run are not checked.
- Map order, standard error of a function, and files a function writes are never compared. `rewa app`, the TypeScript-to-Go package check and `rewa http` compare files.
- Speed and memory are not part of the gate. `rewa measure` compares them after a pass.
- Class methods are compared only when the original is TypeScript, JavaScript or Python and the port is Rust.
- Functions REWA cannot call (closures, regular expressions, functions that return a function) are listed as not checked.
- A difference that appears only after thousands of calls, or that depends on time or a network service, can be missed.
- Memory safety, lifetimes and foreign-function interfaces are not checked.
- A rewrite that leaves a planned file in the old language is not detected.
- The stub, table, harness and canary checks are heuristics on the port's text and on at most 5 simple calls.
- A receipt has no signature and does not name its author.
- REWA does not prove that REWA itself is right.

## 6. Where files are written, and what stays apart

REWA keeps the three kinds of files apart:

| What | Where |
| --- | --- |
| Rewrite state | `.rewa/rewrite/` in the project |
| Last gate report | `.rewa/last/report.md` and `report.json` |
| Recordings | `.rewa/app-record`, `.rewa/http-record`, `.rewa/web-record` |
| Engine runs and audit logs | `~/.rewa/runs/<run id>/` |
| Build cache | `REWA_CACHE_DIR`, else the cache folder of your user |
| Setup state | `~/.rewa/setup-v1/` |
| Settings | `~/.rewa/settings.json`, `.rewa/settings.json`, `.rewa/settings.local.json` |

The engine runs the original and the port in a sandbox under the runs folder. The sandbox may not overlap the original's folder.
Every write and every program start must pass the guard (`src/guard.ts`). The guard denies:

- writes outside the sandbox;
- `rm -rf`;
- `git push`, `commit`, `checkout`, `switch` and `restore` on the original;
- reads of `.env`, `*.pem`, `*credentials*`, `*.key` and `id_rsa`;
- network access to hosts that the run did not allow.

Each allowed action is appended to the run's `audit.jsonl` with a hash chain, so a changed entry is detected.

A whole-project rewrite has two more rules:

- A writer works in the port folder, in the files of its own package. `rewrite brief <package>` marks the package as taken, and a second writer is refused.
- State changes run under a lock and replace files atomically. A check builds in a private copy under `stage/`, not in the port folder.

Not enforced today:

- **The original is not read-only for the agent.** Only the brief, the skill and the reviewer prompt ask the agent to leave it alone. A changed original becomes the new baseline of the next check.
- **There is no per-file lock.** A file that no package planned is assigned to a package by its name prefix only.

## 7. Going back after a wrong step

There is no undo, revert or rollback command today. The rewrite commands are `start`, `next`, `brief`, `check`, `status`, `note`, `block` and `map`.
REWA takes no snapshot of the port before a writer's turn or before a check.

What exists:

- `good/<package>/` holds the last files of a package that compiled. No command copies them back; you can copy them by hand.
- `rewrite brief <package> --again` takes a package over again. `rewrite start --again` re-plans and keeps the files already written. Neither reverts code.
- The repair guard (`rewa guard accept`) keeps the best candidate in its own store. It hands over the path and restores nothing.
- `rewa setup --uninstall` undoes setup. It restores the agent's files byte for byte.

The only real undo today is your own version control on the port folder. REWA never commits or restores the port.

## 8. Inside a coding agent

`npx -y rewa-agents setup` connects the agents it finds. For Claude Code it writes:

- an MCP server entry named `rewa` in `~/.claude.json`;
- three skills in `~/.claude/skills/` (`rewa-rewrite`, `rewa-port`, `rewa-setup`);
- three sub-agents in `~/.claude/agents/` (`rewa-scout`, `rewa-porter`, `rewa-reviewer`);
- the workflow `rewa-rewrite.js` in `~/.claude/workflows/`.

The plugins (`plugins/`) add a fourth skill, `rewa-gate`, and hooks.

**The MCP server.** `rewa mcp` speaks over standard input and output. Its five tools are `rewrite`, `plan`, `gate`, `compare` and `doctor`.
Their descriptions take about 2,000 tokens of the agent's context (`tests/mcp/tool-budget.test.ts`).
The server starts without permission to run code. A tool that runs code answers with the terminal command, and the agent asks you for permission.
Adding `--approve` to the server's arguments lets those tools run. An approval field inside a tool call is removed and logged; it grants nothing.

**The workflow.** `/rewa:rewrite <language>` runs four phases without stopping: Plan, Rewrite, Finish, Review.
It exists for Claude Code only. On other hosts the lead agent repeats `rewa rewrite next` and `check` itself.

**Hooks.** The plugin hooks are off until you ask for them. When on, Claude Code must continue when a check fails at the end of a turn.

REWA is not a sandbox. The original and the port run with your permissions and can read files and use the network.
Run untrusted code in a container or a virtual machine that holds no secrets.

## 9. In CI

The GitHub Action in `action.yml` runs one REWA command and returns its exit code.

| Input | Meaning |
| --- | --- |
| `version` | The REWA version to run. Default: 0.3.0-beta.9. |
| `command` | One of `check`, `project`, `review`, `app replay`. |
| `args` | The arguments of the command, split on spaces. There is no shell quoting. |
| `junit` | JUnit file to write. Default: `rewa.junit.xml`. |
| `sarif` | SARIF file to write. Default: `rewa.sarif`. |

The Action cannot run `gate`, `rewrite`, `http`, `web`, `measure` or `mcp`. In CI today, REWA verifies a port that is already written; it does not write one.
`rewa project` runs several contracts before a merge. Keep its manifest digest in protected settings, as `docs/project.md` describes.

Treat every exit code other than 0 as "not passed":

| Code | Meaning |
| ---: | --- |
| 0 | Passed. Everything compared is equal and nothing was left out. |
| 1 | The port differs, or it does not build. |
| 2 | The command line or a configuration file is wrong. |
| 3 | Incomplete. Nothing differs, but something could not be compared. |
| 4 | A receipt or an audit log is not valid. |

The repository's own CI (`.github/workflows/ci.yml`) runs the tests on Ubuntu and Windows in three shards, then the catalog, claim, README, leak, hygiene, secret, evidence and site checks, the bundled benchmarks, and a smoke run of the packed tarball.
macOS runs on a schedule and is not a release gate.

## 10. What a run costs

REWA's checker uses no model tokens. The agent does the writing, so the cost of a rewrite is the agent's own cost plus REWA's tool calls.
REWA keeps the agent's side small by design:

- five MCP tools with short descriptions;
- a brief of at most 150 lines per package (`src/rewrite/brief.ts`);
- three differing calls per function in JSON output, with the full list in `.rewa/last/report.md`;
- hooks that read only the last 4 MB of the transcript;
- the limits of section 4;
- a second `rewrite check --all` that reuses packages that did not change (0.9 s instead of 9.4 s on the sample project, per `site/docs-src/rewrite.md`).

**No benchmark in the repository measures how much REWA reduces thinking, quota or time for this version.**
The one comparison with and without REWA is older (`bench/agent-ab/README.md`): four small npm packages ported to Go and Rust, 14 runs alone and 12 with REWA.

| Measure | Agent alone | With REWA |
| --- | ---: | ---: |
| Ports that match on every call REWA tried | 7 | 10 |
| Ports with a difference nobody noticed | 7 | 2 |
| Finished ports | 14 | 12 |

That README gives no token or time numbers, and its result files are not in the repository.
It states that REWA adds tool calls and can add time and tokens when the agent alone already writes a right port.

## 11. Numbers in the repository

These numbers were read from the benchmark documents on 2 January 2027. They were not measured again for this page.

| Benchmark | Result | Scope |
| --- | --- | --- |
| Language matrix | 110 of 110 right ports passed, 990 of 990 planted mistakes named, 0 wrong ports passed, 983,093 calls compared | Nine small hand-written functions, written by the REWA authors |
| Time of one gate | Median 22.4 s for nine functions | 20-core Windows laptop, 5 gates at once |
| Gate accuracy | 51 of 53 wrong ports stopped, 0 wrong ports passed, 29 of 29 right ports passed, 2 undecided | 85 items that REWA was repaired with |
| Rewritten projects | 45 of 45 set-ups match, 5 of 10 whole checks pass | Ten real projects rewritten in Rust |
| Speed and size of those ports | 3.1x to 24x faster, 4x to 55x smaller | No baseline arm, no token or time counts |
| Time of one agent per project | 40 to 100 minutes | One Windows 11 laptop |

## 12. Not yet

These protections are planned and do not exist in 0.3.0-beta.9:

- an undo and rollback for the port, with a checkpoint before each writer's turn;
- a digest of the original before and after a rewrite, so that a changed original fails the check;
- a guard that denies a write to the original or to another package's file, for hosts that support such a hook;
- the one-command rewrite on hosts other than Claude Code;
- a measurement of tokens and time with and without REWA on real projects;
- a load-speed check for web applications;
- more than one framework pair for web applications: today only react to solid exists, as an experiment;
- a skill and sub-agent library beyond the four skills and three sub-agents.
