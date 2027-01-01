# Roadmap

This page lists what comes next. Nothing here works yet unless another page says so. Each item names the check that decides whether it is done.

## Before 1.0

| Item | Done when |
| --- | --- |
| Clean installation on Windows, Linux and macOS | The packed archive installs in an empty folder, `rewa demo` exits with 0 and `rewa mcp` lists five tools on each system |
| Language matrix on Linux and macOS | The same matrix runs in CI on both systems, and its result files are in `bench/language-matrix/results` |
| Someone else follows the README | A person who did not build REWA gets from the README to a first result without help |

## The repository

These are about the code, the package and the checks around them. Several are decisions that the maintainer still has to make.

| Item | Problem it solves | Done when |
| --- | --- | --- |
| Layers that hold | Product modules import the command layer, and shared helpers sit in a command folder | `src/rewrite`, `src/adapters` and `src/mcp` import no command presentation code, and the shared helpers live in `src/core` |
| Tests that are typechecked and linted | Tests are transpiled without type checking, and no linter runs | A typecheck of `tests/` and a linter run in CI on every pull request |
| The site check in CI | `npm run site-check` fails on `main`, and CI does not run it | The check passes on `main` and runs in CI |
| macOS as a gate | macOS runs on a schedule only, and its last runs were cancelled | A macOS job runs on every push to `main` and on a release tag |
| Questions and ideas in Discussions | They go to the issue tracker | Discussions is on, and the idea form points there |
| REWA in the MCP registry | `server.json` names a server that is not listed | The registry lists `io.github.ducvuathuduc/rewa` at the current npm version |
| Releases that match the package | A tag, a GitHub release and the npm version were out of step, and the package on npm was once packed from an older tree | Every `v*` tag has a GitHub release, `docs/status.md` names the version on npm, and the release notes say which build is on the registry |
| A publish that CI verifies | A release is published from a machine, by hand | npm trusts the repository, a `v*` tag publishes through GitHub Actions with provenance, and the published tarball is the one that CI installed and ran |

## Next

| Item | Problem it solves | Done when |
| --- | --- | --- |
| Agent comparison on harder tasks | An agent that already writes a right port gains nothing from a check | Both sides run on tasks where the agent alone fails some hidden checks, with at least five runs per side |
| Classes that need constructor arguments, except TypeScript, JavaScript and Python to Rust | REWA lists their methods as not checked | The gate builds an object from values in the tests and compares its methods |
| Files that a function writes | Only `rewa app` and the TypeScript to Go check see them | The gate compares the files of a function in every pair |
| Rattle on a real compiler | No port has been built with one | The Rattle workflow passes on Linux with a built compiler |
| Items for gate accuracy from other people | The current items helped to build REWA | A set that the authors have not seen runs with `--holdout` |
| A first result without Go | `rewa demo` needs Go, so a person without it reads an error as the first thing | `rewa demo` shows a port that fails and then passes in a clean folder without a Go toolchain |
| What each language pair showed | The benchmark page has totals, so a reader cannot see where a pair differs | The site shows, for every pair and every rewritten project, what passed and what still differs |

## Later

- Services that need recorded answers of other services.
- Order and timing between threads.
- Dependencies that have no equal in the target language.

Each of these needs its own original to compare with before REWA can claim it.
