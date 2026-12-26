# Third-party notices

REWA can call the Go Anything and Rust Anything executables when they are installed separately (`src/rewa/upstream/engine.ts`); it does not bundle them. Some REWA files adapt designs and code from the MIT-licensed projects below; each section lists those files with the upstream file and commit. No binary, fixture, branding or image from these projects is copied into REWA. The license files below are reproduced verbatim.

## Rust Anything

[LICENSE-MIT at 380b32f1e4d4a1fc4a6841c4fd729961d6b2a80e](https://github.com/erkamyaman/rust-anything/blob/380b32f1e4d4a1fc4a6841c4fd729961d6b2a80e/LICENSE-MIT)

```text
MIT License

Copyright (c) 2026 Erkam Yaman (erkamyaman)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Derived files

Upstream: [erkamyaman/rust-anything](https://github.com/erkamyaman/rust-anything) at `54160af`. The license text above is the same at that commit.

| REWA file | Upstream file | What was adapted |
| --- | --- | --- |
| `src/rewa/selftest.ts` | `src/selftest.rs` | Planted-candidate self test with an expected and observed table |
| `src/rewa/sarif.ts` | `src/sarif.rs` | SARIF 2.1.0 run, rule and result layout and percent-encoded artifact URIs |
| `src/rewa/junit.ts` | `src/gate_junit.rs` | Shape of the CI gate report |
| `src/rewa/boundaries.ts` | `src/boundaries.rs` | Proposing cases at comparison boundaries |
| `src/rewa/known-failures.ts` | `src/known_failures.rs` | Pinned list of known failing cases |
| `src/rewa/mutate.ts` | `src/mutation.rs` | Mutation testing of a passing port against the recording |
| `src/rewa/drift.ts` | `src/drift.rs` | The drift verdicts, applied to a function trace |
| `src/rewa/app/drift.ts` | `src/drift.rs` | Replaying the original and the port against the recording to find drift |

## Go Anything

[LICENSE-MIT at a18b1336993c460d9f8ea50329c1be2f2c03f217](https://github.com/boracomet/go-anything/blob/a18b1336993c460d9f8ea50329c1be2f2c03f217/LICENSE-MIT)

```text
MIT License

Copyright (c) 2026 Erkam Yaman (erkamyaman), for rust-anything, which this work is derived from
Copyright (c) 2026 the go-anything contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Derived files

Upstream: [boracomet/go-anything](https://github.com/boracomet/go-anything) at `7c8b43b`. The license text above is the same at that commit.

| REWA file | Upstream file | What was adapted |
| --- | --- | --- |
| `src/rewa/app/record.ts` | `internal/app/cases.go`, `internal/app/record.go` | Case layout (`<name>.stdout`, `.stderr`, `.removed`, `.out/`) and the two-run settle |
| `src/rewa/app/replay.ts` | `internal/app/replay.go` | Replaying recorded cases on the candidate |
| `src/rewa/app/snapshot.ts` | `internal/app/run.go` | Fresh-folder sandbox copy and the removed-file list |
| `src/rewa/app/run.ts` | `internal/app/run.go` | Resolving command words that name files of the configuration folder, and sandbox path redaction |
| `src/rewa/app/normalize.ts` | `internal/app/normalize.go` | Timestamp and UUID normalizer patterns |
| `src/rewa/selftest.ts` | `internal/selftest/selftest.go`, `internal/selftest/plants.go` | Planted-candidate self test |
| `src/rewa/mutate.ts` | `internal/mutate/mutate.go` | Single-site mutants of a copy, seeded selection, killed / survived / invalid / inconclusive, a per-mutant time limit as a multiple of the unchanged run |
| `src/rewa/drift.ts` | `internal/drift/drift.go` | The drift verdicts, applied to a function trace |
| `src/rewa/app/drift.ts` | `internal/drift/drift.go` | The drift verdicts (source changed, candidate still old, both differ, candidate regression) |

## Libraries the web check loads

`rewa web` uses these npm packages. They are installed from npm with REWA, not bundled into its files; playwright-core is an optional dependency, and without it `rewa web` reports `incomplete`.

| Package | Version | License | Link | How REWA uses it |
| --- | --- | --- | --- | --- |
| playwright-core | 1.59.1 | Apache-2.0 | [microsoft/playwright](https://github.com/microsoft/playwright) | Drives headless Chromium for `rewa web`: runs the flows, takes aria snapshots and reads network events (`src/rewa/web/browser.ts`, `flow.ts`, `capture.ts`) |
| parse5 | 8.1.1 | MIT | [inikulin/parse5](https://github.com/inikulin/parse5) | Parses page HTML for the canonical DOM (`src/rewa/web/dom.ts`) |

## Parsers for C++ and Rust

REWA reads C++ and Rust programs with these npm packages. They are installed from npm with REWA, not bundled into its files.

| Package | Version | License | Link | How REWA uses it |
| --- | --- | --- | --- | --- |
| @lezer/cpp | 1.1.6 | MIT | [lezer/cpp](https://code.haverbeke.berlin/lezer/cpp) | Finds the functions, structs and enums of a C++ program (`src/adapters/lang/cpp-kit.ts`) |
| @lezer/rust | 1.0.3 | MIT | [lezer/rust](https://code.haverbeke.berlin/lezer/rust) | Finds the functions, structs and enums of a Rust program (`src/adapters/lang/rust-kit.ts`, `rust.ts`, `src/rewa/cargo-state.ts`) |

## Packages used as benchmark data

The benchmarks hold a copy of the source and tests of these npm packages, each with its license file. The copies are in the repository only, not in the npm package.

| Package | Version | License | Copyright | Where |
| --- | --- | --- | --- | --- |
| [compare-versions](https://www.npmjs.com/package/compare-versions) | 6.1.1 | MIT | 2015-2021 Ole Michelsen | `bench/rust-mutants/original` |
| [case-anything](https://www.npmjs.com/package/case-anything) | 3.1.7 | MIT | 2019 Luca Ban - Mesqueeb | `bench/gate-accuracy/originals/case-anything` |
| [ms](https://www.npmjs.com/package/ms) | 4.0.0 | MIT | 2025 Vercel, Inc. | `bench/gate-accuracy/originals/ms` |

## Design references

These projects informed a design. REWA contains no code or text copied from them, so no license text is reproduced.

| Project | Commit | What it informed |
| --- | --- | --- |
| [obra/superpowers](https://github.com/obra/superpowers) | `522986d` | The SessionStart reminder hook pattern of the REWA plugins (`templates/plugins/*/hooks/session-start.mjs`) |
| [morluto/rea](https://github.com/morluto/rea) | `1450af9` | The README layout and the reconstruction handoff (`rewa handoff`) |
| [kalil0321/reverse-api-engineer](https://github.com/kalil0321/reverse-api-engineer) | `67a4d47` | A comparison point for agent tool surfaces; no design was adopted from it |
| [anthropics/skills](https://github.com/anthropics/skills) | `719bc4d` | Skill folder layout and frontmatter |
| [Agent Skills specification](https://agentskills.io/specification) | n/a | Skill `name`, `description`, `license` and `compatibility` fields and the body length limit checked in `tests/catalog/skills-spec.test.ts` |
| [Playwright aria snapshots](https://playwright.dev/docs/aria-snapshots) | n/a | Comparing pages by the YAML of their accessibility tree in `rewa web` |
| [open-wc semantic-dom-diff](https://github.com/open-wc/open-wc) (`packages/semantic-dom-diff`) | n/a | DOM canonicalisation ideas for `src/rewa/web/dom.ts`: sorted attributes and ignore lists; no code copied |
| [nolanlawson/agent-framework-benchmark](https://github.com/nolanlawson/agent-framework-benchmark) | n/a | Gating framework ports on the accessibility tree; the repository has no license, so nothing was copied |
