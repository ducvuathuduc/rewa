# Language matrix

Does `rewa gate` work for every pair of languages? Each pair gets a right port, which must pass, and a wrong port, which must fail on every function. No model takes part.

## Result

| Measure | Result |
| --- | ---: |
| Language pairs | {{MATRIX_PAIRS}} |
| Right ports that passed | {{MATRIX_RIGHT_PASSED}} of {{MATRIX_PAIRS}} |
| Functions that matched in the right ports | {{MATRIX_MATCH}} of {{MATRIX_FUNCTIONS}} |
| Wrong ports that passed | {{MATRIX_WRONG_PASSED}} |
| Planted mistakes that REWA named | {{MATRIX_CAUGHT}} of {{MATRIX_PLANTED}} |
| Compared calls | {{MATRIX_CASES}} |
| Median time for one gate of nine functions | {{MATRIX_MEDIAN_S}} s |

The times come from a 20-core Windows laptop with {{MATRIX_PARALLEL}} gates at a time. The result files are in `results/`.

## The sample library

The library has nine functions, written by hand in eleven languages. The sources are in `tests/fixtures/kits/<language>`. The wrong port is a copy with one mistake in each function:

| Function | Mistake in the wrong port |
| --- | --- |
| `slug` | Keeps letters outside ASCII |
| `median` | Drops NaN but keeps the infinities |
| `wordCount` | Splits at any white space, not at spaces |
| `parseRange` | Rejects a range of one number |
| `total` | Rounds to cents |
| `chunk` | Loses the last, shorter chunk |
| `rotate` | Changes a copy, not the list of the caller |
| `initials` | Answers `""` for a missing name |
| `digitSum` | Loses digits of large integers |

`mistakes.mjs` holds the exact text of each mistake in each language.

The mistakes follow what studies report about code that language models translate:

- Reading input and numbers causes 18.1% of all translation bugs in [Lost in Translation](https://arxiv.org/abs/2308.03109), a study of 1,700 samples and 43,379 translations. Bugs about data make up 33.5%.
- Two of five repeated ports of one library stopped on text outside ASCII in an [MDPI study](https://www.mdpi.com/1999-5903/18/9/471).
- One study tested eleven published C-to-Rust translators again and found wrong translations in all eleven. In 81 of 86 cases the first check had never tried an input that shows the defect ([Re-Testing LLM-Based C-to-Rust Translations](https://arxiv.org/abs/2611.23839)).

## Run it

You need the compilers of the languages that you name. `rewa doctor` lists them.

```bash
npm run build
node bench/language-matrix/run.mjs --from typescript --to python
```

It prints one line per port, and then a summary in JSON. These are the lines of this run:

```text
ok   typescript->python       wrong port   0 match, 9 differ, 0 not checked   2635 cases   22.1 s
ok   typescript->python       right port   9 match, 0 differ, 0 not checked   2635 cases   22.6 s
```

- `--from` and `--to` take language names with commas between them. Without them, the script runs every pair.
- `--parallel <n>` sets how many gates run at the same time. Default: 3.
- `--out <file>` writes the summary and every row to a file.

The script exits with 0 when every right port passed and every planted mistake was named, and with 1 otherwise. A language without a compiler shows up as a gate that stopped.

JavaScript uses the same reader as TypeScript and has no row of its own here.

## Limits

- Nine small functions without dependencies, state or files. They say nothing about a large program.
- The authors of REWA wrote the library, the ports and the mistakes, and they repaired REWA with the results.
- One computer with Windows. Linux and macOS were not measured.
- Each planted mistake shows on many inputs. A mistake that shows on one rare input is harder to find.
