// JSON input files written by hand or by a shell. Windows PowerShell 5.1
// writes UTF-16 with `>` and Out-File, which JSON.parse cannot read and which
// used to surface as a confusing "Unexpected token" error. Digests keep
// hashing the raw bytes; only the parsed text drops a UTF-8 byte order mark.
import { readFileSync } from "node:fs";

/** An input file in an encoding REWA does not read; a usage error (exit 2). */
export class TextFileError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = "TextFileError";
  }
}

/** True for bytes that start with a UTF-16 byte order mark or hold a NUL in the first 64 bytes. */
export function looksUtf16(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) return true;
  return bytes.subarray(0, 64).includes(0);
}

/** Throws TextFileError when `bytes` are UTF-16; `what` names the file in the message. */
export function assertNotUtf16(bytes: Uint8Array, what: string): void {
  if (looksUtf16(bytes)) {
    throw new TextFileError(
      `${what} is UTF-16 (Windows PowerShell 5.1 \`>\` writes UTF-16). Save it as UTF-8, for example: ` +
        "Get-Content in.json | Set-Content -Encoding utf8 out.json",
    );
  }
}

/** UTF-8 text of `bytes` without a leading byte order mark; TextFileError for UTF-16. */
export function utf8Text(bytes: Uint8Array, what: string): string {
  assertNotUtf16(bytes, what);
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Reads and parses a UTF-8 JSON file (a UTF-8 BOM is allowed); TextFileError for UTF-16, SyntaxError for bad JSON. */
export function readUtf8Json(path: string, what: string): unknown {
  return JSON.parse(utf8Text(readFileSync(path), what));
}
