---
title: Rewrite a whole project
summary: Name the new language. REWA splits the project, your agent gives each part to a sub-agent, and every part is compared with the original.
---

# Rewrite a whole project

Tell your coding agent what you want:

```text
Use REWA to rewrite this project in Go.
```

REWA splits the project into parts. Your agent gives each part to a sub-agent. A part is done when it answers like the original.

## What happens

1. **Plan.** REWA reads the project and puts its packages in order. Each package comes after the ones it uses. It also creates the empty project in the new language.
2. **Record.** REWA names each program, server and set of pages. What the original does there is recorded before anybody writes new code.
3. **Write.** One sub-agent writes one part. Its brief holds the files, the declarations and the calls that behave differently in the new language.
4. **Check.** REWA calls the functions of that part in both versions and shows each call that differs.
5. **Finish.** REWA compares the whole program with the original and writes a report.

The original stays as it is. The new version grows in a folder of its own, such as `go/` or `rust/`.

## Start with your agent

[Setup](../install/) adds the skill `rewa-rewrite` to your agent. It starts by itself when you ask for a rewrite.

In Claude Code with the REWA plugin, one command keeps several writers at work side by side:

```text
/rewa:rewrite go
```

[Skills, agents and hooks](../skills-and-agents/) shows how to call it in Codex and Cursor.

## Start by hand

```bash
rewa rewrite start --to go
```

This small shop has five packages:

```text
shop in Go: 5 packages in 4 waves. The packages of one wave can be written at the same time.
  TypeScript 6 files, 57 lines
  REWA found 8 functions and compares each of them with the port.
```

`rewa rewrite next` prints the parts that can be written now. Each line is the task of one writer.

```text
0 of 5 packages done. 2 can be written now:
  rewa rewrite brief round   # 1 file, 8 lines, 2 functions
  rewa rewrite brief labels  # 1 file, 3 lines, no function to call
```

## Check one part

```bash
rewa rewrite check round --approve
```

`--approve` allows REWA to run the code of both versions. This part rounds the wrong way:

```text
✗ 2 of 2 functions differ   typescript -> go   956 cases   11.2 s

✗ cents   60 of 326 cases differ
    cents(2.675)   original returns 2.68, port returns 2.67
✗ money   90 of 630 cases differ
    money(-64.4, "")   original returns "-64.40", port returns "-64.41"
```

After the repair:

```text
✓ round passed: 2 of 2 functions match the original in 954 calls, 10.2 s.
```

A writer that is stuck names the reason, and the others go on:

```bash
rewa rewrite block round --why "needs the exchange rates of the bank"
```

## Check the finished project

```bash
rewa rewrite check --all --approve
```

```text
✓ PASSED   shop in Go does what the original does in every compared case

5 of 5 packages done, 8 functions compared in 4,560 calls, 18.2 s.
Only compiled, nothing in them was called: labels, main

The finished program:
  shop (command): passed
```

The full report is `.rewa/rewrite/report.md`. It names what was compared and what was not.

## Backend and frontend

You can rewrite the server and keep the pages. Name the folder of the server:

```bash
rewa rewrite start --to go --only server
```

Then compare its answers with [`rewa http`](../http/), and open the same pages with [`rewa web`](../web/). The pages must show the same with the new server.

## Large projects

- Begin with one folder: `--only packages/core`.
- Close the computer when you like. `rewa rewrite status` shows the progress, and `rewa rewrite next` goes on.
- A part whose writer is gone is free again after two hours.
- `rewa rewrite note "<decision>"` tells every later writer what you decided.

Progress is stored in `.rewa/rewrite/` inside the project.

## What a pass means

REWA found no difference in anything it tried. It cannot try everything, so read the list of parts that were only compiled. [Limits](../limits/) explains the rest.
