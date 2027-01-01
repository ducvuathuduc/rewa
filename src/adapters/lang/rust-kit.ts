// Rust as a language kit (see kit.ts). Rust has no reflection, so the program is
// read with a parser: every public function gets a wrapper in its own module,
// every struct and enum it uses the conversions from and to wire values, and
// the compiler's type inference picks the conversions. What the compiler
// refuses in this added code is left out again, with its reason, so one unusual
// function does not keep the others from being checked.

import { parser } from "@lezer/rust";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cacheFolder } from "../../temp.js";
import { basename, dirname, isAbsolute, join, posix } from "node:path";
import { EARLIER_CALL } from "../../engine/differ.js";
import type { CanonicalType, ObjectField } from "../../engine/types.js";
import { editionOf, lockOf, manifestOfCopy, needsCrates, workspaceTables } from "./cargo.js";
import { type LanguageKit, KitBuildError, type Shell, findTool, harnessDir } from "./kit.js";

type Node = ReturnType<typeof parser.parse>["topNode"];

// ---------------------------------------------------------------------------
// Types

type Type =
  | { k: "ref"; mut: boolean; of: Type }
  | { k: "slice"; of: Type; size?: string }
  | { k: "tuple"; of: Type[] }
  | { k: "bounds"; dyn: boolean; of: Type[] }
  /** `item`: what `Item =` or `Target =` names. */
  | { k: "path"; name: string; path: string; args: Type[]; item?: Type }
  | { k: "fn" };

interface Generics {
  lifetimes: string[];
  types: { name: string; bounds: Type[]; text: string }[];
  consts: boolean;
}

/** What REWA cannot give a value or a type, with the reason. */
class Cannot extends Error {}
const FUNCTION = "a function has no plain value";

const NO_GENERICS: Generics = { lifetimes: [], types: [], consts: false };

class Reader {
  private readonly t: { s: string; at: number }[];
  private i = 0;

  constructor(private readonly text: string) {
    const clean = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => " ".repeat(m.length));
    this.t = [...clean.matchAll(/'[A-Za-z_]\w*(?!')|(?:r#)?[A-Za-z_]\w*|->|::|\d[\w.]*|\S/g)].map((m) => ({ s: m[0], at: m.index }));
  }

  peek(): string {
    return this.t[this.i]?.s ?? "";
  }

  eat(s: string): boolean {
    if (this.peek() !== s) return false;
    this.i++;
    return true;
  }

  next(): string {
    const s = this.peek();
    if (s === "") throw new Cannot("a type REWA cannot read");
    this.i++;
    return s;
  }

  /** Skips to the end of a bracket that was just opened. */
  private skip(open: string, close: string): void {
    for (let depth = 1; depth > 0; ) {
      const s = this.next();
      depth += s === open ? 1 : s === close ? -1 : 0;
    }
  }

  type(): Type {
    const t = this.next();
    if (t === "&") {
      if (this.peek().startsWith("'")) this.i++;
      const mut = this.eat("mut");
      return { k: "ref", mut, of: this.type() };
    }
    if (t === "[") {
      const of = this.type();
      if (!this.eat(";")) return this.eat("]") ? { k: "slice", of } : this.fail();
      const from = this.t[this.i]?.at ?? 0;
      this.skip("[", "]");
      return { k: "slice", of, size: this.text.slice(from, this.t[this.i - 1]!.at) };
    }
    if (t === "(") {
      const of: Type[] = [];
      let comma = false;
      while (!this.eat(")")) {
        of.push(this.type());
        comma = this.eat(",");
      }
      return of.length === 1 && !comma ? of[0]! : { k: "tuple", of };
    }
    if (t === "impl" || t === "dyn") return { k: "bounds", dyn: t === "dyn", of: this.bounds() };
    if (t === "for") {
      this.next();
      this.skip("<", ">");
      return this.type();
    }
    if (t === "fn" || t === "extern" || t === "unsafe") {
      while (t !== "fn" && !this.eat("fn")) this.i++;
      this.next();
      this.skip("(", ")");
      if (this.eat("->")) this.type();
      return { k: "fn" };
    }
    if (t !== "::" && !/^(?:r#)?[A-Za-z_]/.test(t)) this.fail();
    let path = t;
    let name = t;
    if (t === "::") path += name = this.next();
    const args: Type[] = [];
    let item: Type | undefined;
    for (;;) {
      if (this.peek() === "::") {
        this.i++;
        if (this.peek() === "<") continue;
        name = this.next();
        path += `::${name}`;
      } else if (this.eat("<")) {
        while (!this.eat(">")) {
          if (this.peek().startsWith("'")) this.i++;
          else if (this.t[this.i + 1]?.s === "=") {
            this.i += 2;
            item = this.type();
          } else if (/^\d/.test(this.peek())) args.push({ k: "path", name: this.peek(), path: this.next(), args: [] });
          else args.push(this.type());
          this.eat(",");
        }
      } else if (this.peek() === "(" && /^Fn(?:Mut|Once)?$/.test(name)) {
        this.i++;
        this.skip("(", ")");
        if (this.eat("->")) this.type();
        return { k: "fn" };
      } else break;
    }
    return { k: "path", name, path, args, ...(item === undefined ? {} : { item }) };
  }

  bounds(): Type[] {
    const of: Type[] = [];
    do {
      if (this.peek().startsWith("'")) this.i++;
      else if (this.eat("?")) this.type();
      else if (this.eat("(")) {
        of.push(this.type());
        this.eat(")");
      } else if (/^(?:::|for|(?:r#)?[A-Za-z_])/.test(this.peek())) of.push(this.type());
    } while (this.eat("+"));
    return of;
  }

  /** `<'a, T: Bound, const N: usize>`, when it is here. */
  generics(): Generics {
    const g: Generics = { lifetimes: [], types: [], consts: false };
    if (!this.eat("<")) return g;
    while (!this.eat(">")) {
      const t = this.next();
      if (t.startsWith("'")) {
        g.lifetimes.push(t);
        if (this.eat(":")) this.bounds();
      } else if (t === "const") {
        g.consts = true;
        while (this.peek() !== "," && this.peek() !== ">") this.i++;
      } else {
        const from = this.t[this.i]?.at ?? 0;
        const bounds = this.eat(":") ? this.bounds() : [];
        g.types.push({ name: t, bounds, text: this.text.slice(from, this.t[this.i]!.at).replace(/^:/, "").trim() });
        if (this.eat("=")) this.type();
      }
      this.eat(",");
    }
    return g;
  }

  /** Bounds of a `where` clause, added to the type parameters they are about. */
  where(g: Generics): void {
    if (!this.eat("where")) return;
    while (this.peek() !== "" && this.peek() !== "{" && this.peek() !== ";") {
      if (this.peek().startsWith("'")) {
        this.i++;
        if (this.eat(":")) this.bounds();
      } else {
        const about = this.type();
        const from = this.t[this.i]?.at ?? 0;
        const bounds = this.eat(":") ? this.bounds() : [];
        const p = about.k === "path" ? g.types.find((x) => x.name === about.path) : undefined;
        p?.bounds.push(...bounds);
        if (p !== undefined) p.text += `${p.text === "" ? "" : " + "}${this.text.slice(from + 1, this.t[this.i]?.at ?? this.text.length).trim()}`;
      }
      if (!this.eat(",")) return;
    }
  }

  private fail(): never {
    throw new Cannot(`REWA cannot read the type ${this.text.trim().slice(0, 80)}`);
  }
}

// ---------------------------------------------------------------------------
// The program

interface Module {
  path: string[];
  file: string;
  /** Where added code goes: the end of the file or of the `mod` block. */
  end: number;
  /** Reachable from outside by its path. */
  open: boolean;
}

interface Fn {
  module: Module;
  name: string;
  /** Type whose `impl` block holds it. */
  owner?: string;
  /** That block: its own type parameters, and what stands for those of the type. */
  impl?: { type: Type & { k: "path" }; generics: Generics };
  /** The struct or enum it belongs to. */
  of?: Data;
  /** Takes `self`. */
  method: boolean;
  /** Takes `&self`: it cannot change the object. */
  shared?: boolean;
  /** Takes `self` without a reference: the object is gone after it. */
  taken?: boolean;
  /** Comes with a trait of the type, so nothing in the program is written under this name. */
  implied?: true;
  params: { name: string; type: Type }[];
  returns: Type;
  generics: Generics;
  public: boolean;
  error?: string;
}

interface Field {
  name: string;
  label: string;
  type: Type;
  /** Declared `pub`: everybody can read it. */
  open?: true;
}

interface Variant {
  name: string;
  label: string;
  fields?: Field[];
  tuple?: Type[];
  number: boolean;
}

interface Data {
  module: Module;
  name: string;
  /** Others can name it: it is `pub`, and so is the way to it. */
  open: boolean;
  generics: Generics;
  derives: string;
  fields?: Field[];
  tuple?: Type[];
  variants?: Variant[];
}

interface Program {
  functions: Fn[];
  data: Data[];
  aliases: { module: Module; name: string; generics: Generics; type: Type }[];
  /** `Trait Type` for each `impl Trait for Type`. */
  traits: Set<string>;
  /** Places of `mod` items without `pub`, to be opened to the added code. */
  closed: { file: string; at: number; cut: number }[];
}

const isTest = (attributes: string): boolean => /\bcfg\s*\(\s*(?:test\b|all\s*\(\s*test\b)|#\[\s*(?:\w+::)*test\b/.test(attributes);
const rename = (attributes: string): string | undefined => /\brename\s*=\s*"([^"]*)"/.exec(attributes)?.[1];
const bare = (name: string): string => name.replace(/^r#/, "");

/** Items of a file or block with their attributes. */
function items(node: Node, code: string): { item: Node; attributes: string }[] {
  const out: { item: Node; attributes: string }[] = [];
  let before = "";
  for (let n = node.firstChild; n !== null; n = n.nextSibling) {
    if (n.name === "Attribute") before += code.slice(n.from, n.to);
    else if (n.name === "AttributeItem") out.push({ item: n.lastChild!, attributes: n.getChildren("Attribute").map((a) => code.slice(a.from, a.to)).join("") });
    else if (!/^(?:LineComment|BlockComment|[^A-Za-z]+)$/.test(n.name)) {
      out.push({ item: n, attributes: before });
      before = "";
    }
  }
  return out;
}

export function readRustProgram(files: ReadonlyMap<string, string>, root: string): Program {
  const p: Program = { functions: [], data: [], aliases: [], traits: new Set(), closed: [] };
  const displays: { module: Module; impl: NonNullable<Fn["impl"]> }[] = [];
  const shared = new Set<string>();
  const base = posix.dirname(root) === "." ? "" : `${posix.dirname(root)}/`;
  const seen = new Set<string>();

  const fieldsOf = (list: Node, code: string): Field[] => items(list, code).filter((x) => x.item.name === "FieldDeclaration").map(({ item, attributes }) => {
    const text = code.slice(item.from, item.to);
    const m = /^(?:pub(?:\s*\([^)]*\))?\s+)?((?:r#)?\w+)\s*:/.exec(text);
    if (m === null) throw new Cannot("a field REWA cannot read");
    return { name: m[1]!, label: rename(attributes) ?? bare(m[1]!), type: new Reader(text.slice(m[0].length)).type(), ...(/^pub\s+\w/.test(text) ? { open: true as const } : {}) };
  });
  const tupleOf = (list: Node, code: string): Type[] => {
    const r = new Reader(code.slice(list.from + 1, list.to - 1).replace(/#\[[^\]]*\]/g, "").replace(/\bpub(?:\s*\([^)]*\))?\s/g, ""));
    const out: Type[] = [];
    while (r.peek() !== "") {
      out.push(r.type());
      r.eat(",");
    }
    return out;
  };
  const headOf = (item: Node, code: string, keyword: RegExp): Reader => new Reader(code.slice(item.from, item.to).replace(keyword, ""));

  const functionOf = (item: Node, code: string, module: Module, impl?: Fn["impl"]): Fn | undefined => {
    const id = item.getChild("BoundIdentifier");
    const list = item.getChild("ParamList");
    const vis = item.getChild("Vis");
    if (id === null || list === null || vis === null || code.slice(vis.from, vis.to) !== "pub") return undefined;
    const name = code.slice(id.from, id.to);
    const own = code.slice(list.from, list.to);
    const f: Fn = { module, name, method: list.getChild("SelfParameter") !== null || /^\(\s*(?:&\s*(?:'\w+\s+)?)?(?:mut\s+)?self\b/.test(own), shared: /^\(\s*&\s*(?:'\w+\s+)?self\b/.test(own), taken: /^\(\s*(?:mut\s+)?self\s*(?:[,)]|:\s*Self\b)/.test(own), params: [], returns: { k: "tuple", of: [] }, generics: NO_GENERICS, public: false, ...(impl === undefined ? {} : { owner: impl.type.name, impl }) };
    const head = code.slice(item.from, id.from);
    try {
      f.generics = new Reader(code.slice(id.to, list.from)).generics();
      const block = item.getChild("Block");
      const after = new Reader(code.slice(list.to, block?.from ?? item.to));
      f.returns = after.eat("->") ? after.type() : f.returns;
      after.where(f.generics);
      for (const { item: param } of items(list, code)) {
        if (param.name !== "Parameter") continue;
        const text = code.slice(param.from, param.to);
        const colon = /^((?:[^:]|::)*?):(?!:)/.exec(text);
        if (colon === null) throw new Cannot("a parameter REWA cannot read");
        const word = /^(?:mut\s+|ref\s+)*((?:r#)?\w+)\s*$/.exec(colon[1]!)?.[1];
        f.params.push({ name: word === undefined ? `arg${f.params.length}` : bare(word), type: new Reader(text.slice(colon[0].length)).type() });
      }
      if (/\basync\b/.test(head)) throw new Cannot("it is async; give it a plain function that waits for the result");
      if (/\bunsafe\b/.test(head)) throw new Cannot("it is unsafe");
      if (f.generics.consts || impl?.generics.consts) throw new Cannot("it has a const parameter");
    } catch (e) {
      if (!(e instanceof Cannot)) throw e;
      f.error = e.message;
    }
    return f;
  };

  const walk = (node: Node, code: string, module: Module): void => {
    for (const { item, attributes } of items(node, code)) {
      if (isTest(attributes)) continue;
      const vis = item.getChild("Vis");
      const pub = vis !== null && code.slice(vis.from, vis.to) === "pub";
      const id = item.getChild("BoundIdentifier") ?? item.getChild("TypeIdentifier");
      const name = id === null ? "" : code.slice(id.from, id.to);
      try {
        if (item.name === "FunctionItem") {
          const f = functionOf(item, code, module);
          if (f !== undefined) p.functions.push(f);
        } else if (item.name === "ModItem") {
          // Also `pub(super) mod`: what REWA adds at the root of the crate reaches into every module.
          if (!pub) p.closed.push({ file: module.file, at: item.from, cut: vis === null ? 0 : vis.to - item.from });
          const path = [...module.path, bare(name)];
          const block = item.getChild("DeclarationList");
          if (block !== null) walk(block, code, { path, file: module.file, end: block.to - 1, open: module.open && pub });
          else {
            const named = /\bpath\s*=\s*"([^"]+)"/.exec(attributes)?.[1];
            const file = (named === undefined ? [`${base}${path.join("/")}.rs`, `${base}${path.join("/")}/mod.rs`] : [posix.join(posix.dirname(module.file), named)]).find((f) => files.has(f));
            if (file !== undefined && !seen.has(file)) load(file, path, module.open && pub);
          }
        } else if (item.name === "UseDeclaration" && pub) {
          const text = code.slice(item.from, item.to);
          for (const m of text.matchAll(/(\w+)\s*(?=[,};]|as\b)|(\w+)\s*::\s*\*/g)) shared.add(m[1] ?? `${m[2]}::*`);
        } else if (item.name === "TypeItem") {
          const r = headOf(item, code, /^[\s\S]*?\btype\s+\w+/);
          const generics = r.generics();
          if (r.eat("=")) p.aliases.push({ module, name, generics, type: r.type() });
        } else if (item.name === "StructItem" || item.name === "EnumItem") {
          const r = headOf(item, code, /^[\s\S]*?\b(?:struct|enum)\s+\w+/);
          const d: Data = { module, name, open: pub, generics: r.generics(), derives: attributes };
          const named = item.getChild("FieldDeclarationList");
          const tuple = item.getChild("OrderedFieldDeclarationList");
          const variants = item.getChild("EnumVariantList");
          if (named !== null) d.fields = fieldsOf(named, code);
          else if (tuple !== null) d.tuple = tupleOf(tuple, code);
          else if (variants !== null) {
            d.variants = items(variants, code).filter((x) => x.item.name === "EnumVariant").map(({ item: v, attributes: a }): Variant => {
              const own = code.slice(v.from, v.to);
              const vName = /^(?:r#)?\w+/.exec(own)![0];
              const f = v.getChild("FieldDeclarationList");
              const t = v.getChild("OrderedFieldDeclarationList");
              return { name: vName, label: rename(a) ?? bare(vName), number: /^\w+\s*=/.test(own), ...(f === null ? {} : { fields: fieldsOf(f, code) }), ...(t === null ? {} : { tuple: tupleOf(t, code) }) };
            });
          } else d.tuple = [];
          p.data.push(d);
        } else if (item.name === "ImplItem") {
          const block = item.getChild("DeclarationList");
          const r = new Reader(code.slice(item.from, block?.from ?? item.to).replace(/^\s*unsafe\b/, ""));
          r.next();
          const generics = r.generics();
          const first = r.type();
          const owner = r.eat("for") ? r.type() : undefined;
          r.where(generics);
          if (owner !== undefined) {
            if (first.k !== "path" || owner.k !== "path") continue;
            p.traits.add(`${first.name} ${owner.name}`);
            if (first.name === "Display") displays.push({ module, impl: { type: owner, generics } });
          } else if (first.k === "path" && block !== null) {
            for (const { item: m, attributes: a } of items(block, code)) {
              const f = m.name === "FunctionItem" && !isTest(a) ? functionOf(m, code, module, { type: first, generics }) : undefined;
              if (f !== undefined) p.functions.push(f);
            }
          }
        }
      } catch (e) {
        // One item in a form REWA does not know; the rest of the program is still there.
        if (!(e instanceof Cannot)) throw e;
      }
    }
  };
  const load = (file: string, path: string[], open: boolean): void => {
    seen.add(file);
    const code = files.get(file)!;
    walk(parser.parse(code).topNode, code, { path, file, end: code.length, open });
  };
  load(root, [], true);
  const names = new Names(p);
  const reached = (name: string, { open, path }: Module): boolean => open || shared.has(name) || path.some((m) => shared.has(`${m}::*`));
  for (const d of p.data) d.open &&= reached(d.name, d.module);
  // A method is as public as its type, also when its block stands in a private module.
  for (const f of p.functions) {
    f.of = f.impl === undefined ? undefined : names.data(f.impl.type, f.module);
    f.public = f.of?.open ?? reached(f.owner ?? f.name, f.module);
  }
  // `Display` gives a type the method `to_string`, which is how Rust writes toString and __str__.
  for (const { module, impl } of displays) {
    const d = names.data(impl.type, module);
    if (d === undefined || p.functions.some((f) => f.of === d && f.name === "to_string")) continue;
    p.functions.push({ module: d.module, name: "to_string", owner: d.name, of: d, impl, method: true, shared: true, implied: true, params: [], returns: STRING, generics: NO_GENERICS, public: d.open });
  }
  return p;
}

/** The head of an `impl` block for a type with its own names for the type parameters. */
const ownImpl = (d: Data): NonNullable<Fn["impl"]> => ({ type: { k: "path", name: d.name, path: d.name, args: d.generics.types.map((g) => path(g.name)) }, generics: d.generics });

// ---------------------------------------------------------------------------
// Canonical types

const bits = (n: bigint): { min: string; max: string } => ({ min: String(-(1n << (n - 1n))), max: String((1n << (n - 1n)) - 1n) });
const INTS: Record<string, { min: string; max: string }> = Object.fromEntries([8n, 16n, 32n, 64n, 128n].flatMap((n) => [[`i${n}`, bits(n)], [`u${n}`, { min: "0", max: String((1n << n) - 1n) }]]));
INTS.isize = INTS.i64!;
INTS.usize = INTS.u64!;
const LISTS = new Set(["Vec", "VecDeque", "LinkedList", "IntoIter", "Iter"]);
const SETS = new Set(["HashSet", "BTreeSet", "IndexSet"]);
const MAPS = new Set(["HashMap", "BTreeMap", "IndexMap"]);
const HOLDERS = new Set(["Box", "Rc", "Arc", "Cow"]);
/** Places whose value can change behind a shared reference: they show the value itself. */
const CELLS = new Set(["RefCell", "Cell", "Mutex", "RwLock"]);
const PLAIN = new Set(["bool", "f32", "f64", "Ordering", "SystemTime", "Value", "Self", "J"]);
/** Crates whose types stand for plain values: each has a file with their conversions in the harness. */
const VALUE_CRATES = ["indexmap", "serde_json"];
const TEXT = new Set(["str", "String", "char", "Path", "PathBuf"]);

const isUnit = (t: Type): boolean => t.k === "tuple" && t.of.length === 0;
const path = (name: string, full = name, args: Type[] = []): Type => ({ k: "path", name, path: full, args });
const STRING = path("String", "::std::string::String");
const FLOAT = path("f64");
const INT = path("i64");
const BOOL = path("bool");
/** Holds any value as it was sent, for a type parameter that asks for nothing of its own. */
const ANY = path("J", "crate::__rewa::J");
/** What a value of any kind can do too. */
const ASKS_NOTHING = /^(?:Clone|Debug|PartialEq|Eq|Hash|Default|Send|Sync|Sized|Unpin)$/;

function union(of: readonly CanonicalType[]): CanonicalType {
  const flat = of.flatMap((m) => (m.t === "union" ? m.of : [m]));
  const seen = new Set<string>();
  const once = flat.filter((m) => !seen.has(JSON.stringify(m)) && seen.add(JSON.stringify(m)));
  return once.length === 1 ? once[0]! : { t: "union", of: once };
}

class Names {
  constructor(readonly program: Program) {}

  /** Whether `t` names `d`: by its name alone, or by a path that ends with the module of `d` (with the crate name in front, if any). `std::error::Error` names no alias `Error` of the program. */
  private names(d: { module: Module; name: string }, t: Type & { k: "path" }, from: Module): boolean {
    if (d.name !== t.name) return false;
    if (!t.path.includes("::")) return true;
    const at = this.place(t.path, from);
    if (at !== undefined) return at === d.module.path.join("::");
    const parts = t.path.split("::").slice(0, -1).map(bare);
    const mod = d.module.path;
    return parts.length === mod.length ? mod.every((p, i) => p === parts[i]) : parts.length === mod.length + 1 ? mod.every((p, i) => p === parts[i + 1]) : false;
  }

  private pick<T extends { module: Module; name: string }>(all: readonly T[], t: Type & { k: "path" }, from: Module): T | undefined {
    const hits = all.filter((d) => this.names(d, t, from));
    return hits.find((d) => d.module.path.join("::") === from.path.join("::")) ?? (hits.length === 1 ? hits[0] : undefined);
  }

  data(t: Type, from: Module): Data | undefined {
    if (t.k !== "path") return undefined;
    const at = this.place(t.path, from);
    return (at === undefined ? undefined : this.program.data.find((d) => d.name === t.name && d.module.path.join("::") === at)) ?? this.pick(this.program.data, t, from);
  }

  /** The module that `crate::a::X`, `self::X` or `super::X` names. */
  private place(path: string, from: Module): string | undefined {
    const parts = path.split("::").slice(0, -1).map(bare);
    if (!/^(?:crate|self|super)$/.test(parts[0] ?? "")) return undefined;
    const at = parts[0] === "crate" ? [] : [...from.path];
    for (const p of parts) if (p === "super") at.pop(); else if (p !== "crate" && p !== "self") at.push(p);
    return at.join("::");
  }

  /** The type behind `type` aliases. One is used once: `type Result<T> = std::result::Result<T, Error>` has the name of what it stands for. */
  real(t: Type, from: Module, used: readonly object[] = []): Type {
    const a = t.k === "path" && this.pick(this.program.data, t, from) === undefined ? this.pick(this.program.aliases, t, from) : undefined;
    if (a === undefined || t.k !== "path" || used.includes(a)) return t;
    const env = new Map(a.generics.types.map((g, i) => [g.name, t.args[i] ?? STRING]));
    return this.real(replaced(a.type, env), from, [...used, a]);
  }

  canonical(type: Type, from: Module, env: ReadonlyMap<string, Type>, inside: readonly Data[] = []): CanonicalType {
    const t = this.real(type, from);
    const of = (x: Type): CanonicalType => this.canonical(x, from, env, inside);
    if (t.k === "ref") return of(t.of);
    if (t.k === "slice") return t.of.k === "path" && t.of.name === "u8" ? { t: "bytes" } : { t: "list", of: of(t.of) };
    if (t.k === "tuple") {
      if (t.of.length === 0) return { t: "null" };
      const items = t.of.map(of);
      return { t: "list", of: union(items), items };
    }
    if (t.k === "bounds") return of(standsFor(t.of)[0]!);
    if (t.k === "fn") throw new Cannot(FUNCTION);
    const chosen = env.get(t.path);
    if (chosen !== undefined) return of(chosen);
    const d = this.data(t, from);
    if (d !== undefined) {
      if (inside.includes(d)) throw new Cannot(`${d.name} contains itself`);
      const own = new Map(d.generics.types.map((g, i) => [g.name, t.args[i] ?? STRING]));
      const member = (x: Type): CanonicalType => this.canonical(replaced(x, own), d.module, env, [...inside, d]);
      const object = (fields: readonly Field[], more: readonly ObjectField[] = []): CanonicalType => {
        const listed = [...more, ...fields.map((f): ObjectField => ({ name: f.label, type: member(f.type) }))];
        return { t: "map", key: { t: "str" }, value: union(listed.length === 0 ? [{ t: "null" }] : listed.map((f) => f.type)), object: true, fields: listed };
      };
      if (d.fields !== undefined) return object(d.fields);
      if (d.tuple !== undefined) return d.tuple.length === 1 ? member(d.tuple[0]!) : this.canonical({ k: "tuple", of: d.tuple.map((x) => replaced(x, own)) }, d.module, env, [...inside, d]);
      const shapes = d.variants!.filter((v) => v.fields !== undefined).map((v) => ({ v, keys: v.fields!.map((f) => f.label).sort().join() }));
      // Two variants with the same properties are told apart by one more that holds the name.
      const tag = (label: string): ObjectField => ({ name: "type", type: { t: "str", values: [label] } });
      const names = d.variants!.filter((v) => v.fields === undefined && v.tuple === undefined);
      const texts = names.filter((v) => !NULLS.test(v.name)).map((v) => v.label);
      return union([
        ...d.variants!.filter((v) => v.tuple !== undefined).map((v) => (v.tuple!.length === 1 ? member(v.tuple![0]!) : member({ k: "tuple", of: v.tuple! }))),
        ...shapes.map(({ v, keys }) => object(v.fields!, shapes.filter((x) => x.keys === keys).length > 1 ? [tag(v.label)] : [])),
        ...(texts.length === 0 ? [] : [{ t: "str" as const, values: texts }]),
        ...(names.length === texts.length ? [] : [{ t: "null" as const }]),
      ]);
    }
    const first = t.args[0];
    if (t.name in INTS) return { t: "int", range: INTS[t.name]! };
    if (t.name === "f64") return { t: "float" };
    if (t.name === "f32") return { t: "float", single: true };
    if (t.name === "bool") return { t: "bool" };
    if (TEXT.has(t.name)) return { t: "str" };
    if (t.name === "Ordering") return { t: "int", values: ["-1", "0", "1"] };
    if (t.name === "SystemTime") return { t: "datetime" };
    if (first !== undefined) {
      if (LISTS.has(t.name)) return first.k === "path" && first.name === "u8" ? { t: "bytes" } : { t: "list", of: of(first) };
      if (SETS.has(t.name)) return { t: "set", of: of(first) };
      if (MAPS.has(t.name) && t.args[1] !== undefined) return { t: "map", key: of(first), value: of(t.args[1]) };
      if (t.name === "Option") return union([of(first), { t: "null" }]);
      if (HOLDERS.has(t.name) || CELLS.has(t.name) || t.name === "Result") return of(first);
    }
    throw new Cannot(`the type ${t.path} has no value form`);
  }
}

/** Unit variants that stand for null in an enum of values. */
const NULLS = /^(?:Null|None|Nil|Undefined|Missing|Absent)$/;

function replaced(t: Type, env: ReadonlyMap<string, Type>): Type {
  if (env.size === 0) return t;
  switch (t.k) {
    case "ref":
    case "slice":
      return { ...t, of: replaced(t.of, env) };
    case "tuple":
    case "bounds":
      return { ...t, of: t.of.map((x) => replaced(x, env)) };
    case "path":
      return env.get(t.path) ?? { ...t, args: t.args.map((x) => replaced(x, env)), ...(t.item === undefined ? {} : { item: replaced(t.item, env) }) };
    default:
      return t;
  }
}

const asksNothing = (bounds: readonly Type[]): boolean => bounds.every((b) => b.k === "path" && ASKS_NOTHING.test(b.name));

/** Concrete types a type parameter with these bounds may be, the likeliest first. */
function standsFor(bounds: readonly Type[]): Type[] {
  const names = new Set<string>();
  for (const b of bounds) {
    if (b.k === "fn") throw new Cannot(FUNCTION);
    if (b.k !== "path") continue;
    names.add(b.name);
    const a = b.args[0] ?? (b.name === "Deref" ? b.item : undefined);
    if (a !== undefined && /^(?:AsRef|Borrow|Into|Deref)$/.test(b.name)) {
      if (a.k === "slice") return [path("Vec", "::std::vec::Vec", [a.of])];
      if (a.k === "path" && /^(?:str|String|Path|PathBuf|OsStr|Cow)$/.test(a.name)) return [STRING];
      return [a];
    }
    if (b.name === "Pattern") return [STRING];
    if (b.name === "IntoIterator") return [path("Vec", "::std::vec::Vec", [b.item ?? STRING])];
    if (/Iterator$/.test(b.name)) return [path("IntoIter", "::std::vec::IntoIter", [b.item ?? STRING])];
    if (/^(?:Read|Write|BufRead|Seek)$/.test(b.name)) throw new Cannot(`${b.name} is a stream, not a value`);
  }
  const some = (re: RegExp): boolean => [...names].some((n) => re.test(n));
  if (some(/^(?:Add|Sub|Mul|Div|Rem|Neg|Sum|Product|Num|Float|Signed|Real|\w*Assign)$/)) return some(/^(?:Ord|Eq|Hash)$/) ? [INT] : [FLOAT, INT];
  return [...(some(/^Copy$/) ? [] : [STRING]), ...(some(/^(?:Ord|Eq|Hash)$/) ? [] : [FLOAT]), INT, BOOL, ...(asksNothing(bounds) ? [ANY] : [])];
}

/** One type for each of these parameters, the likeliest first; one that asks for nothing is any value at once. */
function choices(params: Generics["types"], any = false): ReadonlyMap<string, Type>[] {
  const each = params.map((g) => ({ name: g.name, of: any && asksNothing(g.bounds) ? [ANY] : standsFor(g.bounds) }));
  return Array.from({ length: Math.max(1, ...each.map((c) => c.of.length)) }, (_, i) => {
    const env = new Map(each.map((c) => [c.name, c.of[Math.min(i, c.of.length - 1)]!]));
    // One parameter may be named in the bounds of another: `I: IntoIterator<Item = S>, S: AsRef<str>`.
    return new Map([...env].map(([k, t]) => [k, replaced(t, env)]));
  });
}

/** Source text of a type for a `let` in added code. */
function written(t: Type): string {
  switch (t.k) {
    case "ref":
      return `&'static ${t.mut ? "mut " : ""}${written(t.of)}`;
    case "slice":
      return `[${written(t.of)}${t.size === undefined ? "" : `; ${t.size}`}]`;
    case "tuple":
      return `(${t.of.map((x) => `${written(x)},`).join(" ")})`;
    case "bounds":
      return t.dyn ? `dyn ${t.of.map(written).join(" + ")}` : written(standsFor(t.of)[0]!);
    case "path":
      return `${t.path}${t.args.length === 0 ? "" : `<${t.args.map(written).join(", ")}>`}`;
    default:
      throw new Cannot(FUNCTION);
  }
}

const some = (t: Type, test: (t: Type) => boolean): boolean => test(t) || (t.k === "ref" || t.k === "slice" ? some(t.of, test) : t.k === "tuple" || t.k === "bounds" ? t.of.some((x) => some(x, test)) : t.k === "path" ? [...t.args, ...(t.item === undefined ? [] : [t.item])].some((x) => some(x, test)) : false);

// ---------------------------------------------------------------------------
// Added code

const W = "crate::__rewa";
const RESULT = "::std::result::Result";
/** An error `e` of the program as an answer. */
const ERROR = `{ use ${W}::{NameFault as _, NamePair as _, NameDebug as _, NameAny as _, SaysDisplay as _, SaysPair as _, SaysFault as _, SaysDebug as _, SaysAny as _}; let w = ${W}::Of(&e); ${W}::threw((&&&w).name(), (&&&&w).says()) }`;
const NO_KIND = "one of its type parameters is a function or a stream";
const TEXTUAL = (t: Type): boolean => (t.k === "ref" ? TEXTUAL(t.of) : t.k === "path" && (TEXT.has(t.name) || (HOLDERS.has(t.name) && t.args.some(TEXTUAL))));
const text = (s: string): string => `"${s.replace(/[\\"]/g, "\\$&")}"`;

interface Chunk {
  id: number;
  module: Module;
  code: string;
  /** What is lost without it. */
  of: { fn: Fn } | { type: string };
}

interface Wrapper {
  fn: Fn;
  symbol: string;
  /** What makes the object, for a method called after other calls. */
  made?: Fn;
  /** Ways to call it, the first that takes the values counts. Each is a piece of code with the pieces it needs. */
  ways: number[][];
  env: ReadonlyMap<string, Type>;
  /** Why it cannot be called on an object that other calls came before. */
  error?: string;
}

/** An object of a type: the type as code anywhere in the crate, and what stands for its type parameters. */
interface Kind {
  type: string;
  args: readonly Type[];
}

class Added {
  readonly chunks: Chunk[] = [];
  readonly wrappers: Wrapper[] = [];
  /** Public methods of a type that REWA cannot make, by type. */
  private readonly alone = new Map<string, { module: Module; owner: string; methods: Fn[]; why?: string }>();
  private readonly names: Names;

  constructor(private readonly program: Program) {
    this.names = new Names(program);
    const reads = new Set<Data>();
    const writes = new Set<Data>();
    const faults = new Set<Data>();
    const symbols = new Set<string>();
    for (const fn of program.functions) {
      const symbol = this.symbolOf(fn);
      if (!fn.public || symbols.has(symbol)) continue;
      const kinds = this.kindsOf(fn);
      const makers = kinds.flatMap((kind) => { const code = fn.method ? this.receiver(fn, kind) : ""; return code === undefined ? [] : [{ kind, code }]; });
      if (fn.method && makers.length === 0) {
        const of = [...(fn.of ?? fn).module.path, fn.owner!].join("::");
        const alone = this.alone.get(of) ?? { module: (fn.of ?? fn).module, owner: fn.owner!, methods: [] };
        this.alone.set(of, { ...alone, methods: [...alone.methods.filter((f) => f.name !== fn.name), fn] });
        continue;
      }
      symbols.add(symbol);
      const w: Wrapper = { fn, symbol, ways: [], env: new Map() };
      this.wrappers.push(w);
      if (makers.length === 0) fn.error ??= NO_KIND;
      if (fn.error !== undefined) continue;
      try {
        for (const { kind, code } of makers) for (const own of choices(fn.generics.types)) {
          const env = new Map([...this.within(fn, kind), ...own]);
          if (w.ways.length === 0) w.env = env;
          // A type named only in a bound: `T: Into<Input>` takes an `Input`.
          for (const p of fn.params) this.reach(replaced(p.type, env), fn.module, reads);
          w.ways.push([this.add(fn.module, this.wrapper(fn, kind, code, env), { fn })]);
        }
        for (const p of fn.params) if (p.type.k === "ref" && p.type.mut) this.reach(p.type, fn.module, writes);
        this.reach(this.selfless(fn.returns, fn), fn.module, writes);
        this.faulty(fn, faults);
      } catch (e) {
        if (!(e instanceof Cannot)) throw e;
        fn.error = this.unfit(fn) ?? e.message;
      }
    }
    this.objects(reads, writes, faults);
    for (const d of faults) for (const f of d.fields ?? []) if (KIND_FIELD.test(f.name)) this.reach(f.type, d.module, writes);
    for (const d of reads) this.add(d.module, this.reading(d), { type: d.name });
    for (const d of writes) this.add(d.module, this.writing(d), { type: d.name });
    for (const d of faults) this.add(d.module, this.fault(d), { type: d.name });
  }

  private add(module: Module, code: string, of: Chunk["of"]): number {
    const id = this.chunks.length;
    this.chunks.push({ id, module, code: code.replaceAll("$ID", String(id)).replace(/\s*\n\s*/g, " "), of });
    return id;
  }

  private symbolOf(fn: Fn): string {
    return [...(fn.of ?? fn).module.path, ...(fn.owner === undefined ? [] : [fn.owner]), fn.name].join("::");
  }

  /** The structs and enums a type is made of. */
  private reach(type: Type, from: Module, into: Set<Data>): void {
    const t = this.names.real(type, from);
    const d = this.names.data(t, from);
    if (d !== undefined && !into.has(d)) {
      into.add(d);
      for (const x of [...(d.fields ?? []).map((f) => f.type), ...(d.tuple ?? []), ...(d.variants ?? []).flatMap((v) => [...(v.fields ?? []).map((f) => f.type), ...(v.tuple ?? [])])]) this.reach(x, d.module, into);
    }
    if (t.k === "ref" || t.k === "slice") this.reach(t.of, from, into);
    else if (t.k === "tuple" || t.k === "bounds") t.of.forEach((x) => this.reach(x, from, into));
    else if (t.k === "path") [...t.args, ...(t.item === undefined ? [] : [t.item])].forEach((x) => this.reach(x, from, into));
  }

  /** The error type of a function that returns a Result. */
  private faulty(fn: Fn, into: Set<Data>): void {
    const r = this.names.real(fn.returns, fn.module);
    const e = r.k === "path" && r.name === "Result" ? this.names.data(this.names.real(r.args[1] ?? STRING, fn.module), fn.module) : undefined;
    if (e !== undefined) into.add(e);
  }

  /** A return type with the type of the block in the place of `Self`. */
  private selfless(type: Type, fn: Fn): Type {
    return fn.impl === undefined ? type : replaced(type, new Map([["Self", fn.impl.type]]));
  }

  // --- Types with type parameters

  /** The types an object may have, for a function of an `impl` block: one for each way to fill the type parameters. */
  private kindsOf(fn: Fn): Kind[] {
    if (fn.impl === undefined) return [{ type: "", args: [] }];
    if (fn.of === undefined) return [{ type: fn.impl.type.path, args: [] }];
    const d = fn.of;
    const beside = this.program.functions.filter((f) => f.public && f.of === d && f.impl !== undefined);
    const params = d.generics.types.map((g, i) => {
      const given = beside.flatMap(({ impl }) => { const a = impl!.type.args[i]; return a?.k === "path" ? (impl!.generics.types.find((x) => x.name === a.path)?.bounds ?? []) : []; });
      return { ...g, bounds: [...g.bounds, ...given] };
    });
    const own = ["crate", ...d.module.path.map(rawName), d.name].join("::");
    try {
      return choices(params, true).map((env) => {
        const args = params.map((g) => env.get(g.name)!);
        return { type: `${own}${args.length === 0 ? "" : `<${args.map(written).join(", ")}>`}`, args };
      });
    } catch (e) {
      if (!(e instanceof Cannot)) throw e;
      return [];
    }
  }

  /** What the type parameters of the block around a function are for an object of this kind. */
  private within({ impl }: Fn, { args }: Kind): Map<string, Type> {
    return new Map((impl?.type.args ?? []).flatMap((a, i): [string, Type][] => (a.k === "path" && args[i] !== undefined && impl!.generics.types.some((g) => g.name === a.path) ? [[a.path, args[i]]] : [])));
  }

  // --- Objects

  /**
   * What makes the object of a class: `new`, else a struct written out when all its fields are public, else its
   * default. It takes the parameters of the constructor.
   */
  private maker(d: Data): Fn | undefined {
    const made = this.program.functions.find((f) => f.of === d && f.public && f.name === "new" && !f.method);
    if (made !== undefined) return made;
    const own: Fn = { module: d.module, name: "default", owner: d.name, of: d, impl: ownImpl(d), method: false, params: [], returns: path("Self"), generics: NO_GENERICS, public: true };
    if (d.fields !== undefined && d.fields.length > 0 && d.fields.every((f) => f.open)) return { ...own, name: "", params: [{ name: "fields", type: ownImpl(d).type }] };
    return this.hasDefault(d) || this.isUnit(d) ? own : undefined;
  }

  /** The call of a maker; `args` are the names of its arguments. */
  private making(made: Fn, { type }: Kind, args: readonly string[]): string {
    if (made.name === "") return args[0]!;
    if (made.name === "default") return this.isUnit(made.of!) ? type : `<${type} as ::std::default::Default>::default()`;
    return `<${type}>::${made.name}(${args.join(", ")})`;
  }

  private isUnit(d: Data): boolean {
    return d.tuple?.length === 0 && d.variants === undefined;
  }

  private hasDefault(d: Data): boolean {
    return this.derives(d, "Default");
  }

  private derives(d: Data, trait: string): boolean {
    return this.program.traits.has(`${trait} ${d.name}`) || new RegExp(`\\bderive\\s*\\([^)]*\\b${trait}\\b`).test(d.derives);
  }

  /**
   * Methods once more, for an original whose class has a history: the wrapper
   * takes what the maker takes, the calls made before, and the method's own
   * arguments. `step` makes one call by its name, for both.
   */
  private objects(reads: Set<Data>, writes: Set<Data>, faults: Set<Data>): void {
    for (const d of this.program.data) {
      const methods = this.program.functions.filter((f) => f.public && f.of === d && f.method);
      const made = methods.length === 0 ? undefined : this.maker(d);
      if (made === undefined) continue;
      const at = [...d.module.path, d.name].join("::");
      const wrappers = methods.map((fn): Wrapper => ({ fn, made, symbol: `${this.symbolOf(fn)} after calls`, ways: [], env: new Map() }));
      try {
        const kinds = this.kindsOf(made);
        if (made.error !== undefined || kinds.length === 0) throw new Cannot(made.error ?? NO_KIND);
        for (const kind of kinds) this.objectsOf(kind, made, wrappers, { reads, writes, faults });
      } catch (e) {
        if (!(e instanceof Cannot)) throw e;
        const alone = this.alone.get(at) ?? { module: d.module, owner: d.name, methods };
        this.alone.set(at, { ...alone, why: e.message });
        continue;
      }
      this.wrappers.push(...wrappers);
    }
  }

  private objectsOf(kind: Kind, made: Fn, wrappers: readonly Wrapper[], { reads, writes, faults }: Record<"reads" | "writes" | "faults", Set<Data>>): void {
    const { type } = kind;
    const envOf = (fn: Fn): Map<string, Type> => new Map([...this.within(fn, kind), ...choices(fn.generics.types, true)[0]!]);
    for (const p of made.params) this.reach(replaced(p.type, envOf(made)), made.module, reads);
    this.faulty(made, faults);
    // One function for each method, so that one the compiler refuses does not take the others with it.
    const steps = wrappers.flatMap((w) => {
      const { fn } = w;
      if (fn.error !== undefined) return [];
      try {
        const env = envOf(fn);
        for (const p of fn.params) this.reach(replaced(p.type, env), fn.module, reads);
        if (this.givesSelf(fn) === undefined) this.reach(this.selfless(fn.returns, fn), fn.module, writes);
        this.faulty(fn, faults);
        if (w.ways.length === 0) w.env = env;
        return [{ w, id: this.add(fn.module, `#[doc(hidden)] pub fn __rewa_step_$ID(me: &mut ${type}, a: &[${W}::J]) -> ${RESULT}<${W}::Ran, ::std::string::String> { ${this.body(fn, env, kind)} }`, { fn }) }];
      } catch (e) {
        if (!(e instanceof Cannot)) throw e;
        w.error = this.unfit(fn) ?? e.message;
        return [];
      }
    });
    const byName = this.add(made.module, `#[doc(hidden)] pub fn __rewa_step_$ID(me: &mut ${type}, name: &str, a: &[${W}::J]) -> ${RESULT}<${W}::Ran, ::std::string::String> { ${steps.map(({ w, id }) => onlyWith(id, `if ${W}::same(name, ${text(bare(w.fn.name))}) { return ${this.at(id)}::__rewa_step_${id}(me, a); }`)).join(" ")} ${RESULT}::Err(::std::format!("${made.owner} has no method for {}", name)) }`, { fn: made });
    const getters = steps.map((s) => s.w.fn).filter((f) => f.shared === true && f.params.length === 0 && f.generics.types.length === 0 && !isUnit(f.returns) && this.givesSelf(f) === undefined).map((f) => ({ name: bare(f.name), read: `${W}::look(|| me.${f.name}())`, type: f.returns, fn: f }));
    const fields = (made.of!.fields ?? []).filter((f) => f.open === true && !getters.some((g) => g.name === bare(f.name))).map((f) => ({ name: f.label, read: `::std::option::Option::Some(&me.${f.name})`, type: f.type, fn: made }));
    // One function for each, so that a type without a value form hides only itself.
    const shows = [...getters, ...fields].map((s) => {
      this.reach(this.selfless(s.type, s.fn), s.fn.module, writes);
      return this.add(s.fn.module, `#[doc(hidden)] pub fn __rewa_show_$ID(me: &${type}, w: &mut ${W}::Object) { if let ::std::option::Option::Some(x) = ${s.read} { w.put(${text(s.name)}, &x); } }`, { fn: s.fn });
    });
    const n = made.params.length;
    const { lets, args } = this.given(made, envOf(made));
    const fallible = made.returns.k === "path" && made.returns.name === "Result";
    for (const { w, id } of steps) {
      const code = `#[doc(hidden)] pub fn __rewa_call_$ID(a: &[${W}::J]) -> ${RESULT}<${W}::Ran, ::std::string::String> { ${W}::count(a, ${n + 1 + w.fn.params.length})?; ${lets.join(" ")} let mut me = match ${W}::call(move || ${this.making(made, kind, args)}) { ${RESULT}::Err(p) => return ${RESULT}::Ok(p.without(${n})), ${fallible ? `${RESULT}::Ok(${RESULT}::Err(e)) => return ${RESULT}::Ok(${ERROR}.without(${n})), ${RESULT}::Ok(${RESULT}::Ok(x)) => x` : `${RESULT}::Ok(x) => x`} }; for (name, given) in ${W}::steps(&a[${n}])? { ${this.at(byName)}::__rewa_step_${byName}(&mut me, &name, &given).map_err(|e| ::std::format!("${EARLIER_CALL}, {}: {}", name, e))?; } let mut ran = ${this.at(id)}::__rewa_step_${id}(&mut me, &a[${n + 1}..])?; ran.changed_text(${n}, ${W}::state(|w| { ${shows.map((s) => onlyWith(s, `${this.at(s)}::__rewa_show_${s}(&me, w);`)).join(" ")} })); ${RESULT}::Ok(ran) }`;
      w.ways.push([this.add(made.module, code, { fn: w.fn }), id, byName]);
    }
  }

  /** The path of the module in which a piece of code stands. */
  private at(id: number): string {
    return ["crate", ...this.chunks[id]!.module.path.map(rawName)].join("::");
  }

  /** How to get the object of a method that needs none in particular, or undefined. */
  private receiver(fn: Fn, { type }: Kind): string | undefined {
    const d = fn.of;
    if (d === undefined) return undefined;
    if (this.isUnit(d)) return `let mut me = ${type};`;
    if (this.program.functions.some((f) => f.of === d && f.name === "new" && !f.method && f.params.length === 0)) return `let mut me = <${type}>::new();`;
    return this.hasDefault(d) ? `let mut me: ${type} = ::std::default::Default::default();` : undefined;
  }

  private wrapper(fn: Fn, kind: Kind, receiver: string, env: ReadonlyMap<string, Type>): string {
    return `#[doc(hidden)] pub fn __rewa_call_$ID(a: &[${W}::J]) -> ${RESULT}<${W}::Ran, ::std::string::String> { ${receiver} ${fn.method && !fn.taken ? "let me = &mut me;" : ""} ${this.body(fn, env, kind, false)} }`;
  }

  /**
   * How a method gives back the object it was called on: as a reference to it, or as a value that takes its place when
   * the method takes the object away. What another method returns is a new object, and the old one stays as it is.
   */
  private givesSelf(fn: Fn): "same" | "next" | undefined {
    const of = (type: Type): Type => this.names.real(type, fn.module);
    const r = of(fn.returns);
    const inner = r.k === "path" && r.name === "Result" ? of(r.args[0] ?? r) : r;
    const own = inner.k === "ref" ? of(inner.of) : inner;
    if (own.k !== "path" || !(own.path === "Self" || (fn.of !== undefined && this.names.data(own, fn.module) === fn.of))) return undefined;
    if (inner.k === "ref") return "same";
    return fn.taken && !this.derives(fn.of!, "Copy") ? "next" : undefined;
  }

  /** The arguments of a call from `a`: what reads them, how each is passed, and what tells how it was changed. */
  private given(fn: Fn, env: ReadonlyMap<string, Type>): Record<"lets" | "args" | "changed", string[]> {
    const lets: string[] = [];
    const args: string[] = [];
    const changed: string[] = [];
    const open = (t: Type): boolean => some(t, (x) => x.k === "bounds" || (x.k === "path" && env.has(x.path)));
    fn.params.forEach((p, i) => {
      const t = this.names.real(p.type, fn.module);
      const given = `${W}::arg(a, ${i}, ${text(p.name)})?`;
      const inner = t.k === "ref" && t.mut ? t.of : t.k === "path" && t.name === "Option" && t.args[0]?.k === "ref" && t.args[0].mut ? t.args[0].of : undefined;
      if (inner === undefined) {
        lets.push(`let v${i}${open(t) ? `: ${written(replaced(t, env))}` : ""} = ${given};`);
        args.push(`v${i}`);
        return;
      }
      const own = inner.k === "slice" && inner.size === undefined ? `::std::vec::Vec<${open(inner.of) ? written(replaced(inner.of, env)) : "_"}>` : open(inner) ? written(replaced(inner, env)) : "_";
      const optional = t.k === "path";
      lets.push(`let mut m${i}: ${optional ? `::std::option::Option<${own}>` : own} = ${given};`);
      const slice = inner.k === "slice" && inner.size === undefined;
      lets.push(`let p${i} = ${optional ? (slice ? `m${i}.as_mut().map(|x| &mut x[..])` : `m${i}.as_mut()`) : slice ? `&mut m${i}[..]` : `&mut m${i}`};`);
      args.push(`p${i}`);
      changed.push(`ran.changed(${i}, &m${i});`);
    });
    return { lets, args, changed };
  }

  /** One call: its arguments from `a`, the object of a method from `me`. `again`: other calls on this object can follow. */
  private body(fn: Fn, env: ReadonlyMap<string, Type>, { type }: Kind, again = true): string {
    if (again && fn.taken && !this.derives(fn.of!, "Clone")) throw new Cannot(`it takes the object itself (self), and ${fn.owner} is not Clone`);
    const { lets, args, changed } = this.given(fn, env);
    const object = !fn.taken ? "(*me)" : again ? "::std::clone::Clone::clone(&*me)" : "me";
    const call = `${fn.method ? `${object}.${fn.name}` : fn.owner === undefined ? fn.name : `<${type}>::${fn.name}`}(${args.join(", ")})`;
    const returns = this.names.real(fn.returns, fn.module);
    const result = returns.k === "path" && returns.name === "Result";
    const inner = result ? this.names.real(returns.args[0] ?? { k: "tuple", of: [] }, fn.module) : returns;
    const boxed = inner.k === "path" && inner.name === "Box" && inner.args[0]?.k === "bounds" ? inner.args[0] : inner;
    const own = again ? this.givesSelf(fn) : undefined;
    const as = own === "same" ? `::std::ptr::eq::<${type}>(&*x, at)`
      : own === "next" ? "*me = x"
      : boxed.k !== "bounds" && !this.isIterator(boxed, fn.module) ? undefined
      : boxed.k !== "bounds" || boxed.of.some((b) => b.k === "path" && /Iterator$/.test(b.name)) ? "::std::iter::Iterator::collect::<::std::vec::Vec<_>>(::std::iter::IntoIterator::into_iter(x))"
      : boxed.of.some((b) => b.k === "path" && /^(?:Display|ToString)$/.test(b.name)) ? "::std::string::ToString::to_string(&x)" : undefined;
    const body = as === undefined ? call : result ? `${call}.map(|x| { ${as} })` : `{ let x = ${call}; ${as} }`;
    const gave = (x: string): string => (own === "same" ? `${W}::itself(${x}, ${text(fn.owner!)})` : `${W}::gave(&${x})`);
    const value = result ? `match r { ${RESULT}::Ok(x) => ${gave("x")}, ${RESULT}::Err(e) => ${ERROR} }` : gave("r");
    // A method's object lives outside the closure, so a result may borrow from it.
    return `${W}::count(a, ${fn.params.length})?; ${lets.join(" ")} ${own === "same" ? `let at: *const ${type} = &*me;` : ""} let ${changed.length > 0 ? "mut " : ""}ran = match ${W}::call(${fn.method && (again || !fn.taken) ? "|| " : "move || "}${body}) { ${RESULT}::Err(p) => p, ${RESULT}::Ok(r) => ${value} }; ${changed.join(" ")} return ${RESULT}::Ok(ran);`;
  }

  private header(d: Data, trait: "Read" | "Write" | "Fault"): string {
    const fixed = trait === "Read";
    const params = [...(fixed ? [] : d.generics.lifetimes), ...d.generics.types.map((g) => `${g.name}: ${[g.text, `${W}::${trait === "Fault" ? "Write" : trait}`].filter((x) => x !== "").join(" + ")}`)];
    const args = [...d.generics.lifetimes.map((l) => (fixed ? "'static" : l)), ...d.generics.types.map((g) => g.name)];
    return `impl${params.length === 0 ? "" : `<${params.join(", ")}>`} ${W}::${trait} for ${d.name}${args.length === 0 ? "" : `<${args.join(", ")}>`}`;
  }

  private reading(d: Data): string {
    const fn = (body: string, more = ""): string => `${this.header(d, "Read")} { fn read(v: &${W}::J) -> ${RESULT}<Self, ::std::string::String> { ${body} }${more} }`;
    // What a struct leaves out is as in its default. One that is made by `new` from something is never made of a part of its fields.
    const usual = d.fields !== undefined && this.hasDefault(d);
    const whole = this.program.functions.some((f) => f.of === d && f.public && f.name === "new" && !f.method && f.params.length > 0);
    const field = (f: Field): string => {
      const left = usual ? `, usual.${f.name}` : "";
      if (this.formless(f.type, d.module, true) === undefined) return `f.${usual ? "take_or" : whole ? "need" : "take"}(${text(f.label)}${left})?`;
      return usual || this.isOption(f.type, d.module) ? `f.never(${text(f.label)}${usual ? left : ", ::std::option::Option::None"})?` : `f.take(${text(f.label)})?`;
    };
    const named = (of: string, made: string, fields: readonly Field[]): string => `let mut f = ${W}::Fields::${of}?; ${usual ? "let usual: Self = ::std::default::Default::default();" : ""} let made = ${made} { ${fields.map((f) => `${f.name}: ${field(f)}`).join(", ")} }; f.end(made)`;
    const tuple = (made: string, n: number): string => `if let ${W}::J::List(ref xs) = *v { if xs.len() == ${n} { return ${RESULT}::Ok(${made}(${Array.from({ length: n }, (_, i) => `${W}::Read::read(&xs[${i}])?`).join(", ")})); } }`;
    const nothing = `${RESULT}::Err(::std::format!("the value fits no form of ${d.name}"))`;
    // An object that was left out is one without any of its properties, for a struct that can be made of none.
    if (d.fields !== undefined) return fn(named(`of(v, ${text(d.name)})`, d.name, d.fields), ` fn absent() -> ::std::option::Option<Self> { <Self as ${W}::Read>::read(&${W}::J::Map(::std::vec::Vec::new(), true)).ok() }`);
    if (d.tuple !== undefined) {
      if (d.tuple.length === 0) return fn(`<() as ${W}::Read>::read(v).map(|_| ${d.name})`);
      return fn(d.tuple.length === 1 ? `${RESULT}::Ok(${d.name}(${W}::Read::read(v)?))` : `${tuple(d.name, d.tuple.length)} ${nothing}`);
    }
    const variants = d.variants!;
    const units = variants.filter((v) => v.fields === undefined && v.tuple === undefined);
    const shown = this.program.traits.has(`Display ${d.name}`);
    const plain = units.length === variants.length;
    const named1 = plain ? units : units.filter((v) => !NULLS.test(v.name));
    const byName = named1.length === 0 ? nothing : `let labels = [${named1.map((v) => `(${text(v.label)}, ${shown ? `::std::string::ToString::to_string(&${d.name}::${v.name})` : `::std::string::String::from(${text(v.label)})`}, ${plain && variants.some((x) => x.number) ? `${d.name}::${v.name} as i64` : "::std::i64::MIN"})`).join(", ")}]; ${RESULT}::Ok(match ${W}::variant(v, ${text(d.name)}, &labels)? { ${named1.map((v, i) => `${i === named1.length - 1 ? "_" : i} => ${d.name}::${v.name}`).join(", ")} })`;
    const single = variants.filter((v) => v.tuple?.length === 1);
    const { isList, isPairs } = this.forms(d);
    // An object is no list of its own pairs: only a variant that holds pairs takes one.
    const take = (v: Variant): string => `if let ${isList(v) && !isPairs(v) ? `(false, ${RESULT}::Ok(x)) = (${W}::is_map(v), ` : `${RESULT}::Ok(x) = (`}${W}::inner(v, ${text(v.label)})) { return ${RESULT}::Ok(${d.name}::${v.name}(x)); }`;
    // 2.0 is a `Number(f64)` and 2 an `Int(i64)`, in whatever order the two stand: each type also reads the other kind of number.
    const holding = (names: RegExp): string => single.filter((v) => v.tuple![0]!.k === "path" && names.test((v.tuple![0] as { name: string }).name)).map(take).join(" ");
    const exact = [["Float", holding(/^f(?:32|64)$/)], ["Int", holding(/^[iu](?:8|16|32|64|128|size)$/)]];
    // {} is an object and [] a list, in whatever order the variants stand. Pairs are an object whose order counts.
    const [objects, pairs, lists] = [single.filter((v) => !isList(v)), single.filter(isPairs), single.filter((v) => isList(v) && !isPairs(v))];
    const byForm = single.length > 1 && pairs.length + lists.length > 0 ? [["Map(..)", [...objects, ...pairs, ...lists]], ["List(_)", [...lists, ...objects, ...pairs]]] as const : [];
    return fn([
      ...units.filter((v) => !plain && NULLS.test(v.name)).slice(0, 1).map((v) => `if ${W}::is_null(v) { return ${RESULT}::Ok(${d.name}::${v.name}); }`),
      ...variants.filter((v) => v.fields !== undefined).map((v) => `if let ${RESULT}::Ok(x) = (|| { ${named(`variant(v, ${text(d.name)}, ${text(v.label)})`, `${d.name}::${v.name}`, v.fields!)} })() { return ${RESULT}::Ok(x); }`),
      ...(exact.every(([, code]) => code !== "") ? exact.map(([kind, code]) => `if let ${W}::J::${kind}(_) = *v { ${code} }`) : []),
      ...byForm.map(([form, order]) => `if let ${W}::J::${form} = *v { ${order.map(take).join(" ")} }`),
      ...single.map(take),
      ...variants.filter((v) => (v.tuple?.length ?? 0) > 1).map((v) => tuple(`${d.name}::${v.name}`, v.tuple!.length)),
      byName,
    ].join(" "));
  }

  /** The type behind the names of aliases and what only holds a value, such as `Rc<RefCell<T>>`. */
  private held(type: Type, from: Module): Type {
    const t = this.names.real(type, from);
    return t.k === "path" && t.args[0] !== undefined && (HOLDERS.has(t.name) || CELLS.has(t.name)) ? this.held(t.args[0], from) : t;
  }

  /** Whether a variant holds one list, and whether that is a list of pairs with a text in front. */
  private forms(d: Data): Record<"isList" | "isPairs", (v: Variant) => boolean> {
    const list = ({ tuple }: Variant): Type | undefined => ((t) => (t?.k === "path" && LISTS.has(t.name) ? t.args[0] : undefined))(tuple?.length === 1 ? this.held(tuple[0]!, d.module) : undefined);
    const pair = (t: Type | undefined): boolean => t !== undefined && ((x) => x.k === "tuple" && x.of.length === 2 && ((k) => k.k === "path" && TEXT.has(k.name))(this.names.real(x.of[0]!, d.module)))(this.names.real(t, d.module));
    return { isList: (v) => list(v) !== undefined, isPairs: (v) => pair(list(v)) };
  }

  private writing(d: Data): string {
    const fn = (body: string): string => `${this.header(d, "Write")} { fn write(&self, o: &mut ::std::string::String) { ${body} } }`;
    const put = (fields: readonly Field[], of: (f: Field) => string): string => fields.map((f) => `w.put(${text(f.label)}, ${of(f)});`).join(" ");
    if (d.fields !== undefined) return fn(`let mut w = ${W}::Object::new(o); ${put(d.fields, (f) => `&self.${f.name}`)} w.end()`);
    if (d.tuple !== undefined) {
      if (d.tuple.length === 1) return fn(`${W}::Write::write(&self.0, o)`);
      return fn(`${W}::Write::write(&(${d.tuple.map((_, i) => `&self.${i},`).join(" ")}), o)`);
    }
    const shown = this.program.traits.has(`Display ${d.name}`);
    const plain = d.variants!.every((v) => v.fields === undefined && v.tuple === undefined);
    const { isList, isPairs } = this.forms(d);
    const hasLists = d.variants!.some((v) => isList(v) && !isPairs(v));
    const direct = (v: Variant): boolean => ((t) => t.k === "path" && LISTS.has(t.name))(this.names.real(v.tuple![0]!, d.module));
    const one = (v: Variant): string => (hasLists && isPairs(v) && direct(v) ? `&${W}::Pairs(&x0[..])` : "x0");
    return fn(`match *self { ${d.variants!.map((v) => {
      const at = `${d.name}::${v.name}`;
      if (v.fields !== undefined) return `${at} { ${v.fields.map((f, i) => `${f.name}: ref x${i}`).join(", ")} } => { let mut w = ${W}::Object::new(o); w.put("", &${W}::Name(::std::string::String::from(${text(v.label)}))); ${put(v.fields, (f) => `x${v.fields!.indexOf(f)}`)} w.end() }`;
      if (v.tuple !== undefined) return `${at}(${v.tuple.map((_, i) => `ref x${i}`).join(", ")}) => ${v.tuple.length === 1 ? `${W}::outer(${text(v.label)}, ${one(v)}, o)` : `${W}::Write::write(&(${v.tuple.map((_, i) => `x${i},`).join(" ")}), o)`}`;
      if (!plain && NULLS.test(v.name)) return `${at} => ${W}::Write::write(&(), o)`;
      return `${at} => ${W}::Write::write(&${W}::Name(${shown ? "::std::string::ToString::to_string(self)" : `::std::string::String::from(${text(v.label)})`}), o)`;
    }).join(", ")} }`);
  }

  private fault(d: Data): string {
    const fn = (body: string): string => `${this.header(d, "Fault")} { fn parts(&self) -> (::std::string::String, ::std::option::Option<::std::string::String>) { ${body} } }`;
    const pair = (name: string, message: string | undefined): string => `(${name}, ${message === undefined ? "::std::option::Option::None" : `::std::option::Option::Some(${W}::label(${message}))`})`;
    const own = (s: string): string => `::std::string::String::from(${text(s)})`;
    const says = (fields: readonly Field[]): Field | undefined => fields.find((f) => MESSAGE_FIELD.test(f.name) && TEXTUAL(f.type));
    if (d.fields !== undefined) {
      const kind = d.fields.find((f) => KIND_FIELD.test(f.name) && (TEXTUAL(f.type) || this.names.data(f.type, d.module)?.variants !== undefined));
      const message = says(d.fields);
      return fn(pair(kind === undefined ? own(d.name) : `${W}::label(&self.${kind.name})`, message === undefined ? undefined : `&self.${message.name}`));
    }
    if (d.tuple !== undefined) return fn(pair(own(d.name), d.tuple.length === 1 && TEXTUAL(d.tuple[0]!) ? "&self.0" : undefined));
    return fn(`match *self { ${d.variants!.map((v) => {
      const message = v.fields === undefined ? undefined : says(v.fields);
      if (v.fields !== undefined) return `${d.name}::${v.name} { ${message === undefined ? "" : `${message.name}: ref x, `}.. } => ${pair(own(v.name), message === undefined ? undefined : "x")}`;
      if (v.tuple !== undefined) return v.tuple.length === 1 && TEXTUAL(v.tuple[0]!) ? `${d.name}::${v.name}(ref x) => ${pair(own(v.name), "x")}` : `${d.name}::${v.name}(..) => ${pair(own(v.name), undefined)}`;
      return `${d.name}::${v.name} => ${pair(own(v.name), undefined)}`;
    }).join(", ")} }`);
  }

  /** The line `list` prints for each function. */
  list(dropped: ReadonlyMap<number, string>): string {
    return this.wrappers.map((w) => {
      const { fn } = w;
      const type = (t: Type): CanonicalType | null => {
        try {
          return this.names.canonical(t, fn.module, w.env);
        } catch (e) {
          if (!(e instanceof Cannot)) throw e;
          return null;
        }
      };
      const error = fn.error ?? w.error ?? (this.live(w, dropped).length === 0 ? (this.unfit(fn) ?? refusal(dropped.get(w.ways[0]!.find((c) => dropped.has(c))!)!)) : undefined);
      const mutable = (t: Type): boolean => some(t, (x) => x.k === "ref" && x.mut);
      return `${JSON.stringify({
        owner: [...fn.module.path, ...(fn.owner === undefined ? [] : [fn.owner])].join("::") || basename(fn.module.file, ".rs"),
        name: bare(fn.name),
        symbol: w.symbol,
        file: fn.module.file,
        params: [...(w.made === undefined ? [] : [...w.made.params, { name: "calls", type: path("String") }]), ...fn.params].map((p, i) => ({ name: p.name, type: type(p.type), ...(mutable(p.type) ? { mutable: true } : {}), ...((fields) => (fields === undefined ? {} : { fields: fields.map((f) => f.label) }))(this.structOf(p.type, fn.module)?.fields), ...(w.made?.name === "" && i === 0 ? { written: true } : {}) })),
        returns: type(this.selfless(fn.returns, fn)),
        ...(w.made !== undefined ? { calls: w.made.params.length } : fn.method ? { onObject: true } : {}),
        ...(error === undefined ? {} : { error }),
      })}\n`;
    }).join("") + [...this.alone].map(([symbol, { module, owner, methods, why }]) => `${JSON.stringify({
      owner: symbol, name: owner, symbol, file: module.file, params: [], returns: null, whole: true, methods: methods.map((f) => bare(f.name)),
      ...(methods.every((f) => f.implied) ? { implied: true } : {}),
      error: `REWA cannot create an object of this type, so its methods are not compared: ${methods.map((f) => bare(f.name)).join(", ")}${why === undefined ? "" : `. In its constructor, ${why}`}`,
    })}\n`).join("");
  }

  /** Calls that need a piece which the compiler refused. */
  idle(dropped: ReadonlyMap<number, string>): Set<number> {
    return new Set(this.wrappers.flatMap((w) => w.ways.flatMap(([call, ...needs]) => (needs.some((c) => dropped.has(c)) ? [call!] : []))));
  }

  /** The ways to call a function of which the compiler refused nothing. */
  private live(w: Wrapper, dropped: ReadonlyMap<number, string>): number[][] {
    return w.ways.filter((way) => !way.some((c) => dropped.has(c)));
  }

  /** The first part of the types of a function that is no plain value. */
  private unfit(fn: Fn): string | undefined {
    const gives = fn.method && this.givesSelf(fn) !== undefined ? [] : [["what it returns", this.selfless(fn.returns, fn)] as const];
    const parts = [...fn.params.map((p) => [`its parameter ${p.name}`, p.type] as const), ...gives];
    return parts.map(([name, type], i) => ((what) => (what === undefined ? undefined : `${name} ${what}`))(this.formless(type, fn.module, i < fn.params.length))).find((x) => x !== undefined);
  }

  /** The struct that a parameter takes, also behind a reference or as an option. */
  private structOf(type: Type, from: Module): Data | undefined {
    const t = this.names.real(type, from);
    const inner = t.k === "ref" ? t.of : t.k === "path" && t.name === "Option" ? t.args[0] : undefined;
    return inner === undefined ? this.names.data(t, from) : this.structOf(inner, from);
  }

  /** An iterator of the standard library by its own name: what it gives is a list. */
  private isIterator(t: Type, from: Module): boolean {
    return t.k === "path" && /^(?:Iter|IntoIter|Keys|Values|IntoKeys|IntoValues|Drain|Chars|Lines)$/.test(t.name) && this.names.data(t, from) === undefined;
  }

  private isOption(type: Type, from: Module): boolean {
    const t = this.names.real(type, from);
    return t.k === "path" && t.name === "Option";
  }

  /**
   * What about a type is no plain value: "is a function", or "holds a Regex (Rule.pattern)". Undefined when nothing
   * speaks against it. A value that is only made (`given`) can leave such a field at its default or at None.
   */
  private formless(type: Type, from: Module, given: boolean, at?: string, seen: readonly Data[] = []): string | undefined {
    const t = this.names.real(type, from);
    const what = (name: string): string => `${at === undefined ? "is" : "holds"} ${name}, which has no plain value${at === undefined ? "" : ` (${at})`}`;
    const first = (of: readonly (Type | undefined)[]): string | undefined => of.map((x) => (x === undefined ? undefined : this.formless(x, from, given, at, seen))).find((x) => x !== undefined);
    if (t.k === "fn") return what("a function");
    if (t.k === "ref" || t.k === "slice") return first([t.of]);
    if (t.k === "tuple") return first(t.of);
    if (t.k === "bounds") {
      if (t.of.some((b) => b.k === "fn")) return what("a function");
      return t.dyn && !t.of.some((b) => b.k === "path" && /Iterator$|^(?:Display|ToString|Error)$/.test(b.name)) ? what(`dyn ${t.of.map((b) => (b.k === "path" ? b.name : "")).join(" + ")}`) : first(t.of.flatMap((b) => (b.k === "path" ? [b.item, ...b.args] : [])));
    }
    const d = this.names.data(t, from);
    if (d !== undefined) {
      if (seen.includes(d)) return undefined;
      const own = new Map(d.generics.types.map((g, i) => [g.name, t.args[i] ?? STRING]));
      const part = (x: Type, name: string): string | undefined => this.formless(replaced(x, own), d.module, given, `${d.name}.${name}`, [...seen, d]);
      const needed = (d.fields ?? []).filter((f) => !(given && (this.hasDefault(d) || this.isOption(f.type, d.module))));
      return [...needed.map((f) => part(f.type, f.label)), ...(d.tuple ?? []).map((x, i) => part(x, String(i))), ...(d.variants ?? []).flatMap((v) => [...(v.fields ?? []).map((f) => f.type), ...(v.tuple ?? [])].map((x) => part(x, v.name)))].find((x) => x !== undefined);
    }
    if (t.name in INTS || TEXT.has(t.name) || PLAIN.has(t.name) || t.args.length === 0 && t.path === t.name && t.name.length === 1) return undefined;
    if (LISTS.has(t.name) || SETS.has(t.name) || MAPS.has(t.name) || HOLDERS.has(t.name) || CELLS.has(t.name) || /^(?:Option|Result)$/.test(t.name)) return first(t.name === "Result" ? t.args.slice(0, 1) : t.args);
    return what(`${/^[AEIOU]/.test(t.name) ? "an" : "a"} ${t.name}`);
  }

  /** `match` from a symbol to its wrappers. */
  table(dropped: ReadonlyMap<number, string>): string {
    const rows = this.wrappers.map((w) => ({ w, live: this.live(w, dropped).map((way) => way[0]!) })).filter((r) => r.live.length > 0);
    return `const LIST: &'static str = include_str!("__rewa.list");\nfn table(symbol: &str) -> Vec<fn(&[J]) -> Result<Ran, String>> {\n    match symbol {\n${rows.map(({ w, live }) => `        ${text(w.symbol)} => vec![${live.map((c) => `${this.at(c)}::__rewa_call_${c} as fn(&[J]) -> Result<Ran, String>`).join(", ")}],\n`).join("")}        _ => Vec::new(),\n    }\n}\n`;
  }
}

/** Why the compiler refused a call, without the names of the added code. */
function refusal(said: string): string {
  const type = /`([^`]+): (?:\w+::)*__rewa::(?:Read|Write)`/.exec(said)?.[1];
  return type === undefined ? `the compiler says ${said}` : `it uses the type ${type}, which has no plain value`;
}

const KIND_FIELD = /^(?:name|kind|class|code|type_|r#type)$/;
const MESSAGE_FIELD = /^(?:message|msg|text|detail|details|reason|description)$/;
const RUST_WORDS = new Set(["type", "match", "move", "ref", "loop", "async", "await", "dyn", "fn", "impl", "mod", "use", "where", "box", "try", "yield", "final", "abstract", "virtual", "override", "priv", "macro", "gen"]);
const rawName = (s: string): string => (RUST_WORDS.has(s) ? `r#${s}` : s);

// ---------------------------------------------------------------------------
// Building

/** As in the release build people ship: a call inside `debug_assert!` does not run. Overflow still panics instead of giving a wrong number. */
export const RUST_CHECKS = ["-Cdebug-assertions=off", "-Coverflow-checks=on"];
const RUST_ENV = ["RUSTUP_HOME", "RUSTUP_TOOLCHAIN", "CARGO_HOME", "LIB", "LIBPATH", "INCLUDE", "SDKROOT"];
const MAX_ROUNDS = 24;

/** A part of a piece of code that goes when the compiler refuses another piece. */
const onlyWith = (id: number, code: string): string => `\u0001${id}|${code}\u0002`;
const ONLY_WITH = /\u0001(\d+)\|(.*?)\u0002/g;

const rustc = (): string => findTool("rustc");

/** The file the library starts in: src/lib.rs of a package, else port.rs, lib.rs or the only file there is. */
export function rustRoot(files: readonly string[]): string {
  const code = files.filter((f) => f.endsWith(".rs"));
  const at = ["src/lib.rs", "port.rs", "lib.rs"].find((f) => code.includes(f)) ?? (code.length === 1 ? code[0] : undefined);
  if (at === undefined) throw new KitBuildError(1, "expected src/lib.rs in a Cargo package, or one port.rs, with the public functions");
  if (at === "port.rs" && files.includes("Cargo.toml")) throw new KitBuildError(1, "both port.rs and Cargo.toml are here: keep one, so it is clear which code is checked");
  return at;
}

/** `cut`: how many characters at that place the text takes the place of. */
function insert(code: string, at: readonly { at: number; text: string; cut?: number }[]): string {
  let out = code;
  for (const x of [...at].sort((a, b) => b.at - a.at)) out = out.slice(0, x.at) + x.text + out.slice(x.at + (x.cut ?? 0));
  return out;
}

/** The code of one file with the places of what it embeds written out: the copy that is compiled has only the .rs files beside it. */
function embedding(code: string, file: string, root: string): string {
  const at = (path: string): string => join(root, path).replaceAll("\\", "/");
  return code
    .replace(/\b(include(?:_str|_bytes)?!\s*\(\s*)"([^"\\]+)"/g, (all, head: string, path: string) => (isAbsolute(path) ? all : `${head}"${at(posix.join(posix.dirname(file), path))}"`))
    .replace(/(#\[folder\s*=\s*)"([^"$]+)"/g, (all, head: string, path: string) => (isAbsolute(path) ? all : `${head}"${at(path)}"`))
    .replace(/\benv!\s*\(\s*"CARGO_MANIFEST_DIR"\s*\)/g, () => `"${at(".")}"`)
    .replaceAll("$CARGO_MANIFEST_DIR", at("."));
}

async function prepare({ root, out, files, sh }: { root: string; out: string; files: string[]; sh: Shell }): Promise<{ command: string; args: string[]; cwd: string }> {
  const start = rustRoot(files);
  const manifest = files.includes("Cargo.toml") ? readFileSync(join(root, "Cargo.toml"), "utf8") : undefined;
  const workspace = manifest === undefined ? "" : workspaceTables(root);
  const edition = manifest === undefined ? "2021" : editionOf(manifest, workspace);
  const sources = new Map(files.filter((f) => f.endsWith(".rs")).map((f) => [f, readFileSync(join(root, f), "utf8")]));
  const program = readRustProgram(sources, start);
  const added = new Added(program);
  if (added.wrappers.length === 0) throw new KitBuildError(1, `no public function in ${start}: REWA calls top-level pub fn, and pub fn without self in an impl block`);
  // A package that needs other crates is built by Cargo, which downloads them as it does for the program itself.
  const crates = manifest !== undefined && needsCrates(manifest);
  const copy = join(out, "lib");
  mkdirSync(copy);
  for (const [f, code] of sources) {
    mkdirSync(dirname(join(copy, f)), { recursive: true });
    writeFileSync(join(copy, f), code);
  }
  const lib = join(out, "libport.rlib");
  const exe = join(out, process.platform === "win32" ? "runner.exe" : "runner");
  const flags = [`--edition=${edition}`, "--crate-type=rlib", "--crate-name=port", ...RUST_CHECKS];
  const dropped = new Map<number, string>();
  const known = VALUE_CRATES.filter((c) => new RegExp(`^\\s*(?:${c}\\s*[.=]|\\[dependencies\\.${c}\\])`, "m").test(manifest ?? ""));
  const kitCode = ["kit", ...known].map((name) => readFileSync(join(harnessDir("rust"), `${name}.rs`), "utf8")).join("\n");
  const dir = posix.dirname(start);
  let cargo: { target: string; name: string } | undefined;
  if (crates) {
    const name = /^\s*\[package\][^[]*?^\s*name\s*=\s*"([^"]+)"/ms.exec(manifest)?.[1];
    if (name === undefined) throw new KitBuildError(1, "Cargo.toml has no [package] name");
    writeFileSync(join(copy, "Cargo.toml"), manifestOfCopy(manifest, root));
    for (const extra of ["build.rs", "Cargo.lock", ".cargo", "vendor"]) if (existsSync(join(root, extra))) cpSync(join(root, extra), join(copy, extra), { recursive: true });
    mkdirSync(join(out, "src"));
    writeFileSync(join(out, "src", "main.rs"), readFileSync(join(harnessDir("rust"), "main.rs"), "utf8"));
    writeFileSync(join(out, "Cargo.toml"), `[package]\nname = "rewa-runner"\nversion = "0.0.0"\nedition = "2021"\n[dependencies]\nport = { path = "lib", package = "${name}" }\n[workspace]\n${workspace}`);
    // The versions that the port was built with: a newer one of a crate may not build here.
    const locked = lockOf(root);
    if (locked !== undefined) cpSync(locked, join(out, "Cargo.lock"));
    // Compiled dependencies stay between runs, in the user's cache folder.
    cargo = { name, target: join(cacheFolder("rewa-cargo"), createHash("sha256").update(root).digest("hex").slice(0, 16)) };
  }
  const compile = async (): Promise<string | undefined> => {
    try {
      if (cargo === undefined) await sh(rustc(), [...flags, "--cap-lints=allow", "--error-format=short", start, "-o", lib], copy, { RUSTUP_AUTO_INSTALL: "0" });
      else await sh(findTool("cargo"), ["build", "--quiet", "--message-format=short", "--manifest-path", join(out, "Cargo.toml"), "--target-dir", cargo.target], out, { RUSTFLAGS: [...RUST_CHECKS, "--cap-lints=allow"].join(" ") });
      return undefined;
    } catch (e) {
      if (e instanceof KitBuildError && e.exitCode < 124) return e.log ?? e.output;
      throw e;
    }
  };
  for (let round = 0; ; round++) {
    const inserts = new Map<string, { at: number; text: string; cut?: number }[]>([...sources.keys()].map((f) => [f, []]));
    for (const c of program.closed) inserts.get(c.file)!.push({ at: c.at, cut: c.cut, text: c.cut === 0 ? "pub(crate) " : "pub(crate)" });
    const ends = new Map<string, { module: Module; code: string[] }>();
    const idle = added.idle(dropped);
    for (const c of added.chunks) {
      if (dropped.has(c.id) || idle.has(c.id)) continue;
      const key = `${c.module.file}:${c.module.end}`;
      const at = ends.get(key) ?? { module: c.module, code: [] };
      at.code.push(`${c.code.replace(ONLY_WITH, (_, id: string, code: string) => (dropped.has(Number(id)) ? "" : code))} //rewa:${c.id}`);
      ends.set(key, at);
    }
    for (const { module, code } of ends.values()) inserts.get(module.file)!.push({ at: module.end, text: `\n${code.join("\n")}\n` });
    inserts.get(start)!.push({ at: sources.get(start)!.length, text: "\n#[doc(hidden)] pub mod __rewa;\n" });
    const lines = new Map<string, string[]>();
    for (const [f, code] of sources) {
      const made = embedding(insert(code, inserts.get(f)!), f, root);
      writeFileSync(join(copy, f), made);
      lines.set(f, made.split("\n"));
    }
    writeFileSync(join(copy, dir, "__rewa.rs"), `${kitCode}\n${added.table(dropped)}`);
    writeFileSync(join(copy, dir, "__rewa.list"), added.list(dropped));
    const said = await compile();
    if (said === undefined) break;
    let known = false;
    let others = false;
    for (const m of said.matchAll(/^(.+?\.rs):(\d+):\d+: error(?:\[E\d+\])?: (.*)$/gm)) {
      const file = m[1]!.replaceAll("\\", "/").replace(/^(?:\.\/|lib\/)/, "");
      const id = /\/\/rewa:(\d+)\s*$/.exec(lines.get(file)?.[Number(m[2]) - 1] ?? "")?.[1];
      if (id === undefined) others ||= lines.has(file);
      else if (!dropped.has(Number(id))) {
        dropped.set(Number(id), m[3]!.slice(0, 300));
        known = true;
      }
    }
    if (known && !others && round < MAX_ROUNDS) continue;
    // The compiler's own words about the program as it was written.
    if (cargo === undefined) await sh(rustc(), [...flags, "--emit=metadata", start, "-o", join(out, "plain.rmeta")], root, { RUSTUP_AUTO_INSTALL: "0" });
    throw new KitBuildError(1, said);
  }
  if (cargo !== undefined) return { command: join(cargo.target, "debug", process.platform === "win32" ? "rewa-runner.exe" : "rewa-runner"), args: [], cwd: root };
  await sh(rustc(), ["--edition=2021", "--cap-lints=allow", ...RUST_CHECKS, "--extern", `port=${lib}`, join(harnessDir("rust"), "main.rs"), "-o", exe], out, { RUSTUP_AUTO_INSTALL: "0" });
  return { command: exe, args: [], cwd: root };
}

/** Test modules inside a source file, where Rust programs keep their unit tests. */
function testsIn(code: string): string {
  const out: string[] = [];
  const walk = (node: Node): void => {
    for (const { item, attributes } of items(node, code)) {
      const block = item.name === "ModItem" ? item.getChild("DeclarationList") : null;
      if (isTest(attributes)) out.push(code.slice(item.from, item.to));
      else if (block !== null) walk(block);
    }
  };
  if (/\bcfg\s*\(|#\[\s*test\b/.test(code)) walk(parser.parse(code).topNode);
  return out.join("\n");
}

export const rust: LanguageKit = {
  id: "rust",
  utf8Text: true,
  title: "Rust",
  file: /\.rs$|^Cargo\.toml$/,
  test: /(^|\/)(tests|benches|examples)\//,
  manifest: /^Cargo\.toml$/,
  testsIn,
  toolchain: () => ({
    name: "rustc",
    versionQuery: { command: rustc(), args: ["--version"] },
    installHint: "Install Rust from https://rustup.rs and put rustc on PATH, with a working native linker.",
    envVars: RUST_ENV,
  }),
  prepare,
  types: { null: "()", bool: "bool", int: "i64", float: "f64", decimal: "String", str: "String", bytes: "Vec<u8>", datetime: "std::time::SystemTime", list: "Vec<T>", set: "HashSet<T>", map: "HashMap<K, V>" },
  optional: "Option<T>",
  words: "Self abstract as async await become box break const continue crate do dyn else enum extern false final fn for gen if impl in let loop macro match mod move mut override priv pub ref return self static struct super trait true try type typeof unsafe unsized use virtual where while yield",
  any: "Value",
  int: { min: INTS.i64!.min, max: INTS.i64!.max },
  errors: {
    // `*`: any error the port's author named, because every error of the original is an Error.
    general: ["Error", "*"],
    value: ["ValueError", "InvalidValueError", "InvalidInputError", "InvalidArgumentError", "InvalidError", "ParseError"],
    range: ["RangeError", "OutOfRangeError", "OutOfBoundsError", "InvalidRangeError", "OverflowError", "ValueError", "InvalidInputError", "InvalidArgumentError"],
    type: ["TypeError", "InvalidTypeError"],
    index: ["IndexError", "OutOfBoundsError", "OutOfRangeError"],
    key: ["KeyError", "NotFoundError", "MissingKeyError", "UnknownKeyError"],
    zero: ["ZeroDivisionError", "DivisionByZeroError", "DivideByZeroError"],
    syntax: ["SyntaxError", "ParseError", "InvalidSyntaxError"],
    unsupported: ["NotImplementedError", "UnsupportedError"],
  },
  naming: "snake",
  declare: (name, params, returns) => `pub fn ${name}(${params.map((p) => `${p.name}: ${p.type}`).join(", ")})${returns === "()" ? "" : ` -> ${returns}`}`,
  rules: [
    "Write a Cargo library (src/lib.rs with top-level pub fn) or one port.rs. Crates listed under [dependencies] are built with Cargo.",
    "When the original can throw, return Result<T, (&'static str, String)> with the error name and the exact message. An error enum of your own works too, when its variants carry those names. A panic fails the check.",
    "Borrowed parameters (&str, &[T], Option<&T>), narrower integers and impl AsRef<str> are accepted. An argument the original changes in place is &mut.",
    "Objects are structs with the original names in snake_case, and Option for what may be missing. A value of several types is an enum with one variant per type.",
    "A field that can be missing and also null is an Option. Take Option<Option<T>> when the original tells the two apart: None is missing, Some(None) is null.",
    "A class is a struct with `pub fn new`. Each getter and each public field of the original is a method with `&self`, or a public field of the struct. A `new` that can fail returns a Result.",
  ],
};
