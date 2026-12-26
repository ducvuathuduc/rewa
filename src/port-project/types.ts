// What the parameters of a package take, as TypeScript itself resolves them.
//
// The inventory (analyze.ts) reads types as text, which is enough for `string`
// but not for `[number, number]`, `Record<string, number>` or a nested object:
// a port with those types cannot receive a text. Here the compiler answers.

import { join } from "node:path";
import { type Said, saidOf } from "../adapters/lang/near.js";
import { type DeclaredParameter, SignatureCache } from "../adapters/lang/node.js";
import type { CanonicalType } from "../engine/types.js";
import type { Binding, Param } from "./analyze.js";

export interface PackageTypes {
  /** By public name: the parameters a call may give. */
  params: Record<string, Param[]>;
  /** By public name: what the declared types allow and no call gives. */
  leftOut: Record<string, string[]>;
  /** By public name: the texts, limits and patterns the function uses. */
  near: Record<string, Said>;
  /** Public names whose result can be undefined and never null: a port without undefined answers null. */
  undefinedOnly: string[];
}

/** The part of a type that JSON can write, undefined when there is none; `left` hears the names of the rest. */
function inJson(t: CanonicalType, name: string, left: (what: string) => void): CanonicalType | undefined {
  switch (t.t) {
    case "null":
    case "undefined":
    case "bool":
    case "float":
    case "str":
      return t;
    case "list": {
      const items = t.items?.map((x) => inJson(x, name, left));
      const of = inJson(t.of, name, left);
      return of === undefined || items?.includes(undefined) ? undefined : { t: "list", of, ...(items === undefined ? {} : { items: items as CanonicalType[] }) };
    }
    case "map": {
      if (t.object !== true) return undefined;
      for (const o of t.omits ?? []) left(`${name}.${o}`);
      if (t.fields === undefined) {
        const value = inJson(t.value, name, left);
        return value === undefined ? undefined : { ...t, value };
      }
      const fields = t.fields.map((f) => ({ ...f, type: inJson(f.type, `${name}.${f.name}`, left) }));
      if (fields.some((f) => f.type === undefined && f.optional !== true)) return undefined;
      for (const f of fields) if (f.type === undefined) left(`${name}.${f.name}`);
      return { ...t, fields: fields.flatMap((f) => (f.type === undefined ? [] : [{ ...f, type: f.type }])) };
    }
    case "union": {
      const of = t.of.map((m) => inJson(m, name, left));
      const rest = of.filter((m) => m !== undefined);
      if (!rest.some((m) => m.t !== "undefined" && m.t !== "null")) return undefined;
      t.of.forEach((m, i) => of[i] === undefined && left(`${name} as a ${KINDS[m.t] ?? m.t}`));
      return rest.length === 1 ? rest[0] : { t: "union", of: rest };
    }
    default:
      return undefined;
  }
}

const KINDS: Partial<Record<CanonicalType["t"], string>> = { int: "bigint", bytes: "Uint8Array", datetime: "Date", set: "Set", map: "Map" };

/**
 * The parameters of every function of the package. A parameter whose type says
 * too little (`any`, a type parameter) keeps the text the inventory has of it.
 * Throws when a call needs a value that JSON cannot write, such as a Date or a
 * callback: the functions of such a package are compared one by one.
 */
export function packageTypes(root: string, bindings: readonly Binding[]): PackageTypes {
  const cache = new SignatureCache();
  const found: PackageTypes = { params: {}, leftOut: {}, near: {}, undefinedOnly: [] };
  try {
    for (const b of bindings) {
      const at = b.declared ?? b;
      const file = join(root, at.file);
      const said = saidOf(cache.textOf(file, at.symbol));
      if (said !== undefined) found.near[b.api] = said;
      if (cache.undefinedOnly(file, at.symbol)) found.undefinedOnly.push(b.api);
      const declared = cache.parameters(file, at.symbol);
      if (declared === undefined) continue;
      const left: string[] = [];
      const params: Param[] = [];
      const known = b.params?.length === declared.length ? b.params : undefined;
      const tail = (i: number): boolean => declared.slice(i).every((p) => p.optional || p.rest);
      for (const [i, p] of declared.entries()) {
        const name = known?.[i]?.name ?? p.name;
        const own = { ...(known?.[i] ?? { name, type: "unknown", optional: p.optional, rest: p.rest, properties: [] }), ...(p.mixed ? { type: "any" } : {}) };
        const form = formOf(p, name, (what) => left.push(what));
        if (form === null) {
          if (!tail(i)) throw Error(`${b.api} takes ${name}, which JSON has no form for`);
          left.push(name);
          break;
        }
        params.push(form === undefined ? own : { ...own, form });
      }
      found.params[b.api] = params;
      if (left.length > 0) found.leftOut[b.api] = [...new Set(left)];
    }
  } finally {
    cache.clear();
  }
  return found;
}

/** The values one argument takes: null when JSON writes none of them, undefined when the type does not say. */
function formOf(p: DeclaredParameter, name: string, left: (what: string) => void): CanonicalType | null | undefined {
  if (p.callback) return null;
  if (p.form === undefined) return undefined;
  const own = p.rest ? (p.form.t === "list" && p.form.items === undefined ? p.form.of : undefined) : p.form;
  return own === undefined ? undefined : (inJson(own, name, left) ?? null);
}
