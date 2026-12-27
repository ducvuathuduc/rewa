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
- `fresh` names the folders that each run gets as a new copy. REWA compares the files a program changes there.
- `normalize` removes expected differences: `crlf`, `timestamps` or `uuids`.

## Write the cases

Put one case on each line of `cases.jsonl`. Cover every option and every error message.

```json
{"name": "note", "args": ["data/note.txt"], "stdin": ""}
{"name": "no-file", "args": [], "stdin": ""}
```

A name holds letters, digits, dots, dashes and underscores. REWA names all wrong lines of the file at once.

## Read the answer

The first run also records the original. This is real output for a rewrite with a wrong exit code:

```text
REWA app replay   FAILED   1/2 cases matched in 362 ms
no-file   exit: 2 (source) vs 1 (candidate)
Detail    runs/app-20261226-154955-f68e62/replay.json
Receipt   runs/app-20261226-154955-f68e62/receipt.json
```

After the fix:

```text
REWA app replay   PASSED   2/2 cases matched in 106 ms
```

Exit code `0` means every case matched. `1` means a case differs. `3` means something could not be compared, and the output says why.

## After the original changes

Record it again:

```bash
rewa app record
```

When only your cases change, REWA asks the original again by itself.

REWA runs the original twice for each case. When the two runs give different answers, such as a printed date, the command exits with `3`. Add a normalizer or remove the changing value.

## What is compared

Exit code, stdout, stderr, and the files the program creates, changes or removes in the `fresh` folders. Stack traces are left out on both sides, because each language writes its own. The error and its message are compared. For speed and memory, use [`rewa measure`](../measure/). Files outside those folders are not compared.
