# Where REWA stands

This page says what is released, what blocks the next release and where the working copies live. It was checked on 1 Jan 2027, so check it again before you rely on it.

```bash
git log --oneline -5
npm view rewa-agents version
gh run list -R ducvuathuduc/rewa -L 3
```

| Item | State |
| --- | --- |
| Version in the repository | `0.3.0-beta.6` |
| Version on npm | `0.3.0-beta.2` |
| Branch | `main` |
| Checks for the last commit of `main` | green on Linux and Windows |

## What blocks the next release

The package `rewa-agents` has no trusted publisher for the repository `ducvuathuduc/rewa` on npm. The tag `v0.3.0-beta.6` passed every check and failed at `npm publish` with `E404 Not Found`.

The maintainer adds the trusted publisher on npmjs.com. Open `rewa-agents`, then Settings, then Trusted publishing. Name the workflow `release.yml` and the environment `release`.

Run the failed job of the release again once the trusted publisher exists.

```bash
gh run rerun <run id> --failed
```

A new tag fails the same way until npm trusts the repository.

## What is in the repository

- The product: source in `src/`, tests in `tests/`, the MCP server, the skills, the sub-agents and the plugins.
- The evidence of every measured result, with its index in `docs/evidence/evidence-index.json`.
- The benchmark harnesses and their result files in `bench/`.

The working copies of the rewritten projects are not here. The Rust ports, their reports and their screenshots stay outside the repository. The README reports their results, and `bench/rewritten-projects/README.md` lists what still differs.

## What is open

The [roadmap](roadmap.md) lists what comes next. Each item names the check that decides whether it is done.

The rewrite of the OpenCode desktop application is part of that work. Three of its nine packages pass, and five wait for the `server` package. REWA cannot record that package, because the original imports named exports from Electron and a Vite virtual module.
