<div align="center">

<img src="site/assets/rewa.png" alt="REWA" width="104" height="104">

# REWA: Rewrite Anything

**Change the language and keep the behavior.**

Ask your agent to port a function, rewrite a module, or upgrade Node.js. REWA compares both versions and turns a changed result into a test you can keep.

[![GitHub stars](https://img.shields.io/github/stars/ducvuathuduc/twinport?style=flat-square&logo=github)](https://github.com/ducvuathuduc/twinport)
[![Node.js runtime](https://img.shields.io/badge/node-22%2B-333333?style=flat-square)](#quickstart)
[![MIT license](https://img.shields.io/badge/license-MIT-414141?style=flat-square)](LICENSE)
[![Follow on X](https://img.shields.io/badge/X-%40vtech_studio-202020?style=flat-square)](https://x.com/vtech_studio)

<p>English · <a href="README.vi.md">Tiếng Việt</a></p>

<a href="#quickstart"><img alt="Get started" src="https://img.shields.io/badge/Get%20started-171717?style=for-the-badge" height="40"></a> <a href="https://rewriteanything.tech/"><img alt="Docs" src="https://img.shields.io/badge/Docs-414141?style=for-the-badge" height="40"></a> <a href="https://rewriteanything.tech/docs/benchmark/"><img alt="Benchmark" src="https://img.shields.io/badge/Benchmark-16151c?style=for-the-badge" height="40"></a>

<br />

<img src="site/assets/claude-date-fns.gif" alt="Claude Code uses REWA to repair the date-fns Go port and verify the result" width="900">

<sub>Claude Code repairs the date-fns Go port · Recorded terminal output, idle time shortened</sub>

</div>

## What REWA catches

A Rust port of HTML escaping matched **224 out of 224** recorded examples. Then REWA called it twice with the same input.

| Call | Input | Result |
| --- | --- | --- |
| First | `<b>A&B</b>` | `&lt;b&gt;A&amp;B&lt;/b&gt;` |
| Second | `<b>A&B</b>` | `<b>A&B</b>` |

The cache returned raw HTML on a hit. REWA reduced the failure to those two calls and wrote a [Rust regression test](bench/upstream-compare/rust-hh/rewa_regression.rs). It reproduced the bug and passed on the corrected implementation.

## Quickstart

With [Node.js](https://nodejs.org/en/download) 22 or later, run this in your project.

```bash
npx rewa-agents setup
```

Choose your agent, confirm the files to update and restart the agent. [Installation guide](https://rewriteanything.tech/docs/install/) · [Live preview](https://preview.twinport.pages.dev/)

## Use with your agent

**Port a TypeScript package**

> Use REWA to port this repository to Go. Implement the library and CLI in go-port/, keep the source intact and test both versions end to end.

The [package workflow](docs/package-go.md) generates tests from the original TypeScript. Claude Code implements the Go port. For trusted HTTP services, REWA can run the original with installed dependencies and compare it with the generated executable. Check the supported layouts and limits before running local code.

**Try the demo with your agent**

> Run `npx rewa-agents demo` in a fresh folder. Show the input that changes, the expected and actual values, and the path to the passing receipt.

**Repair the date-fns port from the recording**

> In this REWA checkout, copy review/date/bad into a fresh port folder. Run the date suite against the copy. Fix only the Go formatter. Replay the new receipt and show me the diff.

[Copy a prompt for your project](https://rewriteanything.tech/docs/getting-started/#prompts) · [Recording notes](examples/review-history.md#date-fns-repair)

**Move a hot path to Rust**

> Use REWA to port our HTML escaping function to Rust. Check repeated inputs and emoji. Save a regression test for any difference.

**Upgrade Node.js**

> Run the original on Node 22 and 24. Compare my patch on Node 24. Show me which changes come from the runtime.

**Review an agent’s repair**

> Keep the working version of the Go port. Try the new implementation against the same inputs and tell me if it changes any answers.

[Explore agent integrations](https://rewriteanything.tech/docs/catalog/) · [Try a guided example](https://rewriteanything.tech/docs/getting-started/)

## Review your own Go port

For a Go package implementing the bundled escape contract, place the source in `port/` and run

```bash
npx rewa-agents review --suite escape --candidate ./port
```

For a ready-to-run example, try `npx rewa-agents demo` with Go installed. It checks a broken port, runs the generated test and replays the repair.

## How REWA works

1. **Record the original.** Capture the answers and errors your callers depend on.
2. **Try the rewrite.** Let your agent build the candidate in a separate directory.
3. **Replay the calls.** Check each case alone and in sequence. Reduce a difference to a repeatable example.
4. **Verify the repair.** Rerun the recorded check on the files you plan to merge.

## What is supported

| Task | Start here |
| --- | --- |
| Check one function, or a set of owner-pinned functions, against recorded source behavior | `rewa record`, `rewa check`, `rewa verify` · [gate Skill](skills/rewa-gate/SKILL.md) |
| Compare every export and CLI of a TypeScript package from caller observations | `rewa repo`, `rewa project` · [package workflow](docs/package-go.md) |
| Check a whole command-line program: exit code, stdout, stderr and file effects | `rewa app record`, `rewa app replay`, `rewa app verify` |
| Review Go, Rust, Cargo and Python implementations of the bundled suites | `rewa review` · [Language guides](https://rewriteanything.tech/docs/language-pairs/) |
| Keep a repair from breaking a case that already passed | `rewa guard accept` |
| Measure how strong the recorded cases are: plant small changes in a passing candidate and list the ones the gate still passes | `rewa mutate` |
| See which recorded answers changed in the source since recording, for a function trace or an app record | `rewa drift`, `rewa app drift` |
| See that REWA catches planted wrong candidates on this machine | `rewa selftest` |
| Check which toolchains a task needs | `rewa doctor --task review-go` (also `review-rust`, `review-python`, `project`, `hooks`) |
| Compare a Node.js upgrade with a code change | [Runtime upgrades](docs/upgrade.md) |
| Compare original, reconstructed and translated behavior | [REA handoff](docs/upgrade.md#separate-a-reconstruction-error-from-a-translation-error) |

A case REWA cannot run or refuses to compare is reported as `incomplete` (exit 3), never as passed. The Repair Guard compares case by case by default: it rejects a repair that fails any case the retained candidate passes. `--retention count` compares failure counts only. `check`, `project`, `review` and `app replay` also write JUnit XML (`--junit`) and SARIF 2.1.0 (`--sarif`) for CI.

The MCP server (`npx rewa-agents mcp`) has 19 tools, including `check`, `verify`, `evidence_show`, `review`, `guard`, `project`, `doctor`, `selftest` and `app_replay`. Tools that write a new run (`record`, `replay`, `fuzz`, `gate`, `review`, `guard`, `project`, `check`, `selftest`, `app_replay`) need write approval, which the server takes only as a start option. `verify` needs none; it reruns a passed receipt into its own directory under the runs directory. Agent hooks are opt-in: `rewa setup --hooks`. [Agent setup](docs/agents.md)

## Evidence

The adaptive schedule reached the same decisions as the full schedule on **31 Go candidates** with **11,312 fewer calls**. Both accepted all six correct controls. [Methods and full results](https://rewriteanything.tech/docs/benchmark/)

On the offline gate-accuracy corpus of 67 labeled candidates, REWA gave the expected decision on 59. It passed none of 42 wrong candidates and failed none of 22 correct ones. Two wrong Go candidates whose faulty statement no scheduled call ran were reported incomplete instead of passed, and the 6 Rust items were incomplete because rustc could not link on the test machine. [Gate accuracy](bench/gate-accuracy/README.md)

<details>
<summary>Explore four cases</summary>

### Rust: catch a cache hit

<a href="bench/upstream-compare/README.md"><img src="review/brand.svg" alt="Two calls expose an HTML escaping bug" width="720"></a>

Compare the recorded gate with the two-call witness. [Read the case study](examples/review-history.md#rust-cache)

### date-fns: check the date range

<a href="https://github.com/ducvuathuduc/twinport/blob/5f15ae9222a44d8387e40a01f5101986a94c4d77/docs/evidence/pairs/ts-go/isValid/legacy-port-caught/README.md"><img src="https://raw.githubusercontent.com/ducvuathuduc/twinport/5f15ae9222a44d8387e40a01f5101986a94c4d77/docs/assets/readme/caught.png" alt="Left, go test output for a Go port of isValid: 5 of 5 of its own tests pass. Right, the gate on the same port: 118 cases replayed, 10 divergences, each a large float where the original returns false and the port returns true." width="540" /></a>

The port passed its own tests. Replaying the original inputs found a range check it needed. [Read the case study](examples/review-history.md#range)

### Calendar dates: go back to year one

<a href="https://github.com/ducvuathuduc/twinport/blob/5f15ae9222a44d8387e40a01f5101986a94c4d77/examples/date-fns-isvalid/README.md"><img src="https://raw.githubusercontent.com/ducvuathuduc/twinport/5f15ae9222a44d8387e40a01f5101986a94c4d77/docs/assets/readme/isvalid-parity.png" alt="Left, the agent reports that StepFun step-5 wrote the Go port in one LLM call and found 0 divergences in 126 cases; the port checks that a timestamp is within 8640000000000000. Right, the gate output: verdict parity, 126 case runs replayed with zero divergences." width="540" /></a>

A caller supplied a valid date outside the first trace. [Read the case study](examples/review-history.md#year)

### Callers: follow the changed result

<a href="https://github.com/ducvuathuduc/twinport/blob/5f15ae9222a44d8387e40a01f5101986a94c4d77/docs/assets/readme/relate-path.svg"><img src="https://raw.githubusercontent.com/ducvuathuduc/twinport/5f15ae9222a44d8387e40a01f5101986a94c4d77/docs/assets/readme/relate-path.svg" alt="A terminal reading the Relate store read-only in a new process. For caller format, callee isValid at format/index.ts line 370, the corrected port is at parity with 0 of 118 divergences, and the legacy port failed with 10 of 118, including 1e21 where the source returns false and the target true." width="540" /></a>

Trace a date-formatting call back to the value that changed. [Read the case study](examples/review-history.md#caller)

</details>

## Documentation

[Docs](https://rewriteanything.tech/) · [CLI examples](https://rewriteanything.tech/docs/parity-engine/) · [Developer guides](docs/README.md) · [Agent context](https://rewriteanything.tech/llms-full.txt)

<details>
<summary>What a passing review covers</summary>

## Limitations

Each receipt describes the inputs, call order, code and runtime that were checked. Add your own caller sequences before a release. Run trusted code only. A function-level check covers the recorded cases of that function; a package or app check covers the observations and cases you supplied. [Execution guide](https://rewriteanything.tech/docs/safety/)

</details>

## Contributing

Bring a real example, the expected answer and a small port that changes it. [Contributing guide](CONTRIBUTING.md)

## License

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
