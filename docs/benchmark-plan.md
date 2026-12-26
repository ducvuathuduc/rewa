# Benchmark plan

This page says which questions the benchmarks answer, how to run them and which rules they follow. The results are on the page of each benchmark.

## Questions

| Question | Benchmark | Status |
| --- | --- | --- |
| Does the gate work for every language pair? | [Language matrix](../bench/language-matrix/README.md) | Measured |
| Does REWA stop wrong ports and pass right ones? | [Gate accuracy](../bench/gate-accuracy/README.md) | Measured |
| Does the gate notice a small change in a real port? | [Rust mutants](../bench/rust-mutants/README.md) | Measured |
| Does an agent write better ports with REWA, and at what cost? | [Agent comparison](../bench/agent-ab/README.md) | Measured on a few tasks |
| Does a short failing test help an agent to repair a port? | None yet | Open |
| Is the port faster than the original? | None yet | Open. REWA does not measure speed. |

## Run them

All of these work without a model and without a network. They need a source checkout and `npm run build`.

| Command | What it runs |
| --- | --- |
| `node bench/language-matrix/run.mjs` | Every language pair. Name languages with `--from` and `--to`. |
| `npm run benchmark:gate` | Every item of gate accuracy |
| `npm run benchmark -- rust` | The bundled right and wrong Rust ports. Leave out `rust` for every language. |
| `npm run benchmark:go` | 31 Go ports of one function, with several schedules |
| `npm run benchmark:agents` | Ten Rust ports that two agents wrote earlier |
| `npm run benchmark:paired` | Saved Rust ports of an earlier model comparison |

The agent comparison needs a coding agent with a model account, so it is not a command of this repository.

## Rules

- A right answer is known before the run. The page says how.
- Every run counts, also failures, time limits and refusals. A missing run counts as not passed.
- "Not decided" is never counted as passed.
- A result names the version of REWA, the compilers, the computer and the seed.
- Items that helped to repair REWA say so. They cannot show how REWA does on new code.
- A number appears in a document only when its result file is in the repository.

## Rules for the agent comparison

- Both sides use the same agent, model, reasoning effort, task, source files, compilers and time limit.
- The only difference is REWA, installed by `rewa setup`.
- The hidden checks are not in the task or in the folder. They run after the agent stops.
- The score comes from the hidden checks. What the agent says about its own port is a separate measure.
- The page shows score, time and tokens together, also where REWA loses.

## What is still open

- Tasks on which the agent alone fails some hidden checks. On tasks that it solves alone, a check can only add cost.
- At least five runs per side for each task.
- Items for gate accuracy from people who did not build REWA.
- Linux and macOS.

## Earlier studies

These pages describe tests of earlier versions. Their numbers do not apply to the current version.

- [31 Go ports of one function](../bench/fixed-candidates/README.md)
- [Ports that two agents wrote](../bench/agent-ports/README.md)
- [A paired model comparison](../bench/paired/README.md)
- [An upstream comparison](../bench/upstream-compare/README.md)
