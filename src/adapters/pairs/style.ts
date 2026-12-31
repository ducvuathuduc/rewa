// How a port has to look so the gate can call it: the target signature of a
// Unit and the few conventions a caller cannot guess. `plan` prints both.

import type { CanonicalType, ParamSignature, UnitSignature } from "../../engine/types.js";
import type { PortStyle } from "../types.js";
import { go } from "../lang/go-kit.js";
import { goName } from "../lang/go.js";
import { NamedTypes, inCase, nameInPort, nameWithoutClasses, notWord, portNames, singular } from "../lang/kit.js";
import { mayBeLeftOut } from "../lang/learn.js";
import { snakeCase } from "../lang/rust.js";
import { rust } from "../lang/rust-kit.js";

const last = (symbol: string): string => symbol.slice(symbol.lastIndexOf(".") + 1);
const upper = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);
const nullable = (t: CanonicalType): CanonicalType | undefined => {
  if (t.t !== "union") return undefined;
  const rest = t.of.filter((m) => m.t !== "null" && m.t !== "undefined");
  return rest.length === 1 && rest.length < t.of.length ? rest[0] : undefined;
};

/** Go spelling of the types of a port; a record is a struct. */
class GoTypes extends NamedTypes {
  type(t: CanonicalType, hint: string): string {
    switch (t.t) {
      case "float":
        return "float64";
      case "int":
        return "int64";
      case "bool":
        return "bool";
      case "str":
      case "decimal":
        return "string";
      case "bytes":
        return "[]byte";
      case "datetime":
        return "time.Time";
      case "list":
        return `[]${this.type(t.of, singular(hint))}`;
      case "set":
        return `map[${this.type(t.of, singular(hint))}]struct{}`;
      case "map":
        if (t.fields === undefined || t.fields.some((f) => !/^[A-Za-z]\w*$/.test(f.name))) return `map[${this.type(t.key, singular(hint))}]${this.type(t.value, singular(hint))}`;
        return this.named(hint, t, (name) => `type ${name} struct { ${t.fields!.map((f) => {
          const type = this.type(f.type, f.name);
          return `${upper(f.name)} ${f.optional && !/^(?:\*|\[\]|map|any)/.test(type) ? `*${type}` : type} \`json:"${f.name}${f.optional ? ",omitempty" : ""}"\``;
        }).join("; ")} }`);
      default: {
        const inner = nullable(t);
        return inner === undefined ? "any" : `*${this.type(inner, hint)}`;
      }
    }
  }
}

function pythonType(t: CanonicalType): string {
  const names: Record<string, string> = { float: "float", int: "int", bool: "bool", str: "str", decimal: "Decimal", bytes: "bytes", datetime: "datetime", null: "None", undefined: "None" };
  if (t.t === "list" || t.t === "set") return `${t.t}[${pythonType(t.of)}]`;
  if (t.t === "map") return `dict[${pythonType(t.key)}, ${pythonType(t.value)}]`;
  if (t.t === "union") return [...new Set(t.of.map(pythonType))].join(" | ");
  return names[t.t] ?? "object";
}

function tsType(t: CanonicalType): string {
  const names: Record<string, string> = { float: "number", int: "bigint", bool: "boolean", str: "string", decimal: "string", bytes: "Uint8Array", datetime: "Date" };
  if (t.t === "bool" || t.t === "float" || t.t === "str") {
    if (t.values !== undefined) return t.values.map((v) => (t.t === "str" ? JSON.stringify(v) : t.t === "float" ? String(Number(v)) : v)).join(" | ");
  }
  if (t.t === "list") return t.of.t === "union" || ("values" in t.of && (t.of.values?.length ?? 0) > 1) ? `(${tsType(t.of)})[]` : `${tsType(t.of)}[]`;
  if (t.t === "set") return `Set<${tsType(t.of)}>`;
  if ((t.t === "map" || t.t === "union") && t.self !== undefined) return t.self;
  if (t.t === "map" && t.fields !== undefined) return `{ ${t.fields.map((f) => `${f.name}${f.optional ? "?" : ""}: ${tsType(f.type)}`).join("; ")} }`;
  if (t.t === "map") return t.object ? `Record<${tsType(t.key)}, ${tsType(t.value)}>` : `Map<${tsType(t.key)}, ${tsType(t.value)}>`;
  if (t.t === "union") return t.of.map(tsType).join(" | ");
  // An integer whose whole range a JavaScript number holds exactly needs no bigint: an untyped number of a JavaScript original is a number.
  if (t.t === "int" && t.range !== undefined && BigInt(t.range.min) >= BigInt(Number.MIN_SAFE_INTEGER) && BigInt(t.range.max) <= BigInt(Number.MAX_SAFE_INTEGER)) return "number";
  return names[t.t] ?? t.t;
}

/** `name?: T` for a parameter a call may leave out. In front of one that is always given (not `last`), TypeScript only takes `name: T | undefined`. */
function tsParam(p: { name: string; type: CanonicalType }, name = p.name, last = true): string {
  const rest = p.type.t === "union" ? p.type.of.filter((m) => m.t !== "undefined") : [p.type];
  const optional = p.type.t === "union" && rest.length < p.type.of.length;
  return `${name}${optional && last ? "?" : ""}: ${[...rest.map(tsType), ...(optional && !last ? ["undefined"] : [])].join(" | ")}`;
}

/** `name: T = ...` for a parameter a call may leave out. */
function pythonParam(p: { name: string; type: CanonicalType }): string {
  const rest = p.type.t === "union" ? p.type.of.filter((m) => m.t !== "undefined") : [p.type];
  const optional = p.type.t === "union" && rest.length < p.type.of.length;
  return `${p.name}: ${pythonType({ t: "union", of: rest })}${optional ? " = ..." : ""}`;
}

/** The Unit as its own language writes it. */
export function originalSignature(sourceLang: string, sig: UnitSignature): string {
  const type = sourceLang === "python" ? pythonType : tsType;
  // For a method, what makes the object and the calls before stand in front of its own parameters.
  const list = sig.params.slice(sig.calls === undefined ? 0 : sig.calls + 1).map((p) => (sourceLang === "python" ? pythonParam(p) : tsParam(p))).join(", ");
  return `${sig.calls === undefined ? last(sig.unit.symbol) : sig.unit.symbol}(${list})${sourceLang === "python" ? " ->" : ":"} ${type(sig.returns)}`;
}

export const goStyle: PortStyle = {
  signatures: () => {
    const types = new GoTypes();
    return (sig, throws) => {
      const name = goName(nameWithoutClasses(sig));
      types.begin(name);
      const names = portNames(sig.params, go.words, (n) => (/[_$]/.test(n) ? inCase(n, "camel") : n));
      const params = sig.params.map((p, i) => `${names[i]} ${types.type(p.type, p.name)}`);
      const result = sig.returns.t === "null" || sig.returns.t === "undefined" ? "" : types.type(sig.returns, `${name}Result`);
      return [...types.take(), `func ${name}(${params.join(", ")}) ${throws ? (result === "" ? "error" : `(${result}, error)`) : result}`.trimEnd()].join("\n");
    };
  },
  rules: [
    "Put go.mod and an importable package at the root of the port directory. Standard library only.",
    "When the original can throw, return (T, error). The message must equal the original message.",
    'For an error name other than Error, declare a value at top level and return it or panic with it. The names are ErrRange for RangeError, ErrType for TypeError, ErrValue for ValueError and ErrKey for KeyError. A type of the same name with an Error method, such as ValueError, works too. So does an error class of the program.',
    "Pass a missing or null argument as a nil pointer, slice, map or interface.",
    "A field that can be missing and also null is a pointer. Take map[string]any when the original tells the two apart: only there a missing key and a nil value differ.",
    "If the original reads the clock or randomness, declare var Now = time.Now or var Rand *rand.Rand and use them.",
    "Write float64(x * y) around a product that you add to or subtract from. On ARM processors, such as those of a Mac, Go joins both steps, and the last digit can differ.",
  ],
};

/** Rust spelling of the types of a port. Records and values of several types get a type of their own, declared in front of it. */
class RustTypes extends NamedTypes {
  type(t: CanonicalType, hint: string): string {
    switch (t.t) {
      case "union": {
        const rest = t.of.filter((m) => m.t !== "null" && m.t !== "undefined");
        const inner = rest.length === 0 ? "()" : rest.length === 1 ? this.type(rest[0]!, hint) : this.named(hint, t, (name) => `pub enum ${name} { ${rest.map((m, i) => `${VARIANT[m.t] ?? "Value"}${rest.findIndex((x) => x.t === m.t) === i ? "" : i + 1}(${this.held(this.type(m, `${hint}_${VARIANT[m.t] ?? "value"}`))})`).join(", ")} }`);
        return rest.length > 0 && rest.length < t.of.length ? `Option<${inner}>` : inner;
      }
      case "list":
        return t.items === undefined ? `Vec<${this.type(t.of, singular(hint))}>` : `(${t.items.map((x, i) => this.type(x, `${hint}_${i + 1}`)).join(", ")}${t.items.length === 1 ? "," : ""})`;
      case "map":
        if (t.fields === undefined) return `HashMap<${this.type(t.key, singular(hint))}, ${this.type(t.value, singular(hint))}>`;
        return this.named(hint, t, (name) => `pub struct ${name} { ${t.fields!.map((f) => {
          const type = this.held(this.type(f.type, f.name));
          return `pub ${rustName(f.name)}: ${f.optional && !type.startsWith("Option<") ? `Option<${type}>` : type}`;
        }).join(", ")} }`);
      default:
        return t.t === "undefined" ? rust.types.null : rust.types[t.t].replace("<T>", () => (t.t === "set" ? `<${this.type(t.of, singular(hint))}>` : ""));
    }
  }

  /** A type inside itself needs a box: without one it has no size. */
  private held(type: string): string {
    const [, inner] = /^Option<(.*)>$/.exec(type) ?? [];
    if (inner !== undefined) return `Option<${this.held(inner)}>`;
    return this.open.has(type) ? `Box<${type}>` : type;
  }

  /** How a parameter of this type is passed. A function that returns nothing is called for what it does to its arguments. */
  borrowed(t: CanonicalType, hint: string, changes: boolean): string {
    const type = this.type(t, hint);
    if (changes && (t.t === "list" || t.t === "map" || t.t === "set")) return `&mut ${type}`;
    const of = (s: string): string => (s === "String" ? "&str" : s.startsWith("Vec<") ? `&[${s.slice(4, -1)}]` : /^(?:bool|i64|f64|\(\)|std::time::SystemTime)$/.test(s) ? s : `&${s}`);
    return type.startsWith("Option<") ? `Option<${of(type.slice(7, -1))}>` : of(type);
  }
}

const VARIANT: Readonly<Partial<Record<CanonicalType["t"], string>>> = { str: "Text", float: "Number", int: "Int", bool: "Bool", list: "List", map: "Object", set: "Set", datetime: "Date", bytes: "Bytes" };
/** Rust has no raw form of these. */
const NOT_RAW = "Self crate self super";
const rustName = (name: string): string => {
  const s = notWord(snakeCase(name).replace(/\W+/g, "_").replace(/^(?=\d)/, "_"), NOT_RAW);
  return rust.words.split(" ").includes(s) ? `r#${s}` : s;
};

/** Said below a declaration with more parameters than a Rust programmer likes to pass one by one. */
const orOneStruct = (...lists: (readonly ParamSignature[])[]): string[] =>
  lists.some((params) => params.length > 4) ? ["// Several of these parameters may also be the fields of one struct, under the same names. A Default gives what a call leaves out."] : [];

export const rustStyle: PortStyle = {
  signatures: () => {
    const types = new RustTypes();
    const classes = new Set<string>();
    const failing = (type: string, fails?: boolean): string => (fails ? `Result<${type}, (&'static str, String)>` : type);
    return (sig, throws, makingThrows) => {
      const name = nameInPort(sig.unit);
      types.begin(name);
      const list = (params: readonly ParamSignature[], first?: string): string => {
        const names = portNames(params, "", snakeCase);
        return [...(first === undefined ? [] : [first]), ...params.map((p, i) => `${rustName(names[i]!)}: ${types.borrowed(p.type, p.name, sig.calls === undefined && (sig.returns.t === "null" || sig.returns.t === "undefined"))}`)].join(", ");
      };
      const result = failing(types.type(sig.returns, `${name}_result`), throws);
      // A method that gives a new object of its class back has no type of its own in the signature; it gives Self.
      const givesSelf = sig.calls !== undefined && sig.returns.t === "null" && (sig.returns as { self?: true }).self === true;
      const returned = givesSelf ? failing("Self", throws) : result;
      const fn = (params: string): string => `pub fn ${rustName(name)}(${params})${returned === "()" ? "" : ` -> ${returned}`}`;
      if (sig.calls === undefined) {
        const own = fn(list(sig.params));
        const ofClass = nameWithoutClasses(sig) !== name;
        return [...types.take(), ofClass ? `impl ${sig.unit.symbol.split(".")[0]!} { ${own} }` : own, ...orOneStruct(sig.params)].join("\n");
      }
      // The first method of a class also shows how the object is made and what it lets others read.
      const owner = sig.unit.symbol.split(".")[0]!;
      const after = sig.params[sig.calls]?.after;
      const shown = after?.t === "list" && after.of.t === "map" ? (after.of.fields ?? []) : [];
      const made = classes.has(owner) ? [] : [
        `pub fn new(${list(sig.params.slice(0, sig.calls).map((p) => ({ ...p, name: p.name.replace(/^new /, "") })))}) -> ${failing(owner, makingThrows)}`,
        ...shown.map((f) => `pub fn ${rustName(snakeCase(f.name))}(&self) -> ${types.type(f.type, f.name)}`),
      ];
      const many = orOneStruct(classes.has(owner) ? [] : sig.params.slice(0, sig.calls), sig.params.slice(sig.calls + 1));
      classes.add(owner);
      const lines = [...made, fn(list(sig.params.slice(sig.calls + 1), "&mut self"))];
      return [...types.take(), `impl ${owner} { ${lines.join("; ")} }`, ...many].join("\n");
    };
  },
  rules: rust.rules,
};

const TS_WORDS = "arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield";

export const typescriptStyle: PortStyle = {
  signatures: () => (sig) => {
    const names = portNames(sig.params, TS_WORDS, (n) => n);
    return `export ${sig.access === "default" || sig.access === "module" || sig.unit.symbol === "default" ? "default " : ""}function ${nameWithoutClasses(sig)}(${sig.params.map((p, i) => tsParam(p, names[i], sig.params.slice(i).every((q) => mayBeLeftOut(q.type)))).join(", ")}): ${tsType(sig.returns)}`;
  },
  rules: [
    "Write each module at the same relative path as the original with a .ts extension, or as <name>.ts at the root of the port directory.",
    "Throw an Error whose name and message equal the original's.",
  ],
};
