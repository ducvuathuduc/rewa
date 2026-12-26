---
title: Benchmarks
summary: How often the check stops a wrong port and accepts a right one, how it was measured and what the numbers do not show.
---

# Benchmarks

The numbers on this page come from result files in the [repository](https://github.com/ducvuathuduc/twinport/tree/HEAD/bench). Each part names its folder and its limits.

## Language matrix

We wrote a sample library of nine functions by hand in each language. A second copy of each port has one planted mistake per function. The mistakes are ones that language models make when they port such code.

| Measure | Result |
| --- | ---: |
| Language pairs | {{MATRIX_PAIRS}} |
| Right ports that passed | {{MATRIX_RIGHT_PASSED}} of {{MATRIX_PAIRS}} |
| Functions that matched in the right ports | {{MATRIX_MATCH}} of {{MATRIX_FUNCTIONS}} |
| Wrong ports that passed | {{MATRIX_WRONG_PASSED}} |
| Planted mistakes that were named | {{MATRIX_CAUGHT}} of {{MATRIX_PLANTED}} |
| Compared calls | {{MATRIX_CASES}} |
| Median time for nine functions | {{MATRIX_MEDIAN_S}} s |

The runs used {{MATRIX_PARALLEL}} checks at a time on a 20-core Windows laptop.

Limits: the functions are small, the authors of the tool wrote them, and all runs were on Windows.

Folder: `bench/language-matrix`.

## Gate accuracy

These {{GATE_ITEMS}} real items were collected while the tool was built. They include every wrong port that once passed.

| Measure | Result |
| --- | ---: |
| Wrong ports that were stopped | {{GATE_WRONG_CAUGHT}} of {{GATE_WRONG}} |
| Wrong ports that passed | {{GATE_WRONG_PASSED}} |
| Right ports that passed | {{GATE_RIGHT_PASSED}} of {{GATE_RIGHT}} |
| Right ports that were rejected | {{GATE_RIGHT_FAILED}} |
| Items without a decision | {{GATE_UNDECIDED}} |

Limits: we improved the tool on these items. They do not show how it does on ports it has never seen.

Folder: `bench/gate-accuracy`.

## Small changes to a real port

We made {{MUTANTS_TOTAL}} small changes, one at a time, to a Rust port of the npm package `compare-versions`. The check stopped {{MUTANTS_CAUGHT}} of them.

Limits: this is one package and one language pair.

Folder: `bench/rust-mutants`.

## An agent alone and an agent with REWA

{{AB_BLOCK}}

Folder: `bench/agent-ab`.

## Speed

- A check of five Rust functions took 195 s in version 0.2.0-beta.2. It takes 6.4 s now.
- A check of one small TypeScript function against a Rust port takes about 4 s.

## What these numbers do not show

- They do not show that a port that passed is free of differences. The check tries a limited number of inputs.
- They do not compare REWA with other tools.
- They say nothing about the speed of the port.

[What the check does not cover](../limits/)
