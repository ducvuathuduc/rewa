// A module may offer its functions as properties of one object.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { removeTemp } from "../../src/temp.js";

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-objects-"));
  made.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
const node = new NodeSourceAdapter();
afterAll(() => {
  node.dispose();
  made.forEach((dir) => removeTemp(dir));
});

const RENDER = "function (text, name) { if (!/\\{\\w+\\}/.test(text)) throw new TypeError('Invalid template'); return text.replace(/\\{\\w+\\}/, name) }";
const UMD = (factory: string): string => `(function (root, factory) {
  typeof exports === 'object' && typeof module !== 'undefined' ? module.exports = factory() :
  typeof define === 'function' && define.amd ? define(factory) : (root.engine = factory());
}(this, (function () { 'use strict';
${factory}
})));
`;

describe("functions of an exported object", () => {
  const forms: Record<string, string> = {
    "module.exports = { … }": `function render (text, name) { return (${RENDER})(text, name) }\nmodule.exports = { render, size: (text) => text.length }\n`,
    "export default { … }": `const render = ${RENDER}\nexport default { render, size (text) { return text.length }, version: "1" }\n`,
    "a named object that is filled later": `var engine = { version: "1", render: undefined, size: undefined }\nengine.render = ${RENDER}\nfunction length (text) { return text.length }\nengine.size = length\nexport default engine\n`,
    "an object that a CommonJS file fills later": `const engine = { tags: ["{", "}"] }\nengine.render = ${RENDER}\nengine.size = (text) => text.length\nmodule.exports = engine\n`,
    "a UMD wrapper": UMD(`var engine = { version: "1", render: undefined }\nengine.render = ${RENDER}\nengine.size = function (text) { return text.length }\nreturn engine;`),
    "a UMD wrapper that returns the object": UMD(`function render (text, name) { return (${RENDER})(text, name) }\nreturn { render: render, size: function (text) { return text.length } };`),
    "a UMD wrapper that fills exports": `(function (root, factory) {\n  if (typeof exports === 'object') { factory(exports) } else { factory(root.engine = {}) }\n}(this, function (engine) {\n  engine.render = ${RENDER}\n  engine.size = function (text) { return text.length }\n  return engine\n}));\n`,
  };
  for (const [title, code] of Object.entries(forms)) {
    it(`are read and called: ${title}`, async () => {
      const esm = /^export /m.test(code);
      const root = project({
        "engine.js": code,
        "test/engine.js": `${esm ? 'import engine from "../engine.js"' : 'const engine = require("../engine")'};\nengine.render("Hi {name}", "Ada")\n`,
      });
      expect((await node.discoverUnits(root)).map((u) => u.symbol)).toEqual(["render", "size"]);
      const s = await node.readSignature(root, { file: "engine.js", symbol: "render" }, undefined, true);
      expect(s).toMatchObject({ params: [{ name: "text", type: { t: "str" } }, { name: "name", type: { t: "str" } }], returns: { t: "str" } });
      const [call] = (await node.harvestRealInputs(root, s)).cases;
      expect(await node.runCase(root, s, call!, { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} })).toMatchObject({ kind: "return", value: { t: "str", v: "Hi Ada" } });
    });
  }
});
