// Boundary constants of a source unit: numeric literals that a comparison
// uses (`x > 8640000000000000`). For each constant c REWA proposes c-1, c and
// c+1 as fixture inputs, plus MAX_SAFE_INTEGER-1, MAX_SAFE_INTEGER+1, -0 and
// NaN once per unit, and reports which neighbors no recorded case covers.
// Idea after Rust Anything src/boundaries.rs (MIT); this reads the
// TypeScript AST instead.

import type * as ts from "typescript";
import { compiler } from "../compiler.js";
import { type Canonical, floatText } from "../engine/canonical.js";

type TS = ReturnType<typeof compiler>;

export interface Boundary {
  /** The constant as a number. */
  value: number;
  /** 1-based line of the comparison. */
  line: number;
  /** The comparison as written, cut to 120 characters. */
  text: string;
  /** Index of the parameter on the other side, when it is a bare parameter. */
  param?: number;
}

const COMPARISONS = new Set<string>(["<", "<=", ">", ">=", "===", "!==", "==", "!="]);

function numericValue(t: TS, e: ts.Expression): number | undefined {
  if (t.isNumericLiteral(e)) return Number(e.text.replaceAll("_", ""));
  if (t.isPrefixUnaryExpression(e) && e.operator === t.SyntaxKind.MinusToken && t.isNumericLiteral(e.operand)) return -Number(e.operand.text.replaceAll("_", ""));
  if (t.isParenthesizedExpression(e)) return numericValue(t, e.expression);
  return undefined;
}

function findUnit(t: TS, file: ts.SourceFile, symbol: string | undefined): ts.SignatureDeclaration | undefined {
  if (symbol === undefined) return undefined;
  let found: ts.SignatureDeclaration | undefined;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (t.isFunctionDeclaration(n) && n.name?.text === symbol) found = n;
    else if (t.isVariableDeclaration(n) && t.isIdentifier(n.name) && n.name.text === symbol && n.initializer && (t.isArrowFunction(n.initializer) || t.isFunctionExpression(n.initializer))) found = n.initializer;
    else if (t.isMethodDeclaration(n) && t.isIdentifier(n.name) && n.name.text === symbol) found = n;
    else t.forEachChild(n, visit);
  };
  visit(file);
  return found;
}

/** Comparison constants in `symbol` (or the whole file when it is not found), in source order without repeats. */
export function comparisonConstants(code: string, fileName: string, symbol?: string): Boundary[] {
  const t = compiler();
  const file = t.createSourceFile(fileName, code, t.ScriptTarget.Latest, true);
  const unit = findUnit(t, file, symbol);
  const params = unit ? unit.parameters.map((p) => (t.isIdentifier(p.name) ? p.name.text : "")) : [];
  const out: Boundary[] = [];
  const seen = new Set<string>();
  const visit = (n: ts.Node): void => {
    if (t.isBinaryExpression(n) && COMPARISONS.has(n.operatorToken.getText(file))) {
      for (const [lit, other] of [[n.right, n.left], [n.left, n.right]] as const) {
        const value = numericValue(t, lit);
        if (value === undefined || Number.isNaN(value)) continue;
        const key = Object.is(value, -0) ? "-0" : String(value);
        if (seen.has(key)) break;
        seen.add(key);
        const index = t.isIdentifier(other) ? params.indexOf(other.text) : -1;
        const text = n.getText(file).replace(/\s+/g, " ");
        out.push({ value, line: file.getLineAndCharacterOfPosition(n.getStart(file)).line + 1, text: text.length > 120 ? text.slice(0, 119) + "…" : text, ...(index >= 0 ? { param: index } : {}) });
        break;
      }
    }
    t.forEachChild(n, visit);
  };
  visit(unit ?? file);
  return out;
}

/** c-1, c and c+1; only c when c is not a safe integer and the neighbors would round. */
export function neighbors(c: number): number[] {
  if (Number.isInteger(c) && !Number.isSafeInteger(c)) return [c];
  return [c - 1, c, c + 1];
}

/** Inputs every numeric unit should see once. */
export const EXTRA_VALUES: readonly number[] = [Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER + 1, -0, Number.NaN];

/** A JavaScript number as the Node harness encodes it. */
export function numberCanonical(v: number): Canonical {
  return Number.isSafeInteger(v) && !Object.is(v, -0) ? { t: "int", v: String(v) } : { t: "float", v: floatText(v) };
}

const key = (v: number): string => (Object.is(v, -0) ? "-0" : Number.isNaN(v) ? "nan" : String(v));

/** Every number in recorded arguments: ints, floats, decimals and datetime milliseconds, also inside lists, sets and maps. */
export function recordedNumbers(args: readonly Canonical[]): Set<string> {
  const out = new Set<string>();
  const walk = (c: Canonical): void => {
    switch (c.t) {
      case "int":
      case "decimal":
        out.add(key(Number(c.v)));
        break;
      case "float":
        out.add(c.v === "nan" ? "nan" : c.v === "-0" ? "-0" : c.v === "inf" ? "Infinity" : c.v === "-inf" ? "-Infinity" : key(Number(c.v)));
        break;
      case "datetime":
        out.add(key(Number(c.v.ms)));
        break;
      case "list":
      case "set":
        c.v.forEach(walk);
        break;
      case "map":
        for (const [k, v] of c.v) {
          walk(k);
          walk(v);
        }
        break;
      default:
        break;
    }
  };
  args.forEach(walk);
  return out;
}

export interface BoundaryGap extends Boundary {
  /** Neighbors of the constant that no recorded case uses. */
  missing: number[];
}

/** Constants whose c-1, c or c+1 is missing from the recorded numbers. */
export function boundaryGaps(boundaries: readonly Boundary[], recorded: ReadonlySet<string>): BoundaryGap[] {
  return boundaries
    .map((b) => ({ ...b, missing: neighbors(b.value).filter((v) => !recorded.has(key(v))) }))
    .filter((g) => g.missing.length > 0);
}

/**
 * Fixture lines (`{"origin":"real","args":[...]}`) for the missing values.
 * The value goes to the compared parameter; the other arguments come from
 * `template` (a recorded case). Without a template only one-parameter units
 * get lines.
 */
export function proposedFixture(gaps: readonly BoundaryGap[], extras: readonly number[], params: number, template?: readonly Canonical[]): string[] {
  const lines: string[] = [];
  const seen = new Set<string>();
  const add = (value: number, param: number) => {
    let args: Canonical[];
    if (template !== undefined && param < template.length) args = template.map((a, i) => (i === param ? numberCanonical(value) : a));
    else if (params <= 1) args = [numberCanonical(value)];
    else return;
    const line = JSON.stringify({ origin: "real", args });
    if (!seen.has(line)) lines.push(line);
    seen.add(line);
  };
  for (const g of gaps) for (const v of g.missing) add(v, g.param ?? 0);
  for (const v of extras) add(v, gaps[0]?.param ?? 0);
  return lines;
}

/** Number of parameters of `symbol`, or 0 when it is not found. */
export function parameterCount(code: string, fileName: string, symbol: string): number {
  const t = compiler();
  const file = t.createSourceFile(fileName, code, t.ScriptTarget.Latest, true);
  return findUnit(t, file, symbol)?.parameters.length ?? 0;
}

export { key as numberKey };
