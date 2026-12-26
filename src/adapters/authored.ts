// Which error messages a program wrote itself. A caller can depend on such a
// text ("Invalid range"), so a port has to keep it; a message of the language's
// own runtime ("Cannot read properties of undefined") has no equal elsewhere.
// Text is looked up in the string literals of the checkout, in any language.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fixedText } from "./lang/literals.js";

const MAX_FILES = 400;
const MAX_BYTES = 3 * 2 ** 20;
const SKIPPED_DIRS = /^(?:\..*|node_modules|dist|build|out|bin|obj|target|vendor|coverage|venv|__pycache__|__tests__|tests?|specs?)$/i;
const TEST_FILE = /(?:^|[._-])(?:tests?|spec)[._-]|(?:Tests?|Spec)\.\w+$/;
/** Languages that share one program: a TypeScript unit may import a JavaScript helper. */
const FAMILIES = [[".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"], [".java", ".kt"]];

function* walked(root: string, unitFile: string): Generator<string> {
  yield join(root, unitFile);
  const own = extname(unitFile).toLowerCase();
  const kinds = FAMILIES.find((f) => f.includes(own)) ?? [own];
  const dirs = [root];
  for (let dir = dirs.shift(); dir !== undefined; dir = dirs.shift()) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && !SKIPPED_DIRS.test(e.name)) dirs.push(join(dir, e.name));
      else if (e.isFile() && kinds.includes(extname(e.name).toLowerCase()) && !TEST_FILE.test(e.name) && relative(join(root, unitFile), join(dir, e.name)) !== "") yield join(dir, e.name);
    }
  }
}

/** The unit's own file first, then the other source files of its language, up to a size that is read in a moment. */
export function sourceFiles(root: string, unitFile: string): string[] {
  const files: string[] = [];
  let bytes = 0;
  try {
    for (const file of walked(root, unitFile)) {
      bytes += statSync(file).size;
      if (files.length >= MAX_FILES || bytes > MAX_BYTES) break;
      files.push(file);
    }
  } catch {
    // A folder that cannot be read only makes fewer files known.
  }
  return files;
}

/** Says of a message whether the program under `root` wrote it: all of it, or the words around the values in it. */
export function authoredMessages(root: string, unitFile: string): (message: string) => boolean {
  const whole = new Set<string>();
  const parts = new Set<string>();
  for (const file of sourceFiles(root, unitFile)) {
    const text = fixedText(readFileSync(file, "utf8"));
    for (const s of text.whole) whole.add(s);
    for (const s of text.parts) parts.add(s);
  }
  return (message) => whole.has(message) || [...parts].some((p) => message.includes(p));
}
