---
title: Running code safely
summary: Choose what your agent may execute and which files it can change. Keep your reference inputs under your control.
---

# Running code safely

## Trusted projects

Review runs real code. Use a disposable, isolated environment for code you have not reviewed. Keep sensitive files, credentials and network access out of that environment.

## Private inputs

Keep the original, contract and private cases outside the candidate directory. Add a challenge when the caller depends on a specific order. Hold back cases that the agent should never see while writing a fix.

## Hooks

Hooks are opt-in: `rewa setup --hooks`. For a trusted Go project, opt in to edit and end-of-turn checks for `port/`. An edit runs a short review. The end-of-turn check runs the full schedule and verifies the receipt. It never blocks twice in a row, and a missing toolchain never blocks.

| Client | End of turn |
| --- | --- |
| Claude Code | Requests a fix before stopping |
| Codex CLI | Requests continuation after the hook is trusted |
| Gemini CLI | Requests another attempt |
| Cursor | Sends a follow-up within the client loop limit |
| Kiro | Reports the result |

Review the hook's command in your editor. Client permissions control whether it runs.

## Receipts

A receipt identifies the code, contract, runtime and schedule used in a review. Replay it on the files you plan to merge. A match covers the observations in that run. Keep the full receipt private if inputs contain customer data.

## Refuse path

When REWA cannot build a candidate or reproduce the inputs, it reports `incomplete` (exit 3), never a pass. A Go candidate with a statement that no scheduled call ran is also `incomplete` (`uncovered-code`), because review cannot vouch for code it never ran: add a challenge case that reaches the named block, or remove the block. Inspect the reason before approving the change. A changed source or toolchain needs a new review.
