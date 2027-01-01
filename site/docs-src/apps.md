---
title: Programs in any language
summary: Compare two command-line programs by arguments, input, files, exit code and output. No language support is needed.
---

# Programs in any language

`rewa app` runs the original program and the rewrite on the same cases and compares what they do from the outside.

```bash
rewa app replay
```

It reads `rewa.app.json` in the current folder. `--config` names another file. Use it for a whole command-line program, or for a language that `rewa gate` does not know.

> [!WARNING]
> `rewa app` runs the commands in the configuration as they are written. Use it for programs you trust.

## Describe the two programs

Create `rewa.app.json`. This example compares a Node.js program with its Python rewrite.

```json
{
  "schema": "rewa.app/1",
  "source": { "run": ["node", "wc.js"] },
  "candidate": { "run": ["python", "wc.py"] },
  "fresh": ["data"],
  "cases": "cases.jsonl",
  "normalize": ["crlf"]
}
```

- `source` is the original and `candidate` is the rewrite. Add a `build` command to `candidate` when it must be compiled.
- `fresh` names the folders that each run gets as a new copy. REWA compares the files in that copy after each run. It also compares the files that the program writes to its home folder and its temp folder. Temp files are compared by content, so random names do not matter.
- `normalize` removes expected differences: `crlf`, `timestamps` or `uuids`.
- `env` sets variables for both programs, such as `{"NO_COLOR": "1"}`. Inside `source` or `candidate`, it sets them for one program, and those win.

## Write the cases

Put one case on each line of `cases.jsonl`. Cover every option and every error message.

```json
{"name": "note", "args": ["data/note.txt"], "stdin": ""}
{"name": "no-file", "args": [], "stdin": ""}
```

A name holds letters, digits, dots, dashes and underscores. REWA names all wrong lines of the file at once.

For bytes that are no text, write `stdinBase64` in place of `stdin`:

```json
{"name": "latin-1", "args": [], "stdinBase64": "Y2Fm6SAxCg=="}
```

A case can set its own `env`. Those values win over the `env` of the configuration:

```json
{"name": "wide", "args": [], "env": { "COLUMNS": "40" }}
```

## Read the answer

The first run also records the original. This port matches in every recorded case, and still differs:

```text
REWA app replay   FAILED   2/2 cases and 20/22 extra cases matched in 1771 ms
2 of 22 extra cases differ, although all recorded ones match
note+12   with data/note.txt without a last line end: stdout line 1: "1 3 data/note.txt" (source) vs "2 3 data/note.txt" (candidate)
note+17   with data/note.txt with the byte E9, which is not UTF-8: exit: 0 (source) vs 1 (candidate)
Look at one: rewa app replay --case note+12
When no user does this, a person can leave it out: "ignore": {"extra": ["input without a last line end","input that is not UTF-8"]} in rewa.app.json
Not compared in 13 extra cases: the words of an error. They count when a recorded case has that error.
Detail    runs/app-20261227-123318-c34e20/replay.json
Receipt   runs/app-20261227-123318-c34e20/receipt.json
```

After the repair:

```text
REWA app replay   PASSED   2/2 cases and 22/22 extra cases matched in 1374 ms
Not compared in 13 extra cases: the words of an error. They count when a recorded case has that error.
```

Exit code `0` means every case matched. `1` means a case differs. `3` means something could not be compared, and the output says why.

## Extra cases

REWA makes more cases from yours and runs both programs on them. Each run gets a fresh folder.

```bash
rewa app replay --extra 1000
```

`--extra` sets the number, and `--extra 0` makes none. Without it, REWA runs up to 300, as many as the original answers in a few seconds. The same record always gives the same cases.

| What changes | Kinds |
| --- | --- |
| The value of an option or an argument | `an empty value`, `a blank value`, `a long value`, `special letters in a value`, `a number in another form`, `a number at the edge` |
| An option | `an option without its value`, `an option twice`, `an option in another form`, `an unknown option`, `two options together` |
| Standard input, or a file that an argument names | `empty input`, `input that ends inside of a character`, `input without a last line end`, `input with other line ends`, `input with a byte order mark`, `input with a zero byte`, `input that is not UTF-8`, `a long line in the input`, `a number at the edge in the input`, `special letters in the input` |
| Files | `a missing file`, `a folder in place of a file`, `special letters in a file name`, `an output file that exists` |
| Environment variables | `a variable in the environment` |

REWA also puts numbers at the edge, such as `9007199254740993` and `1e999`, and rare letters such as `İßǅ`, in option values and input. It changes variables that the source reads, such as `process.env.COLUMNS`, and variables that a recorded case sets.

Exit code, standard output and files must be the same. Three things belong to a language and not to your program:

- The words of an error count only when a recorded case has the same error. Record one case for each message that your users need.
- When the original ends with an error that it does not catch, any failure of the port is enough.
- Each language shows a byte that is no text in its own way. REWA does not compare that sign.

A case does not count when the original does not end, prints too much or changes its answer. The result says how many there were. No extra cases run while more than half of your own cases differ.

### Repeat one case

```bash
rewa app replay --case note+12
```

```text
REWA app replay   FAILED   note+12 differs in 442 ms
Case        note with data/note.txt without a last line end
Arguments   ["data/note.txt"]
File        data/note.txt has the bytes of runs/app-20261227-123322-e22a08/cases/note+12.files/data/note.txt
Exit code   original 0, port 0
stdout of the original:
  1 3 data/note.txt
stdout of the port:
  2 3 data/note.txt
Differs:
  stdout line 1: "1 3 data/note.txt" (source) vs "2 3 data/note.txt" (candidate)
```

### Leave a kind out

A person can leave out kinds that no user needs. Every result names them.

```json
"ignore": { "extra": ["an unknown option"] }
```

```text
Not tried, as rewa.app.json says: an unknown option
```

### What REWA never tries

- It changes no case that names an absolute path, a parent folder or an address.
- It changes no case with a command such as `delete` or `deploy` when that case changed no file in its folder.
- It never removes an option, because `--dry-run` may hold a program back.
- It leaves options such as `--port`, `--url` and `--token` as they are.
- It gives no empty name to a folder or to a file that the program writes.

These rules read names and recorded effects. For a program that can do harm in other ways, use `--extra 0`.

## After the original changes

Record it again:

```bash
rewa app record
```

REWA asks the original once for each old case and keeps the answer when it is the same. New and changed cases run twice.

```text
REWA app record   COMPLETE   3/3 cases recorded in 592 ms
1 earlier answer was kept, because the original still gives it. --fresh records every case again.
The original has another answer now in 2 cases: note, again
Record   .rewa/app-record/record.json
```

When only your cases change, or the `fresh` folders get new files, `rewa app replay` records what is missing by itself. When another file changed, it stops and names the file:

```text
REWA app replay   INCOMPLETE   0/3 cases matched in 24 ms
the record is stale: data/note.txt changed. When that is meant, run rewa app record --config rewa.app.json
```

REWA sees the files that the command names and the files in the `fresh` folders. After a change in any other file of the original, run `rewa app record` yourself. You can stop it at any time: the next run keeps the finished cases.

REWA runs several cases at the same time. When they disturb each other, for example over a port, it runs each one alone and says so.

When two runs of a case give different answers, such as a printed date, the command exits with `3`. Add a normalizer or remove the changing value.

## What is compared

Exit code, stdout and stderr are compared. The files the program creates, changes or removes are compared too. REWA looks at the copy of the `fresh` folders, at its home folder and at its temp folder. Temp files are compared by content, not by name. Stack traces and warnings of a runtime are left out on both sides, because each language writes its own. The error and its message are compared. A warning of the program itself keeps its words. For speed and memory, use [`rewa measure`](../measure/). Files outside those folders are not compared.

[`rewa gate`](../gate/) compares functions. It does not see what a whole program prints to stderr or writes to files. It does not see the order of a map or the layout of its output. `rewa app` compares those.
