// Regression: Windows PowerShell 5.1 `>` writes UTF-16LE with a BOM. A contract
// or project manifest saved that way used to fail with "Unexpected token" (or
// a UTF-8-BOM manifest with a JSON syntax error); the CLI now names the
// encoding and the fix, with exit 2, and reads a UTF-8 BOM.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/rewa/canonical.js";
import { TextFileError, readUtf8Json } from "../../src/rewa/text-file.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const CLI = join(ROOT, "src", "rewa-cli.ts");
const CONTRACT = join(ROOT, "examples", "date-fns-isvalid", "rewa.contract.json");
const MANIFEST = join(ROOT, "examples", "date-fns-isvalid", "project.json");
const MESSAGE = "is UTF-16 (Windows PowerShell 5.1 `>` writes UTF-16). Save it as UTF-8";

const temp = mkdtempSync(join(tmpdir(), "rewa-utf16-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const utf16le = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
const utf8bom = (text: string) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]);

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, ["--import", TSX, CLI, ...args], { cwd: ROOT, encoding: "utf8", timeout: 120_000 });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("UTF-16 input files (PowerShell 5.1)", () => {
  it("check --contract with a UTF-16LE contract exits 2 and names the encoding", () => {
    const file = join(temp, "contract-utf16.json");
    writeFileSync(file, utf16le(readFileSync(CONTRACT, "utf8")));
    mkdirSync(join(temp, "cand"), { recursive: true });
    const r = cli("check", "--contract", file, "--candidate", join(temp, "cand"), "--runs-dir", join(temp, "runs"));
    expect(r.status, r.out + r.err).toBe(2);
    expect(r.err).toContain(MESSAGE);
    expect(r.err).not.toMatch(/\n\s+at /);
  });

  it("project --preflight with a UTF-16LE manifest exits 2 and names the encoding", () => {
    const bytes = utf16le(readFileSync(MANIFEST, "utf8"));
    const file = join(temp, "project-utf16.json");
    writeFileSync(file, bytes);
    const r = cli("project", "--manifest", file, "--sha256", sha256Hex(bytes), "--preflight");
    expect(r.status, r.out + r.err).toBe(2);
    expect(r.err).toContain(MESSAGE);
    expect(r.err).not.toMatch(/\n\s+at /);
  });

  it("project --preflight reads a UTF-8-BOM manifest", () => {
    const bytes = utf8bom(readFileSync(MANIFEST, "utf8"));
    const file = join(temp, "project-bom.json");
    writeFileSync(file, bytes);
    const r = cli("project", "--manifest", file, "--sha256", sha256Hex(bytes), "--preflight", "--json");
    expect([0, 3], r.out + r.err).toContain(r.status);
    expect(JSON.parse(r.out)).toMatchObject({ schema: "rewa.preflight/1" });
  });

  it("readUtf8Json refuses UTF-16 in either byte order and strips a UTF-8 BOM", () => {
    const le = join(temp, "le.json");
    const be = join(temp, "be.json");
    const bom = join(temp, "bom.json");
    writeFileSync(le, utf16le('{"a":1}'));
    writeFileSync(be, Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('{"a":1}', "utf16le").swap16()]));
    writeFileSync(bom, utf8bom('{"a":1}'));
    expect(() => readUtf8Json(le, "The file")).toThrow(TextFileError);
    expect(() => readUtf8Json(be, "The file")).toThrow(MESSAGE);
    expect(readUtf8Json(bom, "The file")).toEqual({ a: 1 });
  });
});
