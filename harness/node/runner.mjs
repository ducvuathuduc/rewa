// Twinport Node runner harness: runs one Case of a Unit (task 4.4; Requirements 2.1, 3.2, 3.3;
// design "Runner harness protocol and pinned-environment injection").
//
// Usage: node harness/node/runner.mjs [root]
//
// Reads one Case line from stdin (see src/engine/harness-protocol.ts), applies the
// Pinned_Environment, imports the Unit from `root`/unit.file (root defaults to the
// working directory), calls unit.symbol once and writes exactly one Observation line
// to stdout. The symbol may be a dotted path ("default", "Parser.parse"); a method is
// called with its owner as `this`.
//
// - A returned promise is awaited: fulfilled gives a return Observation, rejected a
//   throw Observation. An unsettled promise keeps the process alive, so the parent's
//   wall limit reports it as a timeout.
// - The Unit's stdout (process.stdout.write, console.log) is captured into the
//   Observation's `stdout` field, capped at 1,048,576 UTF-8 bytes with
//   `stdoutOverflow` set past the cap. Writes made while the Unit module is imported,
//   or after the Unit settled, go to stderr.
// - A problem of the harness itself (bad Case line, missing module or symbol, a value
//   that has no Canonical form) is written to stderr and the process exits non-zero,
//   so the parent records the Case as missing with that reason.
//
// Values on the wire (Canonical_Value):
//   decode: int -> number within +-(2^53 - 1), else bigint; float -> number;
//           decimal -> string; bytes -> Uint8Array; list -> Array; map -> Map;
//           set -> Set; datetime -> Date (the zone is not kept: a Date has none).
//   encode: number -> int when it is an integer within +-(2^53 - 1) and not -0,
//           else float ("nan", "inf", "-inf", "-0" or the shortest round-trip text);
//           bigint -> int; Uint8Array -> bytes; Array -> list; Map -> map;
//           Set -> set; Date -> datetime (ms only). The adapter retags int/float by
//           the Unit_Signature where the declared type says otherwise.
//   The raw Case args are published as globalThis[Symbol.for("twinport.caseArgs")]
//   right before the call, so the adapter's call shim can pass a bigint for an int
//   where the parameter takes both int and float.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { applyPinned } from "./preamble.mjs";

const PROTOCOL_VERSION = 1;
const STDOUT_CAP_BYTES = 1_048_576;
const MAX_VALUE_DEPTH = 64;

class HarnessError extends Error {}
class Unbuildable extends Error {}

// ---------------------------------------------------------------------------
// Stdout: the protocol line goes to the real stream; the Unit's writes are captured.

const stdout = process.stdout;
const realWrite = stdout.write.bind(stdout);
const capture = { mode: "stderr", text: "", bytes: 0, overflow: false };

function chunkText(chunk, encoding) {
  if (typeof chunk === "string") return chunk;
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString(typeof encoding === "string" ? encoding : "utf8");
  }
  return String(chunk);
}

stdout.write = function write(chunk, encoding, cb) {
  const done = typeof encoding === "function" ? encoding : cb;
  const text = chunkText(chunk, typeof encoding === "function" ? undefined : encoding);
  if (capture.mode === "capture") {
    const n = Buffer.byteLength(text, "utf8");
    if (capture.overflow || capture.bytes + n > STDOUT_CAP_BYTES) capture.overflow = true;
    else {
      capture.text += text;
      capture.bytes += n;
    }
  } else {
    process.stderr.write(text);
  }
  if (typeof done === "function") process.nextTick(done);
  return true;
};

// ---------------------------------------------------------------------------
// Canonical_Value decoding (Case args) and encoding (results)

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function decodeFloat(v) {
  if (v === "nan") return NaN;
  if (v === "inf") return Infinity;
  if (v === "-inf") return -Infinity;
  const n = Number(v);
  if (typeof v !== "string" || v.trim() === "" || Number.isNaN(n)) throw new Unbuildable(`float payload ${JSON.stringify(v)}`);
  return n;
}

function decode(c, depth = 1) {
  if (depth > MAX_VALUE_DEPTH + 1) throw new Unbuildable(`value nests deeper than ${MAX_VALUE_DEPTH} levels`);
  switch (c?.t) {
    case "null":
      return null;
    case "undefined":
      return undefined;
    case "bool":
      return c.v;
    case "int": {
      const b = BigInt(c.v);
      return c.big !== true && b >= -MAX_SAFE && b <= MAX_SAFE ? Number(b) : b;
    }
    case "float":
      return decodeFloat(c.v);
    case "str":
    case "decimal":
      return c.v;
    case "bytes":
      return new Uint8Array(Buffer.from(c.v, "base64"));
    case "list": {
      if (!Array.isArray(c.holes) || c.holes.length === 0) return c.v.map((m) => decode(m, depth + 1));
      // A sparse array: holes stay holes, so `i in a` and Object.keys see what the source saw.
      const holes = new Set(c.holes);
      const a = new Array(c.v.length);
      c.v.forEach((m, i) => {
        if (!holes.has(i)) a[i] = decode(m, depth + 1);
      });
      return a;
    }
    case "set":
      return new Set(c.v.map((m) => decode(m, depth + 1)));
    case "map": {
      if (c.object !== true) return new Map(c.v.map(([k, x]) => [decode(k, depth + 1), decode(x, depth + 1)]));
      const o = {};
      // defineProperty: a key such as __proto__ must become a property, not change the object.
      for (const [k, x] of c.v) Object.defineProperty(o, k.v, { value: decode(x, depth + 1), writable: true, enumerable: true, configurable: true });
      return o;
    }
    case "datetime":
      return new Date(Number(BigInt(c.v.ms)));
    default:
      throw new Unbuildable(`unknown Canonical tag ${JSON.stringify(c?.t)}`);
  }
}

function floatText(n) {
  if (Number.isNaN(n)) return "nan";
  if (n === Infinity) return "inf";
  if (n === -Infinity) return "-inf";
  if (Object.is(n, -0)) return "-0";
  return String(n).replace("e+", "e");
}

function describe(v) {
  if (v === null) return "null";
  if (typeof v !== "object") return typeof v;
  return v.constructor?.name ?? "object";
}

function encode(v, depth = 1) {
  if (depth > MAX_VALUE_DEPTH) throw new HarnessError(`result nests deeper than ${MAX_VALUE_DEPTH} levels (or is cyclic)`);
  if (v === null) return { t: "null" };
  switch (typeof v) {
    case "undefined":
      return { t: "undefined" };
    case "boolean":
      return { t: "bool", v };
    case "bigint":
      return { t: "int", v: v.toString() };
    case "number":
      return Number.isSafeInteger(v) && !Object.is(v, -0) ? { t: "int", v: String(v) } : { t: "float", v: floatText(v) };
    case "string":
      return { t: "str", v };
    case "object":
      break;
    default:
      throw new HarnessError(`a ${typeof v} cannot be compared across languages`);
  }
  if (v instanceof Uint8Array) return { t: "bytes", v: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64") };
  if (Array.isArray(v)) {
    const holes = [];
    for (let i = 0; i < v.length; i++) if (!(i in v)) holes.push(i);
    const list = { t: "list", v: Array.from(v, (m) => encode(m, depth + 1)) };
    return holes.length ? { ...list, holes } : list;
  }
  if (v instanceof Set) return { t: "set", v: [...v].map((m) => encode(m, depth + 1)) };
  if (v instanceof Map) return { t: "map", v: [...v].map(([k, x]) => [encode(k, depth + 1), encode(x, depth + 1)]) };
  if (v instanceof Date) {
    const ms = v.getTime();
    if (Number.isNaN(ms)) throw new HarnessError("an invalid Date cannot be compared across languages");
    return { t: "datetime", v: { ms: String(ms) } };
  }
  if (isData(v)) return { t: "map", v: Object.keys(v).map((k) => [{ t: "str", v: k }, encode(v[k], depth + 1)]), object: true };
  throw new HarnessError(`a ${describe(v)} cannot be compared across languages`);
}

/** A plain object, or an instance of a class the program declares: its own properties are its value. */
function isData(v) {
  const proto = Object.getPrototypeOf(v);
  if (proto === null || proto === Object.prototype || Object.getPrototypeOf(proto) === null) return true;
  const ctor = proto.constructor;
  return typeof ctor === "function" && !(v instanceof Error) && !(v instanceof Promise) && /^class\b/.test(Function.prototype.toString.call(ctor));
}

/** The classes an error extends, and whether the program declares it itself. */
function familyOf(e, kind) {
  const names = [];
  for (let p = Object.getPrototypeOf(e); p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    if (typeof p.constructor === "function" && Object.hasOwn(p, "constructor")) names.push(p.constructor.name);
  }
  const ctor = e.constructor;
  const native = typeof ctor !== "function" || /\[native code\]\s*\}$/.test(Function.prototype.toString.call(ctor)) || ctor === globalThis.DOMException || /^ERR_/.test(String(e.code ?? ""));
  return { bases: [...new Set(names)].filter((n) => n !== "" && n !== kind), ...(native ? {} : { own: true }) };
}

function errorOf(e) {
  if (e !== null && typeof e === "object" && typeof e.message === "string") {
    const ctor = typeof e.constructor?.name === "string" ? e.constructor.name : "";
    const name = typeof e.name === "string" && e.name !== "" ? e.name : "Error";
    const kind = name === "Error" && ctor !== "" && ctor !== "Object" ? ctor : name;
    return { kind, message: e.message, ...familyOf(e, kind) };
  }
  let message;
  try {
    message = String(e);
  } catch {
    message = describe(e);
  }
  return { kind: "NonError", message };
}

// ---------------------------------------------------------------------------
// Case line and Unit loading

function readStdin() {
  return new Promise((done, fail) => {
    const parts = [];
    process.stdin.on("data", (b) => parts.push(b));
    process.stdin.on("end", () => done(Buffer.concat(parts).toString("utf8")));
    process.stdin.on("error", fail);
  });
}

function parseCase(line) {
  let c;
  try {
    c = JSON.parse(line);
  } catch {
    throw new HarnessError("Case line is not valid JSON");
  }
  if (c?.v !== PROTOCOL_VERSION) throw new HarnessError(`Case line version ${JSON.stringify(c?.v)} is not ${PROTOCOL_VERSION}`);
  if (typeof c.unit?.file !== "string" || typeof c.unit?.symbol !== "string") throw new HarnessError("Case line has no unit.file/unit.symbol");
  if (!Array.isArray(c.args) || !Array.isArray(c.mutable) || typeof c.env !== "object") throw new HarnessError("Case line lacks args, mutable or env");
  return c;
}

async function loadUnit(root, unit) {
  const path = resolve(root, unit.file);
  let mod;
  try {
    mod = await import(pathToFileURL(path).href);
  } catch (e) {
    throw new HarnessError(`cannot import ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  let owner;
  let fn = mod;
  for (const part of unit.symbol.split(".")) {
    // Node does not see every name of a CommonJS file: all of them are in its default export.
    if (fn === mod && !(part in mod) && mod.default) fn = mod.default;
    if (fn === null || fn === undefined || !(part in Object(fn))) throw new HarnessError(`${unit.file} has no symbol ${unit.symbol}`);
    owner = fn;
    fn = fn[part];
  }
  if (typeof fn !== "function") throw new HarnessError(`${unit.file}#${unit.symbol} is not a function`);
  return { fn, self: owner === mod ? undefined : owner };
}

// ---------------------------------------------------------------------------
// One Case

function emit(obs) {
  capture.mode = "stderr";
  return new Promise((done) => realWrite(`${JSON.stringify(obs)}\n`, done));
}

function finish(kind, payload, args, mutable) {
  const mutated = mutable.map((m) => ({ position: m.position, value: encode(args[m.position]) }));
  const obs = { v: PROTOCOL_VERSION, kind, ...payload, stdout: capture.text, mutated };
  if (capture.overflow) obs.stdoutOverflow = true;
  return emit(obs);
}

async function main() {
  const root = process.argv[2] ?? process.cwd();
  // One line is one Case. Several Cases of one Unit share this process and the imported module.
  const lines = (await readStdin()).split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  let unit;
  for (const line of lines) {
    const c = parseCase(line);
    // Pin before the import so module-level clock and random reads are pinned too.
    applyPinned(c.env);
    unit ??= await loadUnit(root, c.unit);
    await runCase(c, unit);
  }
  process.exit(0);
}

async function runCase(c, { fn, self }) {
  Object.assign(capture, { text: "", bytes: 0, overflow: false });
  let args;
  try {
    args = c.args.map((a) => decode(a));
  } catch (e) {
    if (e instanceof Unbuildable) return emit({ v: PROTOCOL_VERSION, kind: "unbuildable", reason: e.message });
    throw e;
  }

  // Reapply so the random sequence starts at the seed for the call itself.
  applyPinned(c.env);
  // The Case's Canonical args, for a call shim that must tell an int (a bigint in JavaScript) from a float.
  globalThis[Symbol.for("twinport.caseArgs")] = c.args;
  capture.mode = "capture";
  let result;
  try {
    result = fn.apply(self, args);
  } catch (e) {
    return finish("throw", { error: errorOf(e) }, args, c.mutable);
  }
  if (result !== null && (typeof result === "object" || typeof result === "function") && typeof result.then === "function") {
    // Keep the event loop alive: a promise that never settles must reach the wall limit.
    const keepAlive = setInterval(() => undefined, 1 << 30);
    try {
      result = await result;
    } catch (e) {
      return finish("throw", { error: errorOf(e) }, args, c.mutable);
    } finally {
      clearInterval(keepAlive);
    }
  }
  let value;
  try {
    value = encode(result);
  } catch (e) {
    // Who looks for the types wants to know what came instead.
    if (!(e instanceof HarnessError) || process.env.REWA_LEARN !== "1") throw e;
    return finish("throw", { error: { kind: "RewaNoForm", message: typeof result === "function" ? "function" : describe(result) } }, args, c.mutable);
  }
  return finish("return", { value }, args, c.mutable);
}

main().catch((e) => {
  capture.mode = "stderr";
  process.stderr.write(`twinport runner: ${e instanceof Error ? e.message : String(e)}\n`, () => process.exit(2));
});
