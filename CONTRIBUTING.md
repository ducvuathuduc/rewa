# Contributing

Start at the [project map](docs/README.md) to distinguish the local review, reconstruction fixture and older migration engine. Contributions are welcome. Everyone who takes part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md), not in a public issue.

## Prerequisites

- Node.js 22 or later, with npm.
- Git.
- Go 1.23 or later. The test suite compiles and runs generated Go code, and so do `migrate`, `verify`, `ab` and `demo`. REWA and the tests look for Go in this order: the `GO_BIN` environment variable, `~/.local/go/bin`, `/usr/local/go/bin`, `/opt/homebrew/bin`, `/usr/lib/go/bin` (not on Windows), `%ProgramFiles%\Go\bin` (Windows), `~/go/bin`, then `go` on `PATH` (`toolchainDirs` in `src/setup/launch.ts`). Run `npx rewa-agents doctor --task review-go` to see what it finds.
- Python 3 for the Python review targets, and rustc with a working linker for the Rust targets. A missing toolchain makes the tests that need it skip locally. CI sets `REWA_REQUIRE_TOOLCHAINS=1`, which turns that skip into a failure; set it yourself to check that nothing was skipped.
- For the historical contract tests only, a checkout of date-fns at the pinned commit in `vendor/date-fns`. The directory is gitignored, so a fresh clone does not have it. Create it from the repository root:

```sh
git clone https://github.com/date-fns/date-fns.git vendor/date-fns
git -C vendor/date-fns checkout a9739fb3e5384a810e90d7376446f6d84ecc5029
```

Treat `vendor/date-fns` as read-only. The agent reads its sources and never writes to it.

`vendor/date-fns` does not follow you into a `git worktree`. In a new worktree, link it to the copy in your main checkout instead of cloning again:

```sh
# Windows (a directory junction needs no administrator rights)
cmd /c mklink /J <worktree>\vendor\date-fns <main checkout>\vendor\date-fns
# Linux and macOS
ln -s <main checkout>/vendor/date-fns <worktree>/vendor/date-fns
```

Remove the link with `rmdir` (Windows) or `rm` before you delete the worktree, so the target stays intact.

Without Go and `vendor/date-fns`, `npm ci`, `npm run typecheck` and `npm run build` still work. `npm test` then reports failures in the tests that compile Go or read the date-fns sources. Install both before you report a test failure.

The suite runs on Linux, macOS and native Windows. On Windows, set `GO_BIN` in `.env` or install Go to `~/.local/go`, where the agent looks for `go.exe`.

## Set up and check your change

Run these from the repository root:

```sh
npm ci
npm run typecheck
npm run build
npm test
```

Before you open a pull request, run the full check set:

```sh
npm run checks
```

`npm run checks` runs the typecheck, compiles the scripts in `scripts/`, runs the tests with a JSON report, then runs the secret scan, the README check and the evidence check. Each step must exit 0. The README check follows external links, so it needs network access.

Local review needs no model key. The full secret scan needs the configured key values for exact matching. Live runs need `SIE_API_KEY` and `FIREWORKS_API_KEY` (or `LEBREL_API_KEY`). Set them in your shell or in a local `.env` file, which git ignores. `.env.example` lists every variable name the agent reads. Never put a key value in a tracked file, a commit message, an issue or a log you paste.

## Scan for secrets before you commit

Run the secret scan on your staged files and the git history before every commit:

```sh
npm run build:scripts
npm run secret-scan
```

With no options, the scan covers the staged files, every commit reachable from local branches, remote-tracking branches and tags, and the tracked working tree. It exits 0 when it finds nothing, 1 when it finds a match, and 2 when it could not finish. It prints the path and line number of each match, never the matched value. If it reports a match, remove the value and leave that file out of the commit until the scan exits 0.

The repository ships a pre-commit hook in `.githooks/` that runs the same scan on staged files and history and refuses the commit on any non-zero result. Enable it once per clone:

```sh
git config core.hooksPath .githooks
```

## Skills, plugins and generated files

Skills, Subagents and plugin trees are generated. Edit `templates/` or `src/catalog/`, run `npm run catalog-gen`, and commit `templates/`, `plugins/`, `skills/` and `.claude-plugin/` together. `npm run catalog-check` fails when a generated file differs from its template. `site/docs/` is generated from `site/docs-src/` by `npm run site-build`. Never edit `docs/evidence/**` or `examples/**`: their bytes are bound by digests.

## Working on REWA with a coding agent

The repository has no `AGENTS.md` or `CLAUDE.md`. Give your coding agent these rules instead:

1. Read this file and `docs/README.md` first. Use the commands above; do not invent new check scripts.
2. Run `npm run typecheck`, `npm run build` and the vitest files for the code you changed (`npx vitest run <files>`) before you call a change done. Several tests spawn `dist/`, so build first.
3. Every bug fix gets a regression test that fails before the fix and passes after it. Say both results in the pull request.
4. Use REWA on itself: a change to a gate must keep `npm run benchmark:gate -- --compare bench/gate-accuracy/results/<latest>.json` at exit 0, and `npx rewa-agents selftest` must still catch every plant.
5. Report `incomplete` and skipped tests as unchecked, never as passed.
6. Keep prompts, plans, notes, logs, temporary files and machine paths out of commits. `npm run hygiene-check` fails on files that look like them.
7. Do not change versions, publish, tag or push from an agent session unless the maintainer asked for it.

## Honesty rules

Results in this repository are only worth something if they are true. Every change follows these rules:

1. Every published number cites a run id or an Evidence_Index entry.
2. Every number from a Mock_Fixture run (`--mock-llm`) carries the label "mock LLM".
3. Failed or lower-scoring rows stay in the AB table and the batch table unchanged. Do not remove or rewrite a row because it looks bad.
4. Generated Go output is never hand-edited. Fixes go through the Analyst and the repair loop only: change the prompt, the context or the agent code, then rerun the migration.

A pull request that breaks one of these rules will not be merged, even if its tests pass.

## Pull requests

- Work on a feature branch, not on `master`.
- Keep one change per pull request.
- Say which commands you ran and their exit codes. If a result changed, name the run id that produced the new number.
