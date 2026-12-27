// `rewa http import --openapi`: one valid request for each operation of an
// OpenAPI 3 or Swagger 2 description, as JSON or YAML. Things are created
// first, then read, changed and deleted, and the id of what was created goes
// into the later paths. It is a start: the record shows which of the requests
// the original really accepts.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { parse as parseYaml } from "yaml";
import { requestLine, singular } from "./capture.js";
import { type HttpRequest, HttpUsageError, type RequestBody, escapeText } from "./config.js";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

const METHODS = ["get", "head", "options", "post", "put", "patch", "delete"] as const;
/** Deepest schema that is filled in: a comment has replies that have replies. */
const DEPTH = 6;

export interface ImportSummary {
  file: string;
  requests: number;
  notes: string[];
}

interface Operation {
  method: string;
  path: string;
  op: Obj;
  parameters: Obj[];
}

class Description {
  readonly notes: string[] = [];
  /** Text patterns that REWA found no text for. */
  private readonly unmatched = new Set<string>();
  constructor(readonly root: Obj) {}

  /** What a `$ref` stands for; one into another file is left alone. */
  at(v: unknown): Obj {
    let o = obj(v);
    for (let i = 0; i < 20 && typeof o.$ref === "string"; i++) {
      const ref = o.$ref;
      if (!ref.startsWith("#/")) {
        this.note(`${ref} is in another file, and REWA does not follow it. Put everything into one file first, for example with "redocly bundle".`);
        return {};
      }
      const { $ref: _, ...own } = o;
      let to: unknown = this.root;
      for (const step of ref.slice(2).split("/")) to = obj(to)[decodeURIComponent(step).replaceAll("~1", "/").replaceAll("~0", "~")];
      o = { ...obj(to), ...own };
    }
    return o;
  }

  note(s: string): void {
    if (!this.notes.includes(s)) this.notes.push(s);
  }

  /** The path in front of every operation: `/api/v1`. */
  get base(): string {
    if (typeof this.root.basePath === "string") return this.root.basePath.replace(/\/$/, "");
    const server = obj(list(this.root.servers)[0]);
    const url = text(server.url).replace(/\{([^}]+)\}/g, (_, name: string) => text(obj(obj(server.variables)[name]).default));
    return url.replace(/^[a-z]+:\/\/[^/]*/i, "").replace(/\/$/, "").replace(/^(?=[^/])/, "/");
  }

  operations(): Operation[] {
    return Object.entries(obj(this.root.paths)).flatMap(([path, item]) => {
      const shared = this.at(item);
      return METHODS.filter((m) => isObj(shared[m])).map((method) => {
        const op = obj(shared[method]);
        const own = list(op.parameters).map((p) => this.at(p));
        const parameters = [...list(shared.parameters).map((p) => this.at(p)).filter((p) => !own.some((o) => o.name === p.name && o.in === p.in)), ...own];
        return { method, path, op, parameters };
      });
    });
  }

  // -------------------------------------------------------------------------
  // Values

  /** A value that fits a schema. Undefined when nothing has to stand there. */
  sample(schema: unknown, name: string, depth = 0): unknown {
    let s = this.at(schema);
    if (Array.isArray(s.allOf)) s = list(s.allOf).map((x) => this.whole(x)).reduce<Obj>((a, b) => ({ ...a, ...b, properties: { ...obj(a.properties), ...obj(b.properties) }, required: [...list(a.required), ...list(b.required)] }), { ...s, allOf: undefined });
    const examples = isObj(s.examples) ? Object.values(s.examples) : list(s.examples);
    for (const given of [s.example, examples[0], s.const, s.default, list(s.enum)[0]]) if (given !== undefined) return given;
    const choice = list(s.oneOf ?? s.anyOf).map((x) => this.at(x)).find((x) => x.type !== "null");
    if (choice !== undefined) return this.sample({ ...choice, ...(isObj(s.properties) ? { properties: { ...obj(choice.properties), ...s.properties } } : {}) }, name, depth);
    const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : (s.type ?? (isObj(s.properties) ? "object" : s.items !== undefined ? "array" : undefined));
    if (depth > DEPTH) return type === "array" ? [] : undefined;
    if (type === "object" || (type === undefined && s.additionalProperties !== undefined)) return this.object(s, depth);
    if (type === "array") return Array.from({ length: Math.min(Math.max(1, Number(s.minItems ?? 1)), 20) }, () => this.sample(s.items, singular(name), depth + 1)).filter((x) => x !== undefined);
    if (type === "integer" || type === "number") return number(s);
    if (type === "boolean") return true;
    return this.string(s, name);
  }

  private whole(schema: unknown): Obj {
    const s = this.at(schema);
    return Array.isArray(s.allOf) ? list(s.allOf).map((x) => this.whole(x)).reduce<Obj>((a, b) => ({ ...a, ...b, properties: { ...obj(a.properties), ...obj(b.properties) } }), s) : s;
  }

  /** The required fields, and the others that have an example. Without any mark every field is filled in. */
  private object(s: Obj, depth: number): Obj {
    const required = list(s.required);
    const out: Obj = {};
    for (const [k, v] of Object.entries(obj(s.properties))) {
      const p = this.at(v);
      if (p.readOnly === true || (required.length > 0 && !required.includes(k) && p.example === undefined && p.default === undefined)) continue;
      const value = this.sample(v, k, depth + 1);
      if (value !== undefined) out[k] = value;
    }
    return out;
  }

  private string(s: Obj, name: string): string {
    const fixed = FORMATS[text(s.format)] ?? Object.entries(NAMES).find(([k]) => name.toLowerCase().replace(/[^a-z]/g, "").includes(k))?.[1] ?? name.replace(/[_-]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    const [min, max] = [Number(s.minLength ?? 0), Number(s.maxLength ?? Infinity)];
    const fit = (t: string): string => (t.length < min ? t.padEnd(min, "a") : t.slice(0, max));
    if (typeof s.pattern !== "string") return fit(fixed || "text");
    let pattern: RegExp;
    try {
      pattern = new RegExp(s.pattern, "u");
    } catch {
      return fit(fixed);
    }
    const found = [fixed, ...TRIES].flatMap((t) => [t, fit(t), t.repeat(Math.max(1, Math.ceil(min / t.length))).slice(0, max)]).find((t) => pattern.test(t) && t.length >= min && t.length <= max);
    if (found === undefined && !this.unmatched.has(s.pattern)) {
      this.unmatched.add(s.pattern);
      this.note(`${name} has to match ${s.pattern}, and REWA found no such text. Write one into the file.`);
    }
    return found ?? fit(fixed);
  }
}

const FORMATS: Record<string, string> = {
  "date-time": "2024-05-01T08:00:00Z", date: "2024-05-01", time: "08:00:00Z", duration: "PT1H", email: "ada@example.com", uuid: "5f0c1a52-8a44-4b0e-9c55-0d3b1f2a7c11",
  uri: "https://example.com/", url: "https://example.com/", "uri-reference": "/a", hostname: "example.com", ipv4: "192.0.2.1", ipv6: "2001:db8::1", byte: "YQ==", password: "Secret-1234",
};
/** Texts for fields whose name says what they hold. */
const NAMES: Record<string, string> = {
  email: "ada@example.com", phone: "+15550100", username: "ada", password: "Secret-1234", firstname: "Ada", lastname: "Lovelace", fullname: "Ada Lovelace", website: "https://example.com/", url: "https://example.com/",
  slug: "a-title", currency: "EUR", country: "DE", language: "en", locale: "en", color: "#336699", zip: "10115", postalcode: "10115", city: "Berlin", street: "Main Street 1", date: "2024-05-01", uuid: "5f0c1a52-8a44-4b0e-9c55-0d3b1f2a7c11",
};
/** Texts that are tried against a pattern. */
const TRIES = ["a", "A", "1", "ab", "AB", "a1", "A1", "abc", "ABC", "123", "Abc1", "a-b", "a_b", "AB-123", "ABC-123", "ABC123", "abc-123", "12345", "+15550100", "555-0100", "2024-05-01", "08:00", "08:00:00", "1.0.0", "1.50", "#336699", "ada@example.com", "https://example.com/", "Secret-1234!", "5f0c1a52-8a44-4b0e-9c55-0d3b1f2a7c11", "f".repeat(24), "f".repeat(32), "f".repeat(40), "f".repeat(64), "/a", "DE", "EUR"];

function number(s: Obj): number {
  const low = typeof s.exclusiveMinimum === "number" ? s.exclusiveMinimum + 1 : s.exclusiveMinimum === true ? Number(s.minimum) + 1 : s.minimum === undefined ? undefined : Number(s.minimum);
  const high = typeof s.exclusiveMaximum === "number" ? s.exclusiveMaximum - 1 : s.exclusiveMaximum === true ? Number(s.maximum) - 1 : s.maximum === undefined ? undefined : Number(s.maximum);
  let n = Math.min(Math.max(1, low ?? 1), high ?? Infinity);
  const step = Number(s.multipleOf ?? 0);
  if (step > 0) n = Math.ceil(n / step) * step;
  return n;
}

// ---------------------------------------------------------------------------
// Requests

/** The JSON path of the id in what an operation answers, and its schema: `/id`, `/data/id`. */
function idOf(d: Description, op: Obj, param: string): string | undefined {
  const answer = Object.entries(obj(op.responses)).find(([status]) => /^2/.test(status))?.[1];
  const r = d.at(answer);
  const schema = r.schema ?? obj(Object.entries(obj(r.content)).find(([type]) => /json/.test(type))?.[1]).schema;
  const names = [param, "id", "_id", "uuid", "guid", param.replace(/_?id$/i, ""), "slug", "key"].filter((n) => n !== "");
  const find = (s: unknown, path: string, depth: number): string | undefined => {
    const o = d.at(s);
    const parts = [o, ...list(o.allOf).map((x) => d.at(x))];
    const properties = Object.assign({}, ...parts.map((p) => obj(p.properties))) as Obj;
    const own = names.find((n) => properties[n] !== undefined && !isObj(d.at(properties[n]).properties));
    if (own !== undefined) return `${path}/${own}`;
    if (depth === 2) return undefined;
    for (const [k, v] of Object.entries(properties)) {
      const inner = find(v, `${path}/${k}`, depth + 1);
      if (inner !== undefined) return inner;
    }
    return undefined;
  };
  return schema === undefined ? undefined : find(schema, "", 0);
}

/** The body of an operation, and the type it is sent as. */
function bodyOf(d: Description, o: Operation): { body: RequestBody; type?: string } | undefined {
  const old = o.parameters.filter((p) => p.in === "body" || p.in === "formData");
  const content = obj(d.at(o.op.requestBody).content);
  const types = Object.keys(content);
  const form = (fields: Obj): { body: RequestBody; type: string } => ({
    body: { text: Object.entries(fields).map(([k, v]) => `${escapeText(k)}=${escapeText(typeof v === "object" ? JSON.stringify(v) : String(v))}`).join("&") },
    type: "application/x-www-form-urlencoded",
  });
  const parts = (fields: Obj, files: (name: string) => boolean): { body: RequestBody; type: string } => {
    const mark = "rewa-part";
    const part = ([k, v]: [string, unknown]): string => `--${mark}\r\nContent-Disposition: form-data; name="${k}"${files(k) ? `; filename="${k}.txt"\r\nContent-Type: text/plain` : ""}\r\n\r\n${typeof v === "object" ? JSON.stringify(v) : String(v)}\r\n`;
    return { body: { text: `${Object.entries(fields).map(part).join("")}--${mark}--\r\n` }, type: `multipart/form-data; boundary=${mark}` };
  };
  if (old.length > 0) {
    const whole = old.find((p) => p.in === "body");
    if (whole !== undefined) return { body: { json: d.sample(whole.schema, text(whole.name)) ?? {} } };
    const used = old.filter((p) => p.required === true || p.example !== undefined || p.default !== undefined);
    const fields = Object.fromEntries((used.length === 0 ? old : used).map((p) => [text(p.name), p.type === "file" ? "text" : d.sample(p, text(p.name))]));
    return old.some((p) => p.type === "file") || list(o.op.consumes).includes("multipart/form-data") ? parts(fields, (n) => old.some((p) => p.name === n && p.type === "file")) : form(fields);
  }
  if (types.length === 0) return undefined;
  const type = types.find((t) => /[/+]json\b/.test(t)) ?? types.find((t) => t.includes("urlencoded")) ?? types.find((t) => t.startsWith("multipart/")) ?? types[0]!;
  const media = obj(content[type]);
  const given = media.example ?? d.at(Object.values(obj(media.examples))[0]).value;
  const value = given ?? d.sample(media.schema, "text");
  if (/[/+]json\b|^\*\/\*$/.test(type)) return { body: { json: value ?? {} }, ...(type === "application/json" || type === "*/*" ? {} : { type }) };
  if (type.includes("urlencoded")) return form(obj(value));
  if (type.startsWith("multipart/")) {
    const properties = obj(d.at(media.schema).properties);
    return parts(obj(value), (n) => text(obj(d.at(properties[n])).format) === "binary" || properties[n] !== undefined && d.at(properties[n]).contentMediaType !== undefined);
  }
  return { body: { text: typeof value === "string" ? value : JSON.stringify(value ?? "") }, type: type.includes("*") ? "text/plain" : type };
}

const depthOf = (path: string): number => path.split("/").length;
/** Creates first and parents before children; reads, then changes; deletes last and children before parents. */
function order(o: Operation): number {
  const creates = o.method === "post" && !/\}\/?$/.test(o.path) && !/\/(?:search|query|login|logout|refresh)\/?$/i.test(o.path);
  if (/\/(?:login|signin|token|sessions?|auth(?:enticate)?)\/?$/i.test(o.path) && o.method === "post") return 1_000;
  if (/\/(?:register|signup)\/?$/i.test(o.path) && o.method === "post") return 0;
  if (creates) return 2_000 + depthOf(o.path);
  if (["get", "head", "options"].includes(o.method)) return 3_000;
  if (o.method !== "delete") return /\/logout\/?$/i.test(o.path) ? 9_000 : 4_000;
  return 8_000 - depthOf(o.path);
}

/** The name that a person reads in every report. FastAPI writes `read_task_tasks__task_id__get` for its function read_task. */
function nameOf({ op, path, method }: Operation): string {
  const id = text(op.operationId);
  const added = `${path.replace(/\W/g, "_")}_${method}`;
  return id.length > added.length && id.endsWith(added) ? id.slice(0, -added.length) : id || text(op.summary).slice(0, 80);
}

/** The requests of a description, in an order that works. */
export function requestsOf(d: Description): HttpRequest[] {
  const operations = d.operations().map((o, i) => ({ o, i })).sort((a, b) => order(a.o) - order(b.o) || a.i - b.i).map(({ o }) => o);
  /** Collection path -> the request that creates in it. */
  const created = new Map<string, { op: Obj; request: HttpRequest; name?: string }>();
  const names = new Set<string>();
  const login: string[] = [];
  const out: HttpRequest[] = [];
  for (const o of operations) {
    // `/posts/{postId}` names something that `POST /posts` made.
    const path = o.path.split("/").map((segment, i, all) => segment.replace(/\{([^}]+)\}/g, (_, param: string) => {
      const from = created.get(all.slice(0, i).join("/"));
      const place = from === undefined || segment !== `{${param}}` ? undefined : idOf(d, from.op, param);
      if (from !== undefined && place !== undefined) {
        if (from.name === undefined) {
          const base = `${singular(all[i - 1] ?? "it").replace(/\W+/g, "_").replace(/^(?=\d)/, "_") || "it"}_id`;
          let name = base;
          for (let n = 2; names.has(name); n++) name = `${base}_${n}`;
          names.add(name);
          from.name = name;
          from.request.save[name] = place;
        }
        return `{{${from.name}}}`;
      }
      const p = o.parameters.find((x) => x.in === "path" && x.name === param);
      return escapeText(String(d.sample({ ...obj(p?.schema ?? p), ...(p?.example === undefined ? {} : { example: p.example }) }, param) ?? "1"));
    })).join("/");
    const given = (p: Obj): unknown => p.example ?? d.at(Object.values(obj(p.examples))[0]).value ?? d.sample(p.schema ?? { ...p, in: undefined, name: undefined, required: undefined }, text(p.name));
    const query = o.parameters.filter((p) => p.in === "query" && p.required === true).flatMap((p) => {
      const v = given(p);
      return (Array.isArray(v) ? v : [v]).map((x) => `${escapeText(text(p.name))}=${escapeText(typeof x === "object" ? JSON.stringify(x) : String(x))}`);
    });
    const headers: Record<string, string> = {};
    for (const p of o.parameters) if (p.in === "header" && p.required === true && !/^(?:accept|content-type|authorization)$/i.test(text(p.name))) headers[text(p.name).toLowerCase()] = String(given(p));
    const sent = bodyOf(d, o);
    if (sent?.type !== undefined) headers["content-type"] = sent.type;
    const request: HttpRequest = {
      name: nameOf(o),
      method: o.method.toUpperCase(),
      path: `${d.base}${path}${query.length === 0 ? "" : `?${query.join("&")}`}`,
      headers,
      ...(sent === undefined ? {} : { body: sent.body }),
      save: {},
      restart: false,
      session: "",
    };
    out.push(request);
    if (o.method === "post" && !created.has(o.path.replace(/\/$/, ""))) created.set(o.path.replace(/\/$/, ""), { op: o.op, request });
    if (list(o.op.security ?? d.root.security).some((s) => Object.keys(obj(s)).length > 0)) login.push(request.name || `${request.method} ${request.path}`);
  }
  if (login.length > 0) d.note(`${login.length} of ${out.length} requests need a login: ${login.slice(0, 5).join(", ")}${login.length > 5 ? " and more" : ""}. Put a login request in front, save its token with "save": {"token": "/token"}, and add "headers": {"authorization": "Bearer {{token}}"} to these.`);
  return out;
}

/** Writes the requests of a description file. Throws HttpUsageError when it cannot be read. */
export function importOpenApi(path: string, out: string): ImportSummary {
  if (existsSync(out)) throw new HttpUsageError(`${out} exists already. Name another file with --out, or remove it first`);
  let root: unknown;
  try {
    const body = readFileSync(path, "utf8").replace(/^\ufeff/, "");
    root = /^\s*\{/.test(body) ? JSON.parse(body) : parseYaml(body, { maxAliasCount: 1_000 });
  } catch (e) {
    throw new HttpUsageError(`${path} is neither JSON nor YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  if (!isObj(root) || (typeof root.openapi !== "string" && typeof root.swagger !== "string") || !isObj(root.paths)) throw new HttpUsageError(`${path} is no OpenAPI description: "openapi" or "swagger", and "paths", are missing`);
  const d = new Description(root);
  const requests = requestsOf(d);
  if (requests.length === 0) throw new HttpUsageError(`${path} describes no operation`);
  const file = `# Made by rewa http import from ${basename(path)}. Change it as you like: one request per line.\n${requests.map((r) => `${requestLine(r)}\n`).join("")}`;
  try {
    writeFileSync(out, file, { flag: "wx" });
  } catch (e) {
    throw new HttpUsageError(`cannot write ${out}: ${(e as Error).message}`);
  }
  return { file: out, requests: requests.length, notes: d.notes };
}
