// Learning the types of a function runs it many times. The next command gets
// them back, as long as no file of the program changed.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource, pythonCommand } from "../../src/adapters/lang/python.js";
import type { SourceAdapter } from "../../src/adapters/types.js";
import { removeTemp } from "../../src/temp.js";

const root = mkdtempSync(join(tmpdir(), "rewa-kept-"));
afterAll(() => removeTemp(root));
const put = (file: string, text: string): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const starts = (): number => (existsSync(join(root, "starts.txt")) ? readFileSync(join(root, "starts.txt"), "utf8").length : 0);

interface Language { title: string; file: string; symbol: string; source: () => SourceAdapter; code: string; unknown: string; test: [file: string, text: string]; more: string; installed: boolean }
const LOG = JSON.stringify(join(root, "starts.txt"));
const LANGUAGES: Language[] = [
  {
    title: "JavaScript", file: "js/major.js", symbol: "major", installed: true, source: () => new NodeSourceAdapter(),
    code: `require("node:fs").appendFileSync(${LOG}, "x")\nexports.major = (a) => { if (!/^\\d+\\.\\d+\\.\\d+$/.test(a)) throw new TypeError("no version"); return +a.split(".")[0] }\n`,
    unknown: `require("node:fs").appendFileSync(${LOG}, "x")\nexports.major = (a) => { throw new TypeError("never") }\n`,
    test: ["js/test/major.js", 'const { major } = require("../major");\nmajor("1.2.3")\n'], more: '\nmajor("4.5.6")\n',
  },
  {
    title: "Python", file: "py/util.py", symbol: "major", installed: spawnSync(pythonCommand(), ["--version"]).status === 0, source: () => createPythonSource(),
    code: `open(${LOG}, "a").write("x")\n\ndef major(a):\n    if a.count(".") != 2:\n        raise TypeError("no version")\n    return int(a.split(".")[0])\n`,
    unknown: `open(${LOG}, "a").write("x")\n\ndef major(a):\n    raise TypeError("never")\n`,
    test: ["py/tests/test_util.py", 'from util import major\n\ndef test_it():\n    major("1.2.3")\n'], more: '\ndef test_more():\n    major("4.5.6")\n',
  },
];

for (const l of LANGUAGES) {
  describe.skipIf(!l.installed)(`the learned types of ${l.title}`, () => {
    const dir = join(root, l.file.split("/")[0]!);
    const unit = { file: l.file.split("/")[1]!, symbol: l.symbol };
    /** One command: an adapter of its own reads the signature. */
    const command = async (): Promise<unknown> => {
      const source = l.source();
      try {
        return await source.readSignature(dir, unit, undefined, true).catch((e: Error) => e.message);
      } finally {
        source.dispose?.();
      }
    };

    it("are kept for the next command until a file changes", async () => {
      put(l.file, l.code);
      put(...l.test);
      const first = await command();
      const ran = starts();
      expect(ran).toBeGreaterThan(0);
      expect(first).toMatchObject({ params: [{ name: "a", type: { t: "str" } }] });
      expect(await command()).toEqual(first);
      expect(starts()).toBe(ran);
      put(l.test[0], l.test[1] + l.more);
      expect(await command()).toEqual(first);
      expect(starts()).toBeGreaterThan(ran);
    });

    it.runIf(l.title === "JavaScript")("are learned again when a library was installed", async () => {
      put(l.file, l.code);
      put(...l.test);
      await command();
      const ran = starts();
      put("js/node_modules/any/package.json", "{}");
      await command();
      expect(starts()).toBeGreaterThan(ran);
    });

    it("are kept as missing too, with the reason", async () => {
      put(l.file, l.unknown);
      put(l.test[0], "");
      const reason = await command();
      const ran = starts();
      expect(reason).toMatch(/nothing declares what a is/);
      expect(await command()).toBe(reason);
      expect(starts()).toBe(ran);
    });
  });
}
