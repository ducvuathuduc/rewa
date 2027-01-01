# Where REWA stands

This page says what is released, how it is published and where the working copies live. It was checked on 1 Jan 2027, so check it again before you rely on it.

```bash
git log --oneline -5
npm view rewa-agents version
gh run list -R ducvuathuduc/rewa -L 3
```

| Item | State |
| --- | --- |
| Version in the repository | `0.3.0-beta.9` |
| Version on npm | `0.3.0-beta.8`, published 1 Jan 2027 from the maintainer's machine |
| Branch | `main` |
| Checks for the last commit of `main` | see the run list above |

## How the release is published

`0.3.0-beta.9` is the version of the repository and the next one on npm. `0.3.0-beta.8` is on npm as `latest`, so `npx -y rewa-agents setup` installs it. The package that npm served as `0.3.0-beta.7` before it was packed from an older tree. That build has none of the changes of 0.3.0-beta.3 to 0.3.0-beta.6, still installs `twinport`, `twinport-mcp` and `migration-agent`, and depends on `@relate/relate`. It is marked as deprecated on npm: do not use it.

The maintainer publishes from his machine. The npm account asks for two-factor authentication for every publish. npm opens a page, and the maintainer signs in with his security key. GitHub Actions does not publish, so npm shows no provenance attestation.

The package has no trusted publisher for the repository `ducvuathuduc/rewa`, so a pushed tag cannot publish it. Until npm trusts the repository, every release is published from a machine. To change that, add a trusted publisher on npmjs.com. Open `rewa-agents`, then Settings, then Trusted publishing. Name the workflow `release.yml` and the environment `release`. A pushed `v*` tag then publishes through GitHub Actions with provenance.

## What is in the repository

- The product: source in `src/`, tests in `tests/`, the MCP server, the skills, the sub-agents and the plugins.
- The evidence of every measured result, with its index in `docs/evidence/evidence-index.json`.
- The benchmark harnesses and their result files in `bench/`.

The working copies of the rewritten projects are not here. The Rust ports, their reports and their screenshots stay outside the repository. The README reports their results, and `bench/rewritten-projects/README.md` lists what still differs.

## What is open

The [roadmap](roadmap.md) lists what comes next. Each item names the check that decides whether it is done.

The rewrite of the OpenCode desktop application is part of that work. Three of its nine packages pass, and five wait for the `server` package. REWA cannot record that package, because the original imports named exports from Electron and a Vite virtual module.
