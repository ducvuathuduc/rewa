---
name: rewa-repair-guard
description: Accept a repair to a ported function only when it breaks no case the best earlier candidate passed, with the REWA Repair Guard. Keeps the best candidate by digest across repair attempts. Use when you fix a failing port in several attempts or when a fix for one case may break another. Also use before you hand back a repaired port.
license: MIT
compatibility: Requires Node.js 22 or later, plus Go for target go, rustc or Cargo for target rust or cargo, and Python 3 for target python.
---

# Guard a repair loop

Start this Skill as `/rewa-repair-guard` in clients that list Skills as commands, or by asking for the `rewa-repair-guard` Skill. Use it inside the repair step of the `rewa-gate` or `rewa-review` loop for a bundled suite.

## Steps

1. Pick one store for this rewrite, outside the candidate directory. Reuse the same store for every attempt.
2. After each repair, run:

   ```sh
   rewa guard accept --candidate port --suite escape --target go --store ../escape-guard
   ```

   Over MCP, call the `guard` tool with `candidate`, `suite`, `target` and `pool`. It needs a server started with `--approve`.
3. Read `accepted`. Guard rejects a repair that fails any case the stored best passes, even when the failure total drops.
4. When a repair is rejected, read `broken.sample` and `broken.detail`. Fix the broken cases and try again. Keep the reported best path.
5. Pass reviewer cases with `--held-out <file>` and owner files with `--protect <file>`. Keep both outside the candidate.
6. The default retention is per case. `--retention count` compares failure counts only, and the mode is fixed per store.
7. The receipts of the stored best are in `best.json` in the store. Replay the best receipt with the `rewa-review` Skill before you report.

## Rules

- Never edit the oracle, the suite, the held-out file or the store by hand.
- Never delete the store to get a repair accepted.
- Report any failure that remains, even when Guard accepts the best available candidate.

## Definition of done

Never report a port as correct unless `check` returns status `passed` and `verify` replays its receipt with decision `passed`.
At any other status, report each witness and the receipt or run path, and stop.
Take the result from the `check` and `verify` output only, never from your own reading of the code.
