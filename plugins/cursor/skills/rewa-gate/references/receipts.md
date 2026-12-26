# A receipt that another person can replay

A receipt binds one port, one contract and the recorded answers of the original. `rewa verify` checks the digests and runs the port again.

1. Record the original. `--repo` is a git checkout with at least one commit. The command prints the path of the trace file.

   ```sh
   rewa record --pair "typescript->go" --unit "src/dates.ts#addDays" --repo <original> --approve
   ```

   Add real inputs with `--fixture <file>` when the user has them.
2. Check the port, then read `status`: 0 passed, 1 failed, 3 incomplete.

   ```sh
   rewa check --pair "typescript->go" --unit "src/dates.ts#addDays" --repo <original> --trace <trace file> --candidate <port> --json
   ```

   With a contract from the owner, run `rewa check --contract <contract> --candidate <port> --json` instead.
3. Read the first case of each failed group. Do not page through a group. Repair all causes, then repeat step 2 once.

   ```sh
   rewa evidence show --id <evidence id> --run <check run>
   ```

4. Replay the receipt with the owner's copy of the contract. Step 2 without a contract writes one into its run folder as `contract.json`.

   ```sh
   rewa verify --receipt <check run>/receipt.json --contract <contract> --candidate <port> --json
   ```

   Exit codes: 0 passed, 1 failed, 3 incomplete, 4 an invalid receipt.

Contracts do not cover every language yet. When `rewa check` rejects the pair, use `rewa gate` and hand over its report.
