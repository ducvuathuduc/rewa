# Gate accuracy

Does REWA stop wrong ports, pass right ones and refuse what it cannot decide? Each item is a port with a known answer. No model takes part.

## Result

| Measure | Result |
| --- | ---: |
| Items | {{GATE_ITEMS}} |
| Wrong ports stopped | {{GATE_WRONG_CAUGHT}} of {{GATE_WRONG}} |
| Wrong ports that passed | {{GATE_WRONG_PASSED}} |
| Right ports that passed | {{GATE_RIGHT_PASSED}} of {{GATE_RIGHT}} |
| Right ports rejected | {{GATE_RIGHT_FAILED}} |
| Could not be decided | {{GATE_UNDECIDED}} |

An item that REWA cannot decide counts as neither stopped nor passed. The result files are in `results/`.

## The items

`corpus.json` holds every item with its files, the command and the expected answer. The items were collected while REWA was built. They include every wrong port that once passed.

| Kind | What runs |
| --- | --- |
| `gate` | `rewa gate` on a whole package, with ports written by a coding agent and ports of a sample library |
| `check` | `rewa record`, then `rewa check` |
| `review` | `rewa review` on the bundled suites, with ports in Go, Python and Rust |
| `repo` | `rewa repo` on observations of a package |
| `app` | `rewa app record`, then `rewa app replay` |
| `guard` | `rewa guard accept`, twice on one store |
| `selftest` | `rewa selftest` |

The ports of [`case-anything`](https://www.npmjs.com/package/case-anything) and [`ms`](https://www.npmjs.com/package/ms) come from the [comparison of an agent with and without REWA](../agent-ab/README.md). REWA once judged three of these four ports wrongly.

## Run it

You need Go, Python and a Rust compiler that can link. Without one of them, its items come back as not decided.

```bash
npm run build
npm run benchmark:gate
```

It prints one JSON line per item and then a summary. Run one item by its name while you work:

```bash
npm run benchmark:gate -- --only repo-bug1-numbers-differ
```

- `--out <file>` writes the summary to a file.
- `--compare <summary>` exits with 1 when more wrong ports pass than in that summary, or when an item that was caught there is missed now. CI uses it.
- `--holdout <dir>` reads `corpus.json` from another folder, so you can bring items that REWA has never seen. The commands in it run as written, so use items that you trust.

## Earlier results

| Commit | Wrong ports that passed | Right ports rejected | Expected answers |
| --- | ---: | ---: | ---: |
| `fc377b2`, 25 December 2026 | 2 of 42 | 0 of 22 | [result file](results/2026-12-25-fc377b2.json) |
| `a36b55b`, 25 December 2026 | 0 of 42 | 0 of 22 | 59 of 67 ([result file](results/2026-12-25-a36b55b.json)) |

The two wrong ports at `fc377b2` are wrong only on the 5,000th call, or only on one private input. `rewa review` now builds Go ports with statement coverage. It reports a statement that never ran as incomplete, so neither port passes.

## Limits

- REWA was repaired with these items, so the result says little about ports of other code.
- Many items are ports of a few functions with one mistake each.
- A statement that ran can still be wrong on an input that nobody tried. Statement coverage applies to Go ports only.
- One Windows computer.
