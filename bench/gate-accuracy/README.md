# Benchmark: gate accuracy

Does REWA fail wrong candidates, pass correct ones and refuse what it cannot decide? No model is involved. Every item is a labeled candidate built from fixtures in this repository, and the label is the truth by construction.

```sh
npm run build
npm run benchmark:gate
npm run benchmark:gate -- --out results.json
npm run benchmark:gate -- --compare bench/gate-accuracy/results/2026-12-25-a36b55b.json
npm run benchmark:gate -- --holdout <dir>
```

`run.mjs` runs each item through `node dist/rewa-cli.js` in a fresh folder with a fresh runs directory. It prints one JSON line per item and then a `rewa.bench.gate/1` summary. Exit code 0 means the CLI step exited 0 (pass), 1 means fail, 3 means incomplete, and any other code counts as an error.

- `--out <file>` writes the summary.
- `--compare <summary>` exits 1 when `falsePass` grew or an item caught in that summary is not caught now. CI runs it against the committed results file.
- `--holdout <dir>` reads `<dir>/corpus.json` with the same item shape. Paths in it resolve from `<dir>`, so a judge or another harness can run held-out items that were never in this repository. The commands in a corpus run as written, so use trusted corpora only.
- `--only <id,...>` runs only those items.

## Items

`corpus.json` has 67 items: 42 wrong candidates (expected `fail`), 22 correct candidates (expected `pass`) and 3 cases REWA must refuse (expected `incomplete`).

| Kind | Items | What runs | Source of the fixtures |
| --- | ---: | --- | --- |
| `repo` | 3 | `rewa repo` on package observations | bug 1 scenario of `scripts/release-check.mjs` |
| `check` | 10 | `rewa record`, then `rewa check`, javascript->typescript | bugs 3, 6 and 7 and the 2^53+1 retag case of `tests/rewa/export-surface-1225.regression.test.ts`, the `a - b` candidate of `tests/mcp/gate-tools.test.ts` |
| `guard` | 2 | `rewa guard accept` twice on one store | bug 2 scenario of `scripts/release-check.mjs` |
| `review` | 45 | `rewa review` with a bundled suite | `review/**` good and bad candidates (Go, Python, Rust) and the 31 escape ports of `bench/fixed-candidates/candidates.mjs` |
| `app` | 6 | `rewa app record`, then `rewa app replay` | `tests/fixtures/app/mv` |
| `selftest` | 1 | `rewa selftest` | `src/rewa/selftest.ts` |

## Result on 2026-12-25

Commit a36b55b, Windows 11 x64, Node 22.23.5, Go 1.27.4, Python 3.15.2, rustc 1.100.1 without a working linker. File: `results/2026-12-25-a36b55b.json`.

| Measure | Value |
| --- | ---: |
| Items with the expected decision | 59 of 67 |
| False PASS (a wrong candidate passed) | 0 of 42 |
| False FAIL (a correct candidate failed) | 0 of 22 |
| Incomplete where a decision was expected | 8 |
| Expected refusals that were refused | 3 of 3 |
| Median time per item | 7.1 s |
| 95th percentile time per item | 16.2 s |
| Total time | 475 s |
| Model calls and cost | none, 0 USD |

Two of the incomplete items are wrong Go candidates that no default schedule reaches. `bench/fixed-candidates/README.md` lists both as misses:

- `fixed-lifecycle-call-5000` is wrong only on call 5000. The default warm stream is shorter.
- `fixed-hidden-only-private-value` is wrong only on an input that no default case contains.

Review builds Go candidates with statement coverage (`go build -cover`). In both candidates the faulty statement never ran, so review reports `uncovered-code` (exit 3) and names the block instead of passing. A challenge file that reaches the statement decides the candidate: the private input fails it.

The other six incomplete items are the Rust review candidates. rustc on this machine cannot link a program (no MSVC `link.exe`), so REWA reports them as incomplete instead of passing or failing them. On a machine where `rewa doctor --task review-rust` exits 0 they are decided.

The earlier run at fc377b2 (`results/2026-12-25-fc377b2.json`), before the coverage check, passed the two Go candidates above: 2 false PASS of 42.

Statement coverage only shows that each statement ran at least once. A statement that ran can still be wrong on an input or history the schedule did not try, and Python and Rust candidates are not checked for coverage.

## Limits

These items were written during development and regression work, so they are dev data, not a holdout. A pass on them says nothing about candidates written for other functions. The model arm (an agent porting with and without REWA under the same model and budget) was not run in this release; see `docs/benchmark-plan.md`.
