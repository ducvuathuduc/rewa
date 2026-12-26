# Rust mutants

Does the gate notice a small change in a real port? This test takes a right Rust port of the npm package [`compare-versions`](https://www.npmjs.com/package/compare-versions), changes one place at a time and gates each copy. No model takes part.

## Result

| Measure | Result |
| --- | ---: |
| Changed ports | {{MUTANTS_TOTAL}} |
| Stopped by the gate | {{MUTANTS_CAUGHT}} |

The change that passed is on line 50 of the port. It empties the name that the port gives to an error type. Rust has no standard error types, so REWA compares the text of an error and not that name. The [result file](results/2026-12-26.json) lists every change.

## How it works

1. A script picks places in `src/lib.rs` with a fixed seed and makes one copy of the port per change.
2. A set of calls that REWA does not know shows which copies answer differently from the original. Copies that behave the same are left out, because no check can tell them apart.
3. `rewa gate` checks each remaining copy against the TypeScript original. A copy counts as stopped when the gate does not pass one of the public functions.

These are the kinds of change:

| Change | Example |
| --- | --- |
| Empty text | `">"` becomes `""` |
| Turned condition | `if major_len == 0` becomes `if !(major_len == 0)` |
| Number plus one | `0` becomes `1` |
| Arithmetic | `+` becomes `-` |
| Comparison | `==` becomes `!=` |

## Run it

You need a Rust compiler that can link.

```bash
npm run build
node bench/rust-mutants/run.mjs --parallel 3
```

`mutants.json` holds the changed lines, so every run gates the same copies. `--out <file>` writes the result to a file. The script exits with 0 when the right port passed and every changed one was stopped.

## Try it on your own port

`rewa mutate` does a similar test on your own port. It plants small changes in a port that passed and lists the ones that the check still passes:

```bash
rewa mutate --help
```

## Limits

- One package with five public functions, one port and one seed.
- Small changes in one place are not the mistakes that a person or a model makes. They show how closely the inputs cover the code.
- The inputs of the gate were improved after an earlier run of this test, so the result is not a blind one.
