---
title: Check a port
summary: Run one command to compare every public function of a port with the original, and learn what each answer means.
---

# Check a port

`rewa gate` runs the original and the port on the same inputs and lists every call that differs.

```bash
rewa gate --repo . --port-dir rust-port --approve
```

`--repo` is the original and `--port-dir` is the port. REWA reads both folders and finds the language pair itself. `--approve` allows it to run the two programs on your computer.

Write the whole port first. Then check it in one run, fix every listed difference and run the same command again.

> [!NOTE]
> The examples write `rewa`. If it is not installed, write `npx -y rewa-agents` instead.

## Read the answer

The first line holds the result. The examples below are real output from a package with two functions and a Rust port.

### Passed

```text
✓ PASSED   2 of 2 functions match   typescript -> rust   570 cases   2.6 s

Nothing was left unchecked. Generated and test inputs only: this is strong evidence, not a proof.
```

Exit code `0`. Every public function was compared and no call differed.

### Differs

```text
✗ 1 of 2 functions differs   typescript -> rust   570 cases   2.7 s

✗ cardTitle   85 of 308 cases differ
    cardTitle("Crème brûlée")   original returns "Crème brûlée", port returns "Crème brûlé…"

✓ 1 matches: joinTags

Next: fix cardTitle in rust-port/src/lib.rs, then run the same command again.
Every differing call: .rewa/last/report.md   Data: .rewa/last/report.json
```

Exit code `1`. REWA shows one differing call for each function. Read `.rewa/last/report.md` for the others. Use `.rewa/last/report.json` in a script.

Here the port measured the title in bytes. An accented letter takes two bytes, so a short title looked too long.

### Does not build

```text
✗ The port does not build, so nothing was compared   typescript -> rust   2.3 s

    error[E0308]: mismatched types
     --> src/lib.rs:4:16
```

Exit code `1`. The full compiler output is in `.rewa/last/build.txt`.

### Incomplete

```text
! INCOMPLETE   double matches, 1 not checked   typescript -> go   277 cases   2.8 s

! not checked: Counter   not a function; compare its value in a native test

✓ 1 matches: double

Next: nothing to fix from this result. Report the names above as unchecked, or cover them with tests in the port.
```

Exit code `3`. Nothing differs, but REWA could not compare everything. Each missing name comes with its reason. "Not checked" is not a pass.

## What is compared

- The returned value.
- For a method of a class in a Rust port: what the object shows after the call, through its getters and public fields.
- The thrown error: its closest class in the other language, and its text when the original wrote that text itself.
- Arguments that the function changes in place.
- Text printed to stdout.
- Answers that depend on earlier calls. REWA then also runs both sides in one process, in order.

## Methods of a class

REWA compares classes of TypeScript and Python originals with Rust ports. It makes an object, calls other methods first, and then compares the method:

```text
✗ LruCache.keys   9 of 659 cases differ
    new LruCache().put("", 0.0).put("a", 1.0).get("").keys()   original returns ["a", ""], port returns ["", "a"]
```

The result shows the shortest calls that lead to the difference. In other languages, a class is named as not checked.

## Numbers beyond 64 bits

Whole numbers of Python and Ruby have no limit, those of most other languages do. A port that stops with an error at that point is right. A port that goes on with a wrong number for ordinary input is not.

## Where the inputs come from

- Calls found in the tests of the original.
- Edge values for each parameter type.
- Numbers and texts written in the source, and the values one below and one above each number.
- Days that date code gets wrong, such as `1900-02-29`, when the function reads dates.
- Equal values and swapped parts of known texts.
- Random values from a fixed seed. A second run on the same files uses the same inputs.

A function usually gets 250 to 350 inputs. 200 of them are random by default.

> [!TIP]
> Some functions reject almost every generated input, such as a parser. Add one test to the original that calls the function with a valid value. REWA reads that call.

## Useful options

| Option | What it does |
| --- | --- |
| `--pair "typescript->rust"` | Names the languages when REWA cannot tell them apart |
| `--unit cardTitle` | Checks one function |
| `--budget 1000` | Sets the number of random inputs for each function |
| `--seed 7` | Chooses other random inputs |
| `--json` | Prints the result as one JSON document |

Run `rewa gate --help` for the full list.

## Next steps

- [Every exit code, and how to use the check in CI](../exit-codes/)
- [What the check does not cover](../limits/)
