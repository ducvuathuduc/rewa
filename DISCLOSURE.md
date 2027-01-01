# Disclosure

## Reused code

REWA is built on the author's own earlier project, **Twinport**, which lives in this repository under the MIT license. Its first commit is `c47bb98` on 2026-12-08, and the full git history is kept here so the provenance of every line is visible.

Twinport provides the record, replay, fuzz and gate engine, the language adapters, the MCP server and the plugins.

Everything from commit `512cb42` (2026-12-10) onward was written for REWA: the contract with its `check`, `verify` and receipts commands, `evidence show`, the scorer fixes (contract-typed inputs, error matching), the behaviour graph (`src/rewa/graph/`, `graph build`, `graph next`), the date-fns `isValid` example and the `npm run rewa:demo` walkthrough.

## Third-party software and data

- [date-fns](https://github.com/date-fns/date-fns) at `a9739fb` (cloned at run time into `vendor/`, MIT), escape-html and inflection as benchmark subjects.
- Node.js, TypeScript, Go, vitest, fast-check, zod and the MCP TypeScript SDK.

## AI use

The code, tests and documentation were written with the help of AI coding assistants (OpenAI Codex / ChatGPT, Hark and Claude), directed and reviewed by the author. The historical Twinport benchmark used StepFun `step-5` and OpenAI Codex as the agents under test. The REWA `check`, `verify` and `graph` commands call no model and need no API key.
