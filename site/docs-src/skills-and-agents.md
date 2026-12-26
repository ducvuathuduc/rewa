# Skills and agents

Catalog: 2 Skills, 1 Subagents

Every Skill and Subagent below is generated from the same templates for Claude Code, Codex and Cursor.

## Skills

| Name | Description | Claude Code | Codex | Cursor |
| --- | --- | --- | --- | --- |
| `rewa-port` | Port, convert, migrate, rewrite or translate code to another programming language, move a web app to another framework or upgrade a runtime. Checks that the new code behaves like the original. Covers functions, packages, libraries, services and command-line programs. Use when the user asks for any of these, before you write the port, and when the user asks whether a port is correct. Chuyển code hoặc cả repo sang ngôn ngữ khác, viết lại, chuyển đổi, nâng cấp, kiểm tra bản port. | `/rewa:rewa-port` | `$rewa-port` | `/rewa-port` |
| `rewa-gate` | Keep evidence for a port that other people must trust. Covers contracts, receipts that another person can replay, project manifests, the bundled review suites (date, escape, integer, float) and the Repair Guard. Use when the user asks for a receipt, a contract, a port review before merge, or repairs that must not break a passing case. To write or check a port, use the rewa-port Skill. | `/rewa:rewa-gate` | `$rewa-gate` | `/rewa-gate` |

## Subagents

| Name | Description | Claude Code | Codex | Cursor |
| --- | --- | --- | --- | --- |
| `parity-reviewer` | Independent review of a finished port with REWA. Checks the port on inputs its author has not seen and reads the code for stubs and answers written for single inputs. Use after a port passed and before it is merged. | `rewa:parity-reviewer` | Skills only in the Codex plugin | `parity-reviewer` |
