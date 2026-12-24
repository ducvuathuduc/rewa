import { type Canonical, bool, bytes, float, int, list, parseFloatText, str } from "../../engine/canonical.js";
import type { CanonicalType, Observation } from "../../engine/types.js";

/** Keep arbitrary strings off the line protocol and floats out of decimal conversions. */
export function encodeRustArg(type: CanonicalType, value: Canonical): string {
  if (value.t !== type.t) throw new Error(`expected ${type.t}, got ${value.t}`);
  switch (value.t) {
    case "bool": return value.v + "\n";
    case "int":
      if (BigInt.asIntN(64, BigInt(value.v)) !== BigInt(value.v)) throw new Error("outside Rust i64 range");
      return value.v + "\n";
    case "float": {
      const n = parseFloatText(value.v);
      if (n === undefined) throw new Error("invalid float");
      const b = Buffer.alloc(8);
      b.writeDoubleBE(n);
      return b.toString("hex") + "\n";
    }
    case "str": {
      const b = Buffer.from(value.v);
      if (b.toString() !== value.v) throw new Error("unpaired surrogate in Rust string input");
      return b.toString("hex") + "\n";
    }
    case "bytes": {
      const b = Buffer.from(value.v, "base64");
      return b.length + "\n" + Array.from(b, n => n + "\n").join("");
    }
    case "list":
      if (type.t === "list") return value.v.length + "\n" + value.v.map(v => encodeRustArg(type.of, v)).join("");
  }
  throw new Error(`unsupported Rust argument: ${type.t}`);
}

export function decodeRustResult(type: CanonicalType, data: Buffer, stdout: string): Observation {
  const invalid = (): never => { throw new Error("invalid Rust outcome"); };
  const lines = data.toString("utf8").split("\n");
  if (lines.pop() !== "") invalid();
  let pos = 0;
  const next = () => lines[pos++] ?? invalid();
  function read(t: CanonicalType): Canonical {
    const s = next();
    switch (t.t) {
      case "bool": return s === "true" || s === "false" ? bool(s === "true") : invalid();
      case "int":
        if (!/^-?\d{1,19}$/.test(s) || BigInt.asIntN(64, BigInt(s)) !== BigInt(s)) invalid();
        return int(s);
      case "float": return /^[0-9a-f]{16}$/.test(s) ? float(Buffer.from(s, "hex").readDoubleBE()) : invalid();
      case "str": {
        const text = Buffer.from(s, "hex").toString();
        return Buffer.from(text).toString("hex") === s ? str(text) : invalid();
      }
      case "list":
      case "bytes": {
        if (!/^\d+$/.test(s) || Number(s) > lines.length - pos) invalid();
        const length = Number(s);
        if (t.t === "list") return list(Array.from({ length }, () => read(t.of)));
        const b = Buffer.alloc(length);
        for (let i = 0; i < length; i++) {
          const v = next();
          if (!/^\d{1,3}$/.test(v) || Number(v) > 255) invalid();
          b[i] = Number(v);
        }
        return bytes(b);
      }
      default: return invalid();
    }
  }
  const status = next();
  if (status === "err") {
    const kind = read({ t: "str" });
    const message = read({ t: "str" });
    if (kind.t !== "str" || message.t !== "str" || !kind.v || kind.v === "timeout" || pos !== lines.length) return invalid();
    return { kind: "throw", error: { kind: kind.v, message: message.v }, stdout, mutated: [] };
  }
  if (status !== "ok") return invalid();
  const value = read(type);
  return pos === lines.length ? { kind: "return", value, stdout, mutated: [] } : invalid();
}
