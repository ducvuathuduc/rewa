# REWA documents

New here? Read the [project README](../README.md) first.

## Use REWA

| Page | Read it to |
| --- | --- |
| [Command reference](usage.md) | Look up a command, a flag or an exit code |
| [How REWA works](how-it-works.md) | See what REWA guarantees, what it records, and what it does not check |
| [Agents](agents.md) | Connect Claude Code, Codex, Cursor or another agent |
| [Rewrite a whole project](../site/docs-src/rewrite.md) | Rewrite a project part by part, with one sub-agent for each |
| [Upgrade](upgrade.md) | Move from an older version to 0.3.0-beta.9 |
| [TypeScript packages to Go](package-go.md) | Check a whole package, with its commands and HTTP service |
| [Project checks](project.md) | Require several contracts before a merge |

## Change REWA

| Page | Read it to |
| --- | --- |
| [Status](status.md) | See what is released and what blocks the next release |
| [Architecture](architecture.md) | Follow a gate through the source files, or add a language |
| [Benchmark plan](benchmark-plan.md) | See what is measured, how, and what is still open |
| [Roadmap](roadmap.md) | See what comes next |
| [Contributing](../CONTRIBUTING.md) | Set up a checkout and send a change |
| [Style guide](style-guide.md) | Write text for a page like this one |

## Results

| Page | Question |
| --- | --- |
| [Language matrix](../bench/language-matrix/README.md) | Does the gate work for every language pair? |
| [Gate accuracy](../bench/gate-accuracy/README.md) | Does it stop wrong ports and pass right ones? |
| [Rust mutants](../bench/rust-mutants/README.md) | Does it notice small changes in a real port? |
| [Agent comparison](../bench/agent-ab/README.md) | Does an agent do better with REWA? |

## Older material

- [Bundled review suites](../review/README.md): `rewa review` and its example ports.
- [Comparison with an upstream engine](parity-with-upstream.md) from an earlier version.
