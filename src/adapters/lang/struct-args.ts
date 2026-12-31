// A port may take parameters of the original as the fields of one struct, such as
// `tabulate(data, options)` for a function with ten parameters. The arguments of a
// call are then put into that struct, and what the runner tells about the arguments
// is put back in the places of the original. A port may also do without a parameter,
// such as a callback: it then takes the calls that leave it out.

import { type Canonical, str } from "../../engine/canonical.js";
import { NO_PARAMETER } from "../../engine/differ.js";
import type { ObservationView, ParamSignature, UnitSignature } from "../../engine/types.js";

/** A parameter of the port. `fields`: the names of the fields of a struct. `written`: the runner writes that struct out in place of a constructor. */
export interface PortParam {
  name: string;
  fields?: readonly string[];
  written?: true;
}

/** What a parameter of the port takes: one of the original by its position, or several as named fields. */
type Taken = number | { fields: readonly (readonly [name: string, at: number])[] };

/** How the port takes the parameters `given`; undefined when it takes each as it is, or has no place for the others. */
export function takes(given: readonly string[], port: readonly PortParam[], plain: (name: string) => string): readonly Taken[] | undefined {
  const written = port.some((p) => p.written);
  if (!written && given.length <= port.length) return undefined;
  for (const [at, p] of port.entries()) {
    const { fields } = p;
    if (fields === undefined || p.written !== (written ? true : undefined)) continue;
    const beside = new Set(port.filter((q) => q !== p).map((q) => plain(q.name)));
    const inside = given.flatMap((name, i) => {
      const field = beside.has(plain(name)) ? undefined : fields.find((f) => plain(f) === plain(name));
      return field === undefined ? [] : [[field, i] as const];
    });
    const alone = given.map((_, i) => i).filter((i) => !inside.some(([, x]) => x === i));
    if (alone.length === port.length - 1) return port.map((_, i) => (i === at ? { fields: inside } : alone[i < at ? i : i - 1]!));
  }
  const own = port.map((p) => given.findIndex((name) => plain(name) === plain(p.name)));
  return own.every((i, k) => i > (own[k - 1] ?? -1)) ? own : undefined;
}

/** The parameters that a struct of the port has no field for, when it has one for others of them. */
export function lacking(given: readonly string[], port: readonly PortParam[], plain: (name: string) => string): string[] {
  if (given.length <= port.length || takes(given, port, plain)?.some((t) => typeof t !== "number")) return [];
  const beside = new Set(port.map((p) => plain(p.name)));
  const left = port.flatMap((p) => {
    const fields = new Set(p.fields?.map(plain));
    return given.some((name) => fields.has(plain(name))) ? [given.filter((name) => !fields.has(plain(name)) && !beside.has(plain(name)))] : [];
  });
  return left[0] ?? [];
}

const put = (args: readonly Canonical[], how: readonly Taken[]): Canonical[] =>
  how.map((t) => (typeof t === "number" ? args[t]! : { t: "map", object: true, v: t.fields.flatMap(([name, at]): [Canonical, Canonical][] => (args[at]!.t === "undefined" ? [] : [[str(name), args[at]!]])) }));

/** How the arguments of a call reach the port, the signature that its runner needs, and how its answer reads for the original. */
export interface Fit {
  signature: UnitSignature;
  args(args: readonly Canonical[]): Canonical[];
  back(o: ObservationView, args: readonly Canonical[]): ObservationView;
  /** Where an argument of the original goes in the port: the position of a parameter, "field" of a struct, or nowhere. */
  taken(i: number): number | "field" | undefined;
}

/**
 * The fit of a function whose port takes structs, or undefined when it needs none. `step` gives the
 * parameters of a method of the same object, for the calls made before.
 */
export function fitted(signature: UnitSignature, port: { params: readonly PortParam[]; calls?: number }, step: (name: string) => readonly PortParam[] | undefined, plain: (name: string) => string): Fit | undefined {
  const { params, calls } = signature;
  const names = (of: readonly ParamSignature[]): string[] => of.map((p) => p.name.replace(/^new /, ""));
  const one = (n: number, from: number): number[] => Array.from({ length: n }, (_, i) => from + i);
  const shifted = (how: readonly Taken[], by: number): Taken[] => how.map((t) => (typeof t === "number" ? t + by : { fields: t.fields.map(([name, at]) => [name, at + by] as const) }));
  const at = calls ?? 0;
  const own = calls === undefined ? 0 : at + 1;
  const portOwn = port.calls === undefined ? 0 : port.calls + 1;
  const making = calls === undefined ? undefined : takes(names(params.slice(0, at)), port.params.slice(0, port.calls), plain);
  const called = takes(names(params.slice(own)), port.params.slice(portOwn), plain);
  const steps = new Map<string, readonly Taken[] | undefined>();
  /** Arguments that are given for a parameter that the port does not have. */
  const extra = (args: readonly Canonical[], how: readonly Taken[]): number[] => {
    const taken = new Set(how.flatMap((t) => (typeof t === "number" ? [t] : t.fields.map(([, at]) => at))));
    return args.flatMap((v, i) => (taken.has(i) || v.t === "undefined" ? [] : [i]));
  };
  /** A call made before, with its arguments as the port takes them. Its first entry holds the name. */
  const before = (c: Canonical): Canonical => {
    if (c.t !== "map" || c.v[0]?.[1].t !== "str") return c;
    const [first, ...given] = c.v;
    const name = first![1].t === "str" ? first![1].v : "";
    const keys = given.map(([k]) => (k.t === "str" ? k.v : ""));
    if (!steps.has(`${name} ${keys}`)) steps.set(`${name} ${keys}`, takes(keys, step(name) ?? [], plain));
    const how = steps.get(`${name} ${keys}`);
    const values = given.map(([, v]) => v);
    return how === undefined || extra(values, how).length > 0 ? c : { ...c, v: [first!, ...put(values, how).map((v, i): [Canonical, Canonical] => [str(String(i)), v])] };
  };
  const how: Taken[] = [...(calls === undefined ? [] : [...(making ?? one(at, 0)), at]), ...shifted(called ?? one(params.length - own, 0), own)];
  if (called === undefined && (calls === undefined || (making === undefined && port.calls !== calls))) return undefined;
  const direct = how.map((t) => (typeof t === "number" ? params[t]! : { name: "", type: { t: "null" as const } }));
  const taken = (i: number): number | "field" | undefined => {
    for (const [pos, t] of how.entries()) {
      if (typeof t === "number") {
        if (t === i) return pos;
      } else if (t.fields.some(([, at]) => at === i)) return "field";
    }
    return undefined;
  };
  return {
    signature: { ...signature, params: direct, ...(calls === undefined ? {} : { calls: port.calls! }) },
    taken,
    // One argument too many is what the runner then refuses, and `back` says why.
    args: (args) => [...put(args, how).map((v, i) => (calls !== undefined && i === port.calls && v.t === "list" ? { ...v, v: v.v.map(before) } : v)), ...extra(args, how).map((i) => args[i]!)],
    back: (o, args) => {
      const more = extra(args, how);
      if (o.kind === "missing") return more.length === 0 ? o : { ...o, reason: `input cannot be built: ${NO_PARAMETER} ${more.map((i) => params[i]!.name.replace(/^new /, "")).join(", ")}` };
      const told = new Map(o.mutated.map((m) => [how[m.position], m]));
      return { ...o, mutated: params.flatMap((p, position) => (p.mutable ? [{ position, name: p.name, value: told.get(position)?.value ?? args[position]! }] : [])) };
    },
  };
}
