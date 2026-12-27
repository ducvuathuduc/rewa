---
title: Upgrade
summary: Move from version 0.2 or 0.3.0-beta.1 to the newest one. Run setup again and check your ports.
---

# Upgrade

## From 0.3.0-beta.1

Update the command, run setup again and restart your agent. Then check your ports again. REWA compares more now, so a port that passed before can differ.

For an open rewrite, run this once. It adds the functions that this version finds and keeps what is written:

```bash
rewa rewrite start --to rust --approve
```

The rest of this page is for people who used version 0.2.

## Update

Run setup again. It replaces the old skills and the server entry.

```bash
npx -y rewa-agents setup
```

Restart your agent. If you installed the command, update it too:

```bash
npm install --global rewa-agents@latest
```

## Check your scripts

| Before | Now |
| --- | --- |
| Exit code `2` had several meanings | `2` means only a wrong command line. An incomplete check is `3` |
| One check for each function | `rewa gate` checks the whole package. Remove the loop, or keep `--unit` for one function |
| The full result on the screen | A short summary on the screen, and every differing call in `.rewa/last/report.md` |

All codes are on [exit codes and CI](../exit-codes/).

## Check your agent settings

- The MCP server now offers five tools: `rewrite`, `plan`, `gate`, `compare` and `doctor`. Add `--tools all` to get the older ones.
- There are three skills now: `rewa-rewrite` leads the rewrite of a project, `rewa-port` writes one function or library, and `rewa-gate` checks a port with receipts. `rewa-review`, `rewa-go` and the other old skills are gone.
- `rewa plan` needs `--approve` for a C#, PHP or Ruby original, because listing the functions runs code.

## A port that passed may now differ

The check compares more than before, so it can find a difference that was always there:

- The text of an error that the original wrote itself.
- Values around the numbers in the source, equal values and swapped parts of known texts.
- Answers that depend on earlier calls.

Public classes that no call can reach are now named as not checked. The result is then incomplete instead of passed.

## New

- Java, Kotlin, C#, PHP, Ruby, C++ and Dart, as originals and as ports.
- Go and Rust as originals. Rust and Python as ports of every original.
- `rewa rewrite` for whole projects, `rewa http` for web servers and `rewa measure` for speed, memory and size.
- `rewa plan`, `rewa web` and `rewa doctor`.

[All languages and pairs](../language-pairs/)
