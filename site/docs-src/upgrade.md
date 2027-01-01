---
title: Upgrade
summary: Move from version 0.2 or any 0.3.0-beta to the newest one. Run setup again and check your ports.
---

# Upgrade

## From 0.3.0-beta.8

Update the command, run setup again and restart your agent. Setup now installs a third skill, `rewa-setup`.

```bash
npm install --global rewa-agents@latest
npx -y rewa-agents setup
```

Nothing changed for ports. The home screen has a command palette, a status footer and terminal effects. `rewa config set motion reduced` turns the effects off.

New commands: `rewa config`, `rewa config validate`, `rewa skills list` and `rewa cache show|clear`. `rewa setup --list` and `rewa init --app`, `--http` or `--web` are new too. `rewa doctor` now also checks the setup state, the allowed hook projects and the configuration files.

## From 0.3.0-beta.7

Update the command, run setup again and restart your agent. This version replaces the package that npm served as 0.3.0-beta.7, which was packed from an older tree.

Nothing changed for ports. Two things changed for setup:

- The older `twinport`, `twinport-mcp` and `migration-agent` commands are no longer installed. Use `rewa`, `rewa-agents` and `rewa-mcp`.
- `rewa setup --hooks` without a mode prints what `.rewa/hook.json` asks for. It asks before it allows a manifest, so a script has to pass `--hook-manifest <file> --hook-sha256 <digest>` for one.

## From 0.3.0-beta.5

Update the command, run setup again and restart your agent.

```bash
npm install --global rewa-agents@latest
npx -y rewa-agents setup
```

What changed for ports:

- A Node or Go run has a memory limit: 2 GB of heap for Node and a soft limit of 2 GiB for Go. A function that needs more fails instead of slowing the computer down. `REWA_NODE_MAX_OLD_SPACE_MB` and `REWA_GO_MEMORY_LIMIT` change them.
- A TypeScript port writes `number` again for a whole number whose range a JavaScript number holds. `bigint` stays for a Python `int` and for other integers beyond 2^53. Nothing needs to be planned again for an open rewrite.
- A struct that has `Default` keeps its own default when the original leaves a field out. A port with a wrong `Default` fails again.

## From 0.3.0-beta.4

Update the command, run setup again and restart your agent. Nothing else changed for ports. The gate no longer calls a port a hard-coded table when the original itself holds those constants.

```bash
npm install --global rewa-agents@latest
npx -y rewa-agents setup
```

## From 0.3.0-beta.3

Update the command, run setup again and restart your agent. Then check your ports again. REWA compares more now, so a port that passed before can fail or be incomplete.

```bash
npm install --global rewa-agents@latest
npx -y rewa-agents setup
```

What changed for ports that passed before:

- The gate refuses a port that is a stub, keeps a small table of the original's recorded answers, or reads the harness. The harness is a `REWA_*` variable, a call counter or a trace file. It also replays a few recorded calls with a changed expected answer. A port that fails these checks ends with exit code 1.
- A function that changes files or a database, starts programs or uses the network is no longer called with values that REWA made up. The run names it and stops.
- `rewa app` compares the files each program writes in its home folder and its temp folder. A program that writes a file there that the port does not now differs. Records of `rewa app` are made again once, by the next check.
- Limits stated in comments, docstrings and the README, such as "at most 100", are tried as inputs. A port that only matches other values can fail.
- An untyped whole number is now tried as an integer. A Python default argument is passed to a port parameter that requires a value. A Node `Buffer` parameter gets a real `Buffer`. Some right ports that differed before pass now.

The rewrite check lists every reason for what no call compared. For an open rewrite, nothing needs to be planned again.

## From 0.3.0-beta.2

Update the command, run setup again and restart your agent. Then check your ports again. REWA compares more now, so a port that passed before can fail or be incomplete.

```bash
npm install --global rewa-agents@latest
npx -y rewa-agents setup
```

What changed for ports that passed before:

- A public field declared in the constructor of a TypeScript class is part of what an object shows. The port needs a public field or a getter for it.
- Methods of objects that a public function returns or a public field holds are no longer internal. A port that lacks them fails.
- A port that lacks a parameter of an untyped original never passes.
- A static or class method of a Python class is only compared with the method of the same type in the port. It may also be compared with a function such as `point_parse`.
- `__str__` of a Python class is compared with `Display` (`to_string`), `toString` or `to_s`. The other operators are named as not compared.
- Extra cases of `rewa app` and `rewa http` now include numbers at the edge, rare letters and variables of the environment. A port that only matches the old cases can fail.
- A function or method of the port that nothing can call is no longer a difference. The run ends incomplete with exit code `3` and names the type. A CI job that treated exit code `1` as this case now gets `3`.

The plan of a rewrite leaves out code that users of the package do not get. For an open rewrite, run this once; it adds what the new plan finds and keeps what is written:

```bash
rewa rewrite start --to rust --approve
```

`--only .` brings back files that the plan left out.

The hint for a missing Python library names the package (`PyYAML` for `yaml`) and mentions `pyproject.toml`.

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
