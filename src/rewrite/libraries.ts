// Libraries that the original needs. REWA runs the original to compare it, and
// without them it gives no answer: that says nothing about the port.

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { PYTHON_ENV_VARS, PYTHON_FIXED_VARS, PYTHON_FLAGS, pythonCommand, pythonPackage } from "../adapters/lang/python.js";
import { childEnv, runChild } from "../engine/child-runner.js";
import { few } from "./answer.js";
import type { WorkPackage } from "./plan.js";
import { linked } from "./port.js";
import type { PlannedPackage, Rewrite } from "./state.js";

const FIND = "import importlib.util, sys\nfor name in sys.argv[1:]:\n    if importlib.util.find_spec(name) is None:\n        print(name)";

/**
 * What these packages load and what is not installed. Known for JavaScript, TypeScript and Python: the others do not even
 * compile or load then. `optional`: only what the original goes on without; else only what it needs.
 */
export async function notInstalled(root: string, packages: readonly WorkPackage[], optional = false): Promise<string[]> {
  const out = new Set<string>();
  const loads = (p: WorkPackage): string[] => p.packages.filter((n) => (p.optional?.includes(n) === true) === optional);
  const beside = (dir: string, name: string): boolean => existsSync(join(dir, "node_modules", name)) || (dirname(dir) !== dir && beside(dirname(dir), name));
  for (const p of packages) if (/^(?:type|java)script$/.test(p.language)) for (const name of loads(p)) if (!p.files.some((f) => beside(dirname(join(root, f.path)), name))) out.add(name);
  const python = new Set(packages.filter((p) => p.language === "python").flatMap(loads));
  if (python.size > 0) {
    const r = await runChild({ command: pythonCommand(process.env, process.platform, root), args: [...PYTHON_FLAGS, "-c", FIND, ...python], cwd: root }, { stdin: "", env: childEnv({ toolchainVars: PYTHON_ENV_VARS, vars: PYTHON_FIXED_VARS }), timeoutMs: 30_000 });
    // Where Python itself is missing, that is said elsewhere.
    if (r.kind === "exited" && r.code === 0) for (const name of r.stdout.toString("utf8").split(/\s+/)) if (name !== "") out.add(name);
  }
  return [...out].sort();
}

/** How every reason begins that ends when the libraries are there. */
export const LACKS = "the original does not run without ";
/** The same for a package and everything it uses, as a reason; undefined when nothing is missing. */
export async function lacks(r: Rewrite, packages: readonly PlannedPackage[]): Promise<string | undefined> {
  const ids = new Set(packages.flatMap((p) => [p.id, ...linked(r, p.id, "uses")]));
  const names = await notInstalled(r.root, r.plan.packages.filter((p) => ids.has(p.id)));
  return names.length === 0 ? undefined : `${LACKS}${few(names)}, which ${names.length === 1 ? "is" : "are"} not installed`;
}

export { pythonPackage };

function pythonInstall(root: string, packages: readonly WorkPackage[]): string {
  const fromPyproject = "`python -m pip install .` from pyproject.toml";
  const pyproject = existsSync(join(root, "pyproject.toml"));
  if (existsSync(join(root, "requirements.txt"))) return `\`python -m pip install -r requirements.txt\`${pyproject ? ` (or ${fromPyproject})` : ""}`;
  if (pyproject) return fromPyproject;
  const names = [...new Set(packages.filter((p) => p.language === "python").flatMap((p) => p.packages.map(pythonPackage)))];
  return names.length === 0 ? "`python -m pip install <name>`" : `\`python -m pip install ${names.join(" ")}\``;
}

/** How somebody installs them. */
export function howToInstall(root: string, packages: readonly WorkPackage[]): string {
  const python = packages.some((p) => p.language === "python");
  const node = packages.some((p) => /^(?:type|java)script$/.test(p.language));
  return [...(node ? ["`npm install`"] : []), ...(python ? [pythonInstall(root, packages)] : [])].join(" and ");
}
