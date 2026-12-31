// A parameter the original declares as Node's Buffer receives a real Buffer,
// whose toString decodes text; one declared Uint8Array stays a plain Uint8Array.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import type { CaseEnv } from "../../src/adapters/types.js";
import type { Canonical } from "../../src/engine/canonical.js";
import { removeTemp } from "../../src/temp.js";

const root = mkdtempSync(join(tmpdir(), "rewa-buffer-param-"));
afterAll(() => removeTemp(root));
const env: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const source = new NodeSourceAdapter();
afterAll(() => source.dispose());

const text = (s: string): Canonical => ({ t: "str", v: s });
const bytes = (s: string): Canonical => ({ t: "bytes", v: Buffer.from(s, "utf8").toString("base64") });
const answer = async (file: string, symbol: string, args: Canonical[]): Promise<unknown> => {
  const signature = await source.readSignature(root, { file, symbol }, undefined, true);
  const seen = await source.runCase(root, signature, { origin: "real", args }, env);
  return seen.kind === "return" ? seen.value : seen;
};

describe("a Node Buffer parameter", () => {
  writeFileSync(
    join(root, "a.ts"),
    'export function parse(x: Buffer): string { return x.toString("utf8"); }\nexport function kind(x: Uint8Array): string { return Buffer.isBuffer(x) ? "buffer" : "uint8"; }\nexport function bufKind(x: Buffer): string { return Buffer.isBuffer(x) ? "buffer" : "uint8"; }\n',
  );
  writeFileSync(join(root, "jsdoc.js"), "/** @param {Buffer} x @returns {string} */\nexport function parse(x) { return x.toString(\"utf8\"); }\n");

  it("is a real Buffer, so toString decodes its bytes", async () => {
    expect(await answer("a.ts", "parse", [bytes("a=")])).toEqual(text("a="));
    expect(await answer("a.ts", "bufKind", [bytes("a=")])).toEqual(text("buffer"));
    expect(await answer("jsdoc.js", "parse", [bytes("a=")])).toEqual(text("a="));
  });

  it("stays a plain Uint8Array when the original declares Uint8Array", async () => {
    expect(await answer("a.ts", "kind", [bytes("a=")])).toEqual(text("uint8"));
  });
});
