# Skills and agents

Catalog: 4 Skills, 6 Subagents

Every Skill and Subagent below is generated from the same templates for Claude Code, Codex and Cursor.

## Skills

| Name | Description | Language pair | Claude Code | Codex | Cursor |
| --- | --- | --- | --- | --- | --- |
| `rewa-gate` | Check that ported, converted, migrated, rewritten or translated code behaves like the original, with the REWA gate. Records the original, checks the port, turns each mismatch into a native failing test, and verifies the receipt. Use when you port, convert, migrate, rewrite or translate code between languages. Also use when the user asks "is my port correct" or "does the Go version match". In Vietnamese, use it for kiểm bản port, kiểm tra bản port or so sánh bản chuyển đổi. | all pairs | `/rewa:rewa-gate` | `$rewa-gate` | `/rewa-gate` |
| `rewa-review` | Review a trusted Go, Rust or Python port against a pinned JavaScript caller with a bundled REWA suite, then replay its receipt. The suites are date, escape, integer and float. Use when reviewing a migrated or rewritten function, reproducing a port mismatch, or verifying a repair before merge. | all pairs | `/rewa:rewa-review` | `$rewa-review` | `/rewa-review` |
| `rewa-repair-guard` | Accept a repair to a ported function only when it breaks no case the best earlier candidate passed, with the REWA Repair Guard. Keeps the best candidate by digest across repair attempts. Use when you fix a failing port in several attempts or when a fix for one case may break another. Also use before you hand back a repaired port. | all pairs | `/rewa:rewa-repair-guard` | `$rewa-repair-guard` | `/rewa-repair-guard` |
| `rewa-package-port` | Port a whole TypeScript package to Go and verify it with REWA. Inventories the package exports, subpaths and bins, generates Go tests from recorded TypeScript calls, and verifies the Go module with an independent caller. Use when the user asks to port, convert, migrate, rewrite or translate a TypeScript package, library or CLI to Go. | all pairs | `/rewa:rewa-package-port` | `$rewa-package-port` | `/rewa-package-port` |

## Subagents

| Name | Description | Language pair | Claude Code | Codex | Cursor |
| --- | --- | --- | --- | --- | --- |
| `planner` | REWA planner for every language pair. Reads a module through the REWA MCP tools and returns its units in dependency order with the clock, locale and randomness reads marked. Use before a port starts. | all pairs | `rewa:planner` | Skills only in the Codex plugin | `planner` |
| `recorder` | REWA recorder for every language pair. Records what one source unit returns, throws and prints into a trace file through the REWA record tool, for a later check and verify. Use when a unit needs a trace before its port. | all pairs | `rewa:recorder` | Skills only in the Codex plugin | `recorder` |
| `porter` | REWA porter for every language pair. Writes the target-language code for one recorded unit and finishes only when the REWA check passes and verify replays its receipt. Use when a unit has a trace file and needs its port. | all pairs | `rewa:porter` | Skills only in the Codex plugin | `porter` |
| `parity-reviewer` | REWA parity reviewer for every language pair. Checks a finished port with the REWA check, replays its receipt with verify, and flags stubs and case-specific branches. Use before you accept a port. | all pairs | `rewa:parity-reviewer` | Skills only in the Codex plugin | `parity-reviewer` |
| `numeric-auditor` | REWA numeric auditor for every language pair. Runs seeded fuzzing on numeric edges and lists each integer, division, rounding and float divergence with its shrunk input. Use when a port does arithmetic. | all pairs | `rewa:numeric-auditor` | Skills only in the Codex plugin | `numeric-auditor` |
| `safety-reviewer` | REWA safety reviewer for every language pair. Checks a port run for secret reads, unapproved writes, network calls and a broken audit chain. Use before a patch artifact leaves the machine. | all pairs | `rewa:safety-reviewer` | Skills only in the Codex plugin | `safety-reviewer` |
