// The Python that a project runs with: its own virtual environment has the
// libraries, the Python on the PATH often has not.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createPythonSource, pythonCommand } from "../../src/adapters/lang/python.js";
import { removeTemp } from "../../src/temp.js";

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-pyenv-"));
  made.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
afterAll(() => made.forEach((dir) => removeTemp(dir)));

const windows = process.platform === "win32";
const inEnvironment = (dir: string): string => (windows ? join(dir, "Scripts", "python.exe") : join(dir, "bin", "python"));
/** An environment as far as finding it goes. */
const environment = (dir: string): Record<string, string> => ({ [`${dir}/pyvenv.cfg`]: "home = /usr/bin\n", [`${dir}/${windows ? "Scripts/python.exe" : "bin/python"}`]: "" });
const usual = windows ? "python" : "python3";

describe("the Python of a project", () => {
  it("is the one of its virtual environment, also for a folder inside of it", () => {
    for (const name of [".venv", "venv", "env"]) {
      const root = project({ "pyproject.toml": "", "src/shop/tax.py": "", ...environment(name) });
      expect(pythonCommand({}, process.platform, root)).toBe(inEnvironment(join(root, name)));
      expect(pythonCommand({}, process.platform, join(root, "src", "shop"))).toBe(inEnvironment(join(root, name)));
    }
  });

  it("is the active environment when the project has none, and what TWINPORT_PYTHON says before both", () => {
    const [root, active] = [project({ "requirements.txt": "", "env/production.py": "" }), project(environment("here"))];
    const own = project({ "setup.py": "", ...environment(".venv") });
    const env = { VIRTUAL_ENV: join(active, "here") };
    expect(pythonCommand({}, process.platform, root)).toBe(usual);
    expect(pythonCommand(env, process.platform, root)).toBe(inEnvironment(env.VIRTUAL_ENV));
    expect(pythonCommand(env, process.platform, own)).toBe(inEnvironment(join(own, ".venv")));
    expect(pythonCommand({ ...env, TWINPORT_PYTHON: "py" }, process.platform, own)).toBe("py");
  });

  it("has nothing to do with an environment that lies above the project", () => {
    const outer = project({ ...environment(".venv"), "app/pyproject.toml": "", "app/a.py": "", "plain/a.py": "" });
    expect(pythonCommand({}, process.platform, join(outer, "app"))).toBe(usual);
    expect(pythonCommand({}, process.platform, join(outer, "plain"))).toBe(usual);
  });
});

describe("a program that needs a library", () => {
  const code = "import pricelist\n\n\ndef net(cents: int) -> int:\n    return pricelist.half(cents)\n\n\ndef gross(cents):\n    return pricelist.half(cents) + cents\n";

  it("runs with the environment that has it, and says which Python that is", { timeout: 120_000 }, async () => {
    const root = project({ "pyproject.toml": "", "shop.py": code });
    expect(spawnSync(usual, ["-m", "venv", "--without-pip", join(root, ".venv")]).status).toBe(0);
    const lib = windows ? join(root, ".venv", "Lib") : join(root, ".venv", "lib", readdirSync(join(root, ".venv", "lib"))[0]!);
    writeFileSync(join(lib, "site-packages", "pricelist.py"), "def half(n):\n    return n // 2\n");
    const source = createPythonSource({ parentEnv: { ...process.env, TWINPORT_PYTHON: "", VIRTUAL_ENV: "" } });
    const signature = await source.readSignature(root, { file: "shop.py", symbol: "gross" }, undefined, true);
    const [answer] = await source.runCases!(root, signature, [{ origin: "generated", args: [{ t: "int", v: "9" }] }], { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} });
    expect(answer).toMatchObject({ kind: "return", value: { v: "13" } });
    expect(source.ranWith!(root)).toBe(`.venv/${windows ? "Scripts/python.exe" : "bin/python"}`);
  });

  it("is named at once with the library and the Python that lacks it", { timeout: 60_000 }, async () => {
    const root = project({ "pyproject.toml": "", "shop.py": code, "requirements.txt": "pricelist\n" });
    const source = createPythonSource({ parentEnv: { ...process.env, TWINPORT_PYTHON: "", VIRTUAL_ENV: "" } });
    const started = Date.now();
    for (const symbol of ["net", "gross"]) {
      await expect(source.readSignature(root, { file: "shop.py", symbol }, undefined, true)).rejects.toThrow(
        `the original does not run without pricelist, which is not installed for ${usual}. Install its libraries with \`${usual} -m pip install -r requirements.txt\`, or \`${usual} -m pip install .\` from pyproject.toml. Then run the same command again`,
      );
    }
    expect(Date.now() - started).toBeLessThan(15_000);
    // Without permission to run the original, nothing is loaded.
    expect((await source.readSignature(root, { file: "shop.py", symbol: "net" })).returns).toEqual({ t: "int" });
    expect(source.ranWith!(root)).toBeUndefined();
  });

  it("is no reason to stop when the program goes on without it", { timeout: 60_000 }, async () => {
    const root = project({ "shop.py": "try:\n    import pricelist\nexcept ImportError:\n    pricelist = None\n\n\ndef net(cents: int) -> int:\n    return cents // 2\n" });
    expect((await createPythonSource().readSignature(root, { file: "shop.py", symbol: "net" }, undefined, true)).params).toHaveLength(1);
  });
});
