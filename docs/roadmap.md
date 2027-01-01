# Roadmap

This page lists what comes next. Nothing here works yet unless another page says so. Each item names the check that decides whether it is done.

## Before 0.3.0

| Item | Done when |
| --- | --- |
| Clean installation on Windows, Linux and macOS | The packed archive installs in an empty folder, `rewa demo` exits with 0 and `rewa mcp` lists five tools on each system |
| Language matrix on Linux and macOS | The same matrix runs in CI on both systems, and its result files are in `bench/language-matrix/results` |
| Someone else follows the README | A person who did not build REWA gets from the README to a first result without help |

## Next

| Item | Problem it solves | Done when |
| --- | --- | --- |
| Agent comparison on harder tasks | An agent that already writes a right port gains nothing from a check | Both sides run on tasks where the agent alone fails some hidden checks, with at least five runs per side |
| Classes that need constructor arguments, except TypeScript, JavaScript and Python to Rust | REWA lists their methods as not checked | The gate builds an object from values in the tests and compares its methods |
| Files that a function writes | Only `rewa app` and the TypeScript to Go check see them | The gate compares the files of a function in every pair |
| Rattle on a real compiler | No port has been built with one | The Rattle workflow passes on Linux with a built compiler |
| Items for gate accuracy from other people | The current items helped to build REWA | A set that the authors have not seen runs with `--holdout` |

## Later

- Services that need recorded answers of other services.
- Order and timing between threads.
- Dependencies that have no equal in the target language.

Each of these needs its own original to compare with before REWA can claim it.
