---
title: Benchmarks
summary: How often the check stops a wrong port and accepts a right one, how it was measured and what the numbers do not show.
---

# Benchmarks

The numbers on this page come from result files in the [repository](https://github.com/ducvuathuduc/rewa/tree/HEAD/bench). Each part names its folder and its limits.

## Ten real projects, rewritten in Rust

A coding agent rewrote ten open-source programs in JavaScript and Python with REWA. They have between 764 and 4,312 lines.

| Project | Set-ups that match | Whole check | Time of the command | Peak memory |
| --- | ---: | --- | ---: | ---: |
| json-server | 4 of 4 | passed | 11x faster | no clear difference |
| http-server | 20 of 20 | differs | 6.2x faster | 13x less |
| semver | 1 of 1 | passed | 4.3x faster | 13x less |
| mustache.js | 1 of 1 | passed | 3.1x faster | 4.3x less |
| js-yaml | 3 of 3 | incomplete | 3.2x faster | 4.1x less |
| tabulate | 2 of 2 | incomplete | 4.2x faster | 4.9x less |
| markdown2 | 3 of 3 | differs | 6.0x faster | 3.5x less |
| pyfiglet | 7 of 7 | passed | 5.9x faster | 4.0x less |
| httpbin | 2 of 2 | passed | 24x faster | 12x less |
| sqlparse | 2 of 2 | differs | 4.0x faster | 2.2x less |

A set-up is one way to start or call the program, with cases of its own. The whole check also calls every function of the library. 45<!--@rewa.projects.setups-that-match--> of the 45<!--@rewa.projects.setups--> set-ups match in every compared case, and 5<!--@rewa.projects.whole-checks-passed--> of the 10<!--@rewa.projects.count--> whole checks pass. Two more are incomplete: nothing differs, but a part could not be compared. Three fail: where the port has another result, where a part could not be compared, or where the calls do not build. Those calls are the ones that compare the functions of a library.

After the first pass, second agents still found 219 kinds of input on which a port differed. Most were repaired, and the check now tries many of them by itself.

Limits: everything ran on one Windows laptop, and the same kind of agent wrote and searched.

Folder: `bench/rewritten-projects`, with the desktop app that was rewritten too.

## Realistic mistakes

We wrote twelve functions of the kind that real programs have, and 72 ports of them.

| Measure | First run | After the repairs |
| --- | ---: | ---: |
| Wrong ports that were stopped | 50 of 54 | 54 of 54 |
| Right ports that passed | 15 of 18 | 18 of 18 |

Limits: we wrote the functions and the mistakes. The first run shows more about new code than the second one.

Folder: `bench/realistic-mistakes`, with the same ports in other tools.

## Language matrix

We wrote a sample library of nine functions by hand in each language. A second copy of each port has one planted mistake per function. The mistakes are ones that language models make when they port such code.

| Measure | Result |
| --- | ---: |
| Language pairs | 110<!--@rewa.matrix.pairs--> |
| Right ports that passed | 110<!--@rewa.matrix.right-passed--> of 110<!--@rewa.matrix.pairs--> |
| Functions that matched in the right ports | 990 of 990 |
| Wrong ports that passed | 0<!--@rewa.matrix.wrong-passed--> |
| Planted mistakes that were named | 990<!--@rewa.matrix.caught--> of 990<!--@rewa.matrix.planted--> |
| Compared calls | 983,093<!--@rewa.matrix.cases--> |
| Median time for nine functions | 22.4 s |

The runs used five checks at a time on a 20-core Windows laptop.

Limits: the functions are small, the authors of the tool wrote them, and all runs were on Windows.

Folder: `bench/language-matrix`.

## Gate accuracy

These 85<!--@rewa.gate.items--> real items were collected while the tool was built. They include every wrong port that once passed.

| Measure | Result |
| --- | ---: |
| Wrong ports that were stopped | 51<!--@rewa.gate.wrong-stopped--> of 53<!--@rewa.gate.wrong--> |
| Wrong ports that passed | 0 |
| Right ports that passed | 29<!--@rewa.gate.right-passed--> of 29<!--@rewa.gate.right--> |
| Right ports that were rejected | 0 |
| Items without a decision | 2 |

Limits: we improved the tool on these items. They do not show how it does on ports it has never seen.

Folder: `bench/gate-accuracy`.

## Small changes to a real port

We made 20<!--@rewa.mutants.total--> small changes, one at a time, to a Rust port of the npm package `compare-versions`. The check stopped 19<!--@rewa.mutants.stopped--> of them.

Limits: this is one package and one language pair.

Folder: `bench/rust-mutants`.

## An agent alone and an agent with REWA

The same coding agent ported four small npm packages to Go and Rust, 14 times alone and 12 times with REWA.

| | Agent alone | Agent with REWA |
| --- | --- | --- |
| Finished ports | 14 | 12 |
| Ports that match the original on every call REWA tries | 7 | 10 |
| Ports with a difference that nobody had noticed | 7 | 2 |

The differences were small and real: an empty text where the original throws an error, or half of an emoji written in another way. The hidden checks of the comparison had missed them.

Folder: `bench/agent-ab`.

## Speed

- A check of five Rust functions took 195 s in version 0.2.0-beta.2. It takes 6.4 s now.
- A check of one small TypeScript function against a Rust port takes about 4 s.

## What these numbers do not show

- They do not show that a port that passed is free of differences. The check tries a limited number of inputs.
- They come from Windows computers. The tests of REWA also run on Linux and macOS.

[What the check does not cover](../limits/)
