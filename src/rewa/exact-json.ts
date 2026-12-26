// Exact JSON numbers for observation files. JSON.parse rounds every number to
// binary64, so 9007199254740993 and 9007199254740992, 1.0000000000000001 and
// 1, or 1e-400 and 0 would compare equal. parseExact keeps the source token of
// every number and sameExact compares numbers by their exact decimal value.

const NUMBER = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

/** Canonical decimal of a JSON number token: sign, digits without leading or trailing zeros, base-10 exponent. */
export function canonicalNumber(token: string): string {
  const m = NUMBER.exec(token);
  if (!m) throw new Error(`not a JSON number: ${token.slice(0, 40)}`);
  const [, sign, int, frac = "", exp = "0"] = m;
  let digits = (int + frac).replace(/^0+/, "");
  if (digits === "") return sign + "0";
  let exponent = BigInt(exp) - BigInt(frac.length);
  const trimmed = digits.replace(/0+$/, "");
  exponent += BigInt(digits.length - trimmed.length);
  digits = trimmed;
  return `${sign}${digits}e${exponent}`;
}

/** A JSON number kept as its source token. JSON.stringify writes the token back unchanged. */
export class ExactNumber {
  readonly canonical: string;
  constructor(readonly token: string) {
    this.canonical = canonicalNumber(token);
  }
  /** True when a JavaScript number holds exactly this value. */
  get representable(): boolean {
    return jsRepresentable(this.token);
  }
  toJSON(): unknown {
    return (JSON as unknown as { rawJSON(text: string): unknown }).rawJSON(this.token);
  }
}

function numberToken(n: number): string {
  return Object.is(n, -0) ? "-0" : String(n);
}

/** True when Number(token) is exactly the decimal value of token (2^53+1, 1e-400, 1e400 and 1.0000000000000001 are not). */
export function jsRepresentable(token: string): boolean {
  const n = Number(token);
  if (!Number.isFinite(n)) return false;
  return canonicalNumber(token) === canonicalNumber(numberToken(n));
}

/**
 * Deepest array/object nesting parseExact accepts. JSON.parse with a reviver
 * recurses once per level, so a 10000-deep line would overflow the stack
 * (RangeError); observation values nest far less than this.
 */
export const MAX_EXACT_DEPTH = 1000;

/** Array/object nesting depth of JSON text, scanned without recursion; strings are skipped. */
function textDepth(text: string, limit: number): number {
  let depth = 0;
  let max = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i++; // backslash: skip the escaped character
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (c === 0x5b || c === 0x7b) {
      if (++depth > max) max = depth;
      if (max > limit) return max;
    } else if (c === 0x5d || c === 0x7d) depth--;
  }
  return max;
}

/** JSON.parse that keeps every number as an ExactNumber. SyntaxError for invalid or too deeply nested JSON. */
export function parseExact(text: string): unknown {
  if (textDepth(text, MAX_EXACT_DEPTH) > MAX_EXACT_DEPTH) throw new SyntaxError(`JSON nests deeper than ${MAX_EXACT_DEPTH} levels`);
  return JSON.parse(text, (_key, value, context?: { source?: string }) => {
    if (typeof value !== "number") return value;
    if (typeof context?.source !== "string") {
      throw new Error("REWA needs Node 22 JSON source text access (JSON.parse context.source)");
    }
    return new ExactNumber(context.source);
  });
}

/** The first number in value that a JavaScript number cannot hold, as its token. */
export function unrepresentable(value: unknown): string | undefined {
  if (value instanceof ExactNumber) return value.representable ? undefined : value.token;
  if (Array.isArray(value)) {
    for (const v of value) {
      const bad = unrepresentable(v);
      if (bad !== undefined) return bad;
    }
    return undefined;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value)) {
      const bad = unrepresentable(v);
      if (bad !== undefined) return bad;
    }
  }
  return undefined;
}

function numeric(v: unknown): string | undefined {
  if (v instanceof ExactNumber) return v.canonical;
  if (typeof v === "number") return Number.isFinite(v) ? canonicalNumber(numberToken(v)) : "js:" + String(v);
  return undefined;
}

const numberOf = (v: unknown): number => Number(v instanceof ExactNumber ? v.token : v);

/**
 * Deep equality of parsed JSON where numbers compare by exact decimal value
 * (-0 differs from 0). Arrays compare element-wise, including holes; objects
 * compare their own keys regardless of order. `close` says which other numbers
 * may count as the same, when a JavaScript number holds both of them exactly.
 */
export function sameExact(a: unknown, b: unknown, close?: (a: number, b: number) => boolean): boolean {
  const na = numeric(a), nb = numeric(b);
  if (na !== undefined && nb !== undefined && na !== nb && close !== undefined && unrepresentable([a, b]) === undefined) return close(numberOf(a), numberOf(b));
  if (na !== undefined || nb !== undefined) return na === nb;
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const y = b as unknown[];
    if (a.length !== y.length) return false;
    for (let i = 0; i < a.length; i++) {
      if ((i in a) !== (i in y)) return false;
      if (!sameExact(a[i], y[i], close)) return false;
    }
    return true;
  }
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.hasOwn(b, k)) return false;
    if (!sameExact((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], close)) return false;
  }
  return true;
}
