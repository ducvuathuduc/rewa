# Contributing

Contributions are welcome. The most useful one is an example where REWA is wrong: a port that passed and is not right, or a right port that was refused. [Open an issue](https://github.com/ducvuathuduc/rewa/issues/new/choose) with the two files, and it becomes a test.

Everyone who takes part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Report a vulnerability in private, as the [security policy](SECURITY.md) says.

## Set up

You need Node.js 22 or later, Git, Go 1.23 or later, Python 3 and Rust with a working linker. Tests for other languages skip when their compiler is missing. `npx rewa-agents doctor` lists what is there and how to install the rest.

```bash
npm ci
npm run build
npx vitest run tests/kits/rust-kit.test.ts
```

Install the browser that the web tests use:

```bash
npx playwright-core install --only-shell chromium
```

The whole suite takes about ten minutes. Run the files of your area while you work, and the whole suite before you send the change:

```bash
npm run typecheck
npm test
```

The test file names say what a test needs. `*.unit.test.ts` tests need no compiler. `*.prop.test.ts` tests are property tests with fast-check. The other `*.test.ts` files are everything else.

A few older tests read the source of date-fns. Get it once:

```bash
git clone https://github.com/date-fns/date-fns.git vendor/date-fns
git -C vendor/date-fns checkout a9739fb3e5384a810e90d7376446f6d84ecc5029
```

## Where things are

| Folder | What it holds |
| --- | --- |
| `src/engine` | Inputs, comparison and reports. Nothing here names a language |
| `src/adapters`, `harness` | One reader and one runner for each language |
| `src/rewrite` | Plans, briefs and checks of whole projects |
| `src/rewa` | Programs, web servers, web applications and measuring |
| `templates` | Skills, sub-agents and plugins. The copies in `skills`, `agents` and `plugins` are generated |
| `site/docs-src` | The documentation at [rewriteanything.tech](https://rewriteanything.tech) |
| `bench` | Benchmarks with their results |

[Architecture](docs/architecture.md) follows one check through the source files and explains how to add a language.

## Checks

`npm run checks` runs the typecheck, the tests and the repository checks. Enable the pre-commit hook once per clone:

```bash
git config core.hooksPath .githooks
```

The hook runs the secret scan on the staged files. The key value checks need `SIE_API_KEY` and `FIREWORKS_API_KEY` in `.env`. Without them, the scan names the value checks it skipped and still blocks a commit that holds a key pattern.

## Send a change

1. Write a test that fails because of the problem. Then make it pass.
2. Prove both sides: a wrong port that is stopped, and a right port that still passes.
3. After a change in `templates`, run `npm run build:scripts && npm run catalog-gen` and commit the generated files too.
4. After a change in `site/docs-src`, run `npm run site-build` and commit the generated pages too.
5. After a change in the comparison, run `npm run benchmark:gate`. No wrong port may pass, and no right port may be refused.
6. Write texts as the [style guide](docs/style-guide.md) says: plain words, short sentences.
7. Keep one change in one pull request, and say which commands you ran.

## Numbers

Every published number comes from a result file in this repository. Runs with a bad result stay in the tables. A pull request that hides one is not merged, even when all tests pass.
