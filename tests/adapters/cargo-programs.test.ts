// The manifest of a crate whose programs are not all written yet.

import { expect, it } from "vitest";
import { withoutMissingPrograms } from "../../src/adapters/lang/cargo.js";

const MANIFEST = `[package]
name = "sqlparse"
version = "0.1.0"
default-run = "sqlformat"

[dependencies]
regex = "1"

[[bin]]
name = "sqlformat"
path = "src/main.rs"

[[bin]]
name = "tokens"
`;
const manifest = (...files: string[]): string => withoutMissingPrograms(MANIFEST, (f) => files.includes(f));

it("leaves out the programs whose file is not there, and nothing else", () => {
  expect(manifest("src/lib.rs", "src/main.rs", "src/bin/tokens.rs").trimEnd()).toBe(MANIFEST.trimEnd());
  const early = manifest("src/lib.rs");
  expect(early).not.toMatch(/\[\[bin\]\]|default-run/);
  expect(early).toContain('[dependencies]\nregex = "1"\n');
  const half = manifest("src/lib.rs", "src/main.rs", "src/bin/other.rs");
  expect(half).toContain('name = "sqlformat"\npath = "src/main.rs"');
  expect(half).toContain('default-run = "sqlformat"');
  expect(manifest("src/bin/tokens.rs")).toMatch(/\[\[bin\]\]\nname = "tokens"/);
});
