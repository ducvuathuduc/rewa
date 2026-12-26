import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { removeTemp } from "../src/temp.js";

it("leaves a folder that another program still uses instead of throwing away the answer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-held-"));
  // Windows does not delete the working directory of a running program.
  const child = spawn(process.execPath, ["-e", 'console.log("up"); setInterval(() => {}, 1000);'], { cwd: dir, windowsHide: true });
  await once(child.stdout, "data");
  expect(() => removeTemp(dir)).not.toThrow();
  child.kill();
  await once(child, "close");
  removeTemp(dir);
  expect(existsSync(dir)).toBe(false);
}, 20_000);
