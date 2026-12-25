---
name: rewa-review
description: Review a trusted Go, Rust or Python port against a pinned JavaScript caller with a bundled REWA suite, then replay its receipt. The suites are date, escape, integer and float. Use when reviewing a migrated or rewritten function, reproducing a port mismatch, or verifying a repair before merge.
license: MIT
compatibility: Requires Node.js 22 or later, plus Go for target go, rustc or Cargo for target rust or cargo, and Python 3 for target python.
---

# Review a port with a bundled suite

Start this Skill as `/rewa-review` in clients that list Skills as commands, or by asking for the `rewa-review` Skill. For your own functions and contracts, use the `rewa-gate` Skill instead.

1. Identify the public function and the behavior the reviewer requires. Keep private challenges outside the candidate. Use a trusted checkout. Never grant execution approval, register a host or edit its settings silently.
2. With a REWA server started with `--approve`, call the `review` tool. Use `date` for Go, `escape` for all targets, `integer` for exact signed multiply-add on Rust, Cargo or Python, or `float` for Rust and Cargo. Go is the default. For `target: cargo` use the workspace root and select `member` by package name. Verify the root lockfile, sibling sources and vendored crates. Report coverage only for the selected API. For a standalone file use rust or python. Never fall back from a rejected crate to just one source file. Pass the candidate directory inside the server workspace.
3. Read `decision` and `exitCode`. A successful tool call may report failure. For Unicode-sensitive escape callers include reviewer cases with combining marks, variation selectors and joined emoji. Inspect table and sequence differences, crashes, effects and uncovered cases. Report an incomplete check as unresolved.
4. Reproduce a mismatch with the emitted test beside a disposable copy of the candidate. Keep the original test and run the same test on the repair. Do not edit the oracle or the approval manifest.
5. Run a new review after edits. Call the returned `replay.tool` with its exact `replay.arguments`. Require both `decision: passed` and `verified: true`. Report the checked files, inputs, platform and limits.
6. For multiple owner-pinned contracts use the `project` tool. A helper passing cannot certify its callers. A C# `handoff` is an unverified preview and requires independent original observations.
7. Rattle is not a `review` target. The `typescript->rattle` and `python->rattle` pairs of `list_pairs` are experimental and unverified on a real Rattle toolchain. They need x86-64 Linux with `REWA_RATTLE_HOME`. A missing `rattle` toolchain is unresolved, never passed.

Example MCP arguments:

~~~json
{"suite":"escape","target":"rust","candidate":"port","challenge":"cases/reviewer.json"}
~~~

When MCP is unavailable, the equivalent CLI is:

~~~sh
rewa review --suite escape --target rust --candidate port --challenge cases/reviewer.json --json
~~~

If `rewa` is not on PATH, run `npx -y rewa-agents review` with the same arguments. Use the returned `replayArgv` as an argument vector. Avoid parsing a shell string. Never send private inputs or receipts to a third party.

## Definition of done

Never report a port as correct unless `review` returns decision `passed` and its receipt replays with `verified: true`. Run `rewa doctor --task review-go`, `review-rust` or `review-python` when the decision is `incomplete`.
