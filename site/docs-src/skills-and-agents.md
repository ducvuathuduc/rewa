---
title: Skills, agents and hooks
summary: What setup adds to your coding agent, how to call each Skill, and how the hooks keep a long rewrite going.
---

# Skills, agents and hooks

Catalog: 4 Skills, 3 Subagents

Your coding agent learns REWA from these files. `rewa setup` installs `rewa-rewrite`, `rewa-port`, `rewa-setup` and the Subagents. The plugins add `rewa-gate`, and those for Claude Code and Codex add the hooks.

## Skills

A Skill starts by itself when your request matches it. You can also call it by name.

| Name | What it is for | Claude Code | Codex | Cursor |
| --- | --- | --- | --- | --- |
| `rewa-rewrite` | Rewrite, port, convert or migrate a whole project to another language, such as Rust, Go, TypeScript, Java or C#. Plans, hands each part to an agent and compares all with the original, including functions, the program, its server and pages. Use when the user says "use REWA to rewrite this project in Rust", or wants an app, service, library, command-line tool or codebase converted. For one function or file, use the rewa-port Skill. | `/rewa:rewa-rewrite` | `$rewa-rewrite` | `/rewa-rewrite` |
| `rewa-port` | Port, convert, migrate, rewrite or translate code to another programming language, move a web app to another framework or upgrade a runtime. Checks that the new code behaves like the original. Covers a function, a file, a library and any finished port. Use when the user asks for any of these, before you write the port, and when the user asks whether a port is correct. For a whole project, use the rewa-rewrite Skill. | `/rewa:rewa-port` | `$rewa-port` | `/rewa-port` |
| `rewa-gate` | Keep evidence for a port that other people must trust. Covers contracts, receipts that another person can replay, project manifests, the bundled review suites (date, escape, integer, float) and the Repair Guard. Use when the user asks for a receipt, a contract, a port review before merge, or repairs that must not break a passing case. To write or check a port, use the rewa-port Skill. | `/rewa:rewa-gate` | `$rewa-gate` | `/rewa-gate` |
| `rewa-setup` | Connect, install, remove or set up REWA for a coding agent. List the agents REWA supports, change a REWA setting, or find out why a REWA hook did not run. Covers the `rewa setup`, `rewa doctor` and `rewa config` commands. Use when the user asks to connect, install or remove REWA for a coding agent. Use it when the user asks which agents REWA supports or how to change a REWA setting. Use it when the user asks why a REWA hook did not run. Kết nối, cài đặt, gỡ cài đặt hoặc đổi cài đặt REWA cho agent, hoặc kiểm tra vì sao hook REWA không chạy. | `/rewa:rewa-setup` | `$rewa-setup` | `/rewa-setup` |

## Subagents

Each one has a single job and a fresh context, so a large project never has to fit into one conversation.

| Name | What it does |
| --- | --- |
| `rewa-porter` | Writes one part of a larger rewrite and checks it against the original until it matches. Use one for each line that `rewa rewrite next` prints, with that line as its whole task. |
| `rewa-scout` | Records what a program does before it is rewritten, so that the new version can be compared with it. Covers command-line programs, HTTP servers and web pages. Use one for each program that `rewa rewrite start` names. |
| `rewa-reviewer` | Independent review of a finished rewrite or port with REWA. Checks it on inputs that its writers have not seen, and reads the code for stubs, hidden errors and answers written for single inputs. Use after everything passed and before the new version replaces the old one. |

`rewa setup` installs them for Claude Code, Codex, Cursor, Gemini CLI, Grok Build and OpenCode.

## The workflow for Claude Code

`/rewa:rewrite rust` rewrites the project of the current folder in Rust. It plans the parts, records the original, keeps six writers at work, compares the finished program and asks a reviewer.

## Hooks

The plugins for Claude Code and Codex have three hooks. They only read the progress of an open rewrite, and do nothing in any other project. A hook that checks a port runs only in a project that you allowed with `rewa setup --hooks`. A check builds and runs the code of that project.

| Hook | What it does |
| --- | --- |
| Session start | Tells a new or shortened session how far the rewrite is and how to go on. |
| Subagent stop | Sends a writer back once more when its part is neither checked nor blocked. |
| Stop | Keeps the leading agent at work while it can hand out parts and the last round brought progress. |
