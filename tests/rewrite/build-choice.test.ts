// `rewa app`, `rewa http` and `rewa measure` build a port with the same compiler as the checks of a rewrite: an installed one that links.

import { copyFileSync, linkSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../../src/rewa/app/config.js";
import { runBuild } from "../../src/rewa/app/run.js";
import { runSideBuild } from "../../src/rewa/http/servers.js";

const answer = vi.hoisted(() => ({ probe: async (): Promise<string | undefined> => undefined, asked: 0 }));
vi.mock("../../src/adapters/lang/rust.js", async (actual) => {
  const own = await actual<typeof import("../../src/adapters/lang/rust.js")>();
  return { ...own, rustToolchain: () => ({ ...own.rustToolchain(), probe: () => (answer.asked++, answer.probe()) }) };
});
vi.mock("../../src/setup/doctor.js", async (actual) => ({ ...(await actual<object>()), doctorReport: async () => ({ checks: [{ ok: false }] }), doctorText: () => "cargo   It cannot link. Select another toolchain with: export RUSTUP_TOOLCHAIN=works\n" }));

const dir = mkdtempSync(join(tmpdir(), "rewa-choice-"));
/** A program called cargo that says which toolchain it was told to use. */
const EXE = process.platform === "win32" ? ".exe" : "";
const named = (name: string): string => {
  const to = join(dir, `${name}${EXE}`);
  try {
    linkSync(process.execPath, to);
  } catch {
    copyFileSync(process.execPath, to);
  }
  return to;
};
const [cargo, make] = [named("cargo"), named("make")];
const SAY = ["-e", "process.stdout.write('with ' + (process.env.RUSTUP_TOOLCHAIN ?? 'the default one'))"];
const app = { dir } as AppConfig;
const http = { dir, passEnv: [] };
const before = process.env.RUSTUP_TOOLCHAIN;
afterEach(() => {
  if (before === undefined) delete process.env.RUSTUP_TOOLCHAIN;
  else process.env.RUSTUP_TOOLCHAIN = before;
  answer.asked = 0;
});
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

describe("the build of a port with cargo", () => {
  it("uses the toolchain that links", async () => {
    answer.probe = async () => void (process.env.RUSTUP_TOOLCHAIN = "works") as undefined;
    expect(await runBuild(app, [cargo, ...SAY])).toMatchObject({ ok: true, output: "with works" });
    delete process.env.RUSTUP_TOOLCHAIN;
    expect(await runSideBuild(http, [cargo, ...SAY], "candidate")).toMatchObject({ ok: true, output: "with works" });
  });

  it("does not begin when none links, and says what rewa doctor says", async () => {
    answer.probe = async () => "rustc cannot link a program (no linker)";
    for (const build of [runBuild(app, [cargo, ...SAY]), runSideBuild(http, [cargo, ...SAY], "candidate")])
      await expect(build).rejects.toMatchObject({ exitCode: 3, message: "nothing was built, because this computer cannot build Rust programs now. The port is not the reason:\n    cargo   It cannot link. Select another toolchain with: export RUSTUP_TOOLCHAIN=works\nThen run the same command again." });
  });

  it("is the only one that asks", async () => {
    answer.probe = async () => "rustc cannot link a program (no linker)";
    expect((await runBuild(app, [make, ...SAY])).ok).toBe(true);
    expect(answer.asked).toBe(0);
  });
});
