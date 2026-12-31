// The install hint for missing libraries: Python distribution names and pyproject.toml.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { howToInstall, pythonPackage } from "../../src/rewrite/libraries.js";
import type { WorkPackage } from "../../src/rewrite/plan.js";

const pkg = (packages: string[]): WorkPackage => ({
  id: "a",
  order: 1,
  wave: 1,
  part: "code",
  language: "python",
  files: [],
  lines: 0,
  uses: [],
  usedBy: [],
  packages,
  tests: [],
});

function withRoot(f: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "rewa-libraries-"));
  try {
    f(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("how to install missing Python libraries", () => {
  it("uses the package name for common import names", () => {
    expect(pythonPackage("yaml")).toBe("PyYAML");
    expect(pythonPackage("PIL")).toBe("Pillow");
    expect(pythonPackage("cv2")).toBe("opencv-python");
    expect(pythonPackage("bs4")).toBe("beautifulsoup4");
    expect(pythonPackage("sklearn")).toBe("scikit-learn");
    expect(pythonPackage("flask")).toBe("flask");
    withRoot((root) => {
      expect(howToInstall(root, [pkg(["yaml", "flask"])])).toBe("`python -m pip install PyYAML flask`");
    });
  });

  it("mentions pyproject.toml when the project has one", () => {
    withRoot((root) => {
      writeFileSync(join(root, "pyproject.toml"), '[project]\nname = "x"\n');
      expect(howToInstall(root, [pkg(["yaml"])])).toBe("`python -m pip install .` from pyproject.toml");
      writeFileSync(join(root, "requirements.txt"), "PyYAML\n");
      expect(howToInstall(root, [pkg(["yaml"])])).toBe("`python -m pip install -r requirements.txt` (or `python -m pip install .` from pyproject.toml)");
    });
  });
});
