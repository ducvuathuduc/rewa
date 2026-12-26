# One decision for several contracts

The owner writes a `rewa.project/1` manifest that lists the contracts, the ports and the originals, and gives you its SHA-256.

1. List what blocks a run. This step runs no code. Resolve every blocker it prints.

   ```sh
   rewa project --manifest project.json --sha256 <owner digest> --preflight
   ```

2. Check all contracts and replay each pass once:

   ```sh
   rewa project --manifest project.json --sha256 <owner digest> --json
   ```

3. Repair every failed contract, then repeat step 2 once.

A passing helper says nothing about its callers: report only the contracts that ran. For a CI job add `--junit junit.xml` or `--sarif results.sarif` to step 2. Neither changes the exit code.
