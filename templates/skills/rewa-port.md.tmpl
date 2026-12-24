---
name: rewa-port
description: Use for code migration, porting or rewriting a repository, package, library, CLI or function to another language, including TypeScript to Go. Chuyển toàn bộ repo sang Go. Also handles runtime upgrades.
---

# Rewrite with REWA

Take the user's starting point, requested change, and target language or version. Handle REWA commands and evidence yourself. If the user's intent leaves a material behavior decision open, ask about that behavior in plain language.

## Whole repository or package

You are the implementer. Deliver working source, native tests and a runnable CLI when the original ships one. Start writing files in this turn. Keep the original intact. Work through the complete public surface without stopping for approval of each unit, subject to the user's permissions.

1. For a TypeScript package call REWA plan once with pair typescript->go (or the requested supported pair), repoRoot "." and scope "package". If unavailable, try `rewa repo` or inspect the public entry directly. For Go, check whether go-port/go.mod exists and use Write to create the missing module file immediately. Next read one small source group and write its Go implementation before reading the next group. Work in small edits. Skip unit discovery and recording for this workflow.
2. Write a separate target module (for Go use go-port/ with go.mod, an importable package, and cmd/<bin>/main.go). Preserve existing work. Cross-check the entry, subpaths, aliases, bins and tests. Ignore generated duplicates. Implement the public constants and functions, overloads, byte and string forms, options including explicit zero values, callback inputs, buffers and offsets, errors, randomness and state across calls. Port tests alongside code. Keep a source-to-target API map. Do not substitute a wrapper around the original runtime or a dependency implementing the package.
3. Build and run native tests and the CLI. For Go run go test ./... and go build ./... inside the module. On Windows check C:\Program Files\Go\bin and ~/.local/go/bin if Go is missing from PATH. Scope environment changes to the current process. Do not install tools without permission.
4. Exercise both versions through independent consumers. Use the same fixed inputs, edge cases, errors and ordered calls. Compare random outputs by documented invariants. Check CLI output, stderr and exit status. For src/index.ts packages capture separate source and target JSONL files with rows like {"api":"add","id":"zero","value":0}. Use the public TypeScript name, or cli:<bin>, and the same case IDs. Run `rewa repo --expected source.jsonl --actual target.jsonl` from the source root. Numbers are compared exactly, so write integers beyond 2^53 as the source produced them; exit 3 means a row was refused or an entry is uncovered. Repair differences and rerun. Keep tests and report uncovered behavior. Matching observations alone do not establish full equivalence.

Include each exported constant as its own case. Capture snapshots of mutable state by value at each step. REWA compares every extra row and field, including mutations and callback counts. Additional probes cannot replace a missing public entry. Preserve original test vectors exactly, including Unicode escapes.

MCP record/replay/gate are optional unit checks. MCP has no port or candidate tool. If a signature is unsupported, a check is denied or a tool is unavailable, continue implementation and independent verification. Never pass approve to a tool or change MCP permissions. Use CLI --approve only for an individually authorized command. Do not call a hosted model via the port command unless authorized. Report actual test results and blockers separately. For a whole repo, finish this workflow instead of switching to the bundled examples.

## Individual units and existing contracts

1. Run the original behavior where possible and record representative cases before touching the candidate. Keep the oracle, contract, and owner-controlled tests separate from the files you change.
2. Create the candidate separately and review its behavior. For a supported bundled suite, use `rewa review` with the matching suite, target, and candidate. For a project contract, use `rewa check`. Fix confirmed mismatches and keep their regression tests.
3. For a bundled suite, pass each repair to `rewa guard accept <candidate> --suite <suite> --target <target> --store <directory outside the candidate>`. Reuse the same store within one rewrite. Guard rejects a repair that breaks any case the stored best passes, even when its totals drop; read `broken.sample` and `broken.detail`, fix the broken cases and try again. Keep the reported best path when a repair is rejected; the receipts of the stored best are in `best.json` in the store. Report any remaining failures even if Guard accepts the best available candidate.
4. For the chosen bundled candidate, run `rewa review --verify <best.receipt> --candidate <best.path> --shrink-runs 0 --schedule full` with the same suite, target, and workspace member if used. Verify the held-out receipt with the same challenge file when provided. For a project contract, use `rewa verify` with the original contract and the exact candidate. For a manifest, run `rewa project --manifest <file> --sha256 <pin> --preflight` first and resolve every blocker (missing oracle, uncovered entry, empty trace, missing candidate or checkout) before the full run. A partial or failed check leaves the corresponding behavior unverified.
5. Tell the user which files to use, what behavior you checked, and what remains open. Link the receipt and any failing test. Keep routine setup paths and command flags out of the summary unless the user asks.
