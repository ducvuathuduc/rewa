# {{product}} gate workflow

Copy the block below into the repository's `AGENTS.md` so Codex runs the {{product}} gate before it reports a port.

<!-- {{plugin}}:gate:start -->
When you port or rewrite code in another language, write the whole port first and then run `npx -y {{npmPackage}} gate --repo <original> --port-dir <port> --approve`. It checks every public function in one run and lists the calls that differ. Repair every function listed as failed, then gate once more. When a function still fails after two repairs, write it again from the source. If it fails again, stop and report it.

Call a port correct only after the gate prints PASSED. On any other result, report the differences and everything that was not checked. Do not edit the original to get a pass. The `${{cli}}-port` Skill has the details.
<!-- {{plugin}}:gate:end -->
