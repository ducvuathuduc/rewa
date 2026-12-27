// The routes of a server, read from its source files and OpenAPI files. Nothing
// runs for that. Each framework writes routes in a form of its own, and most of
// them put a prefix in front: with a block around the routes, a router that is
// mounted elsewhere, or a line above the class. Only what a declaration says
// is a route. A path that the program puts together while it runs stays unknown.

import { posix } from "node:path";
import { parse as parseYaml } from "yaml";
import { type Family, PATH, all, closing, familyOf, texts, withoutComments, withoutTexts } from "./source-text.js";

export interface Route {
  /** Missing: it takes every method. */
  method?: string;
  /** As the source writes it, behind the prefixes in front of it. */
  path: string;
  /** File and line. */
  at: string;
  /** Something may stand in front of the path that the source does not show. */
  loose?: true;
}

const METHODS = "get|post|put|patch|delete|head|options";

/** A place whose routes all begin with `path`: a block, or the class below an annotation. */
interface Area { from: number; to: number; path: string; on?: string }
/** A variable that routes are added to. */
interface Router { name: string; at: number; path: string; on?: string; root?: true; /** Function whose parameter it is. */ of?: string; /** Function that makes it. */ in?: string }
/** `what` answers below `path`: a variable of the same file, a file, or a function. */
interface Mount { at: number; path: string; on?: string; name?: string; file?: string; of?: string; replaces?: true }
interface Declared { at: number; path: string; method?: string; on?: string }
interface Page { file: string; code: string; family: Family; routes: Declared[]; areas: Area[]; routers: Router[]; mounts: Mount[] }

const join = (...parts: readonly string[]): string => `/${parts.map((p) => p.replace(/^\/+|\/+$/g, "")).filter((p) => p !== "").join("/")}`;
const own = (name: string): string => name.replace(/^(?:this|self)\./, "");

/** Every route that these files declare. `files`: path and text of each source file. */
export function routesIn(files: ReadonlyMap<string, string>): Route[] {
  const pages: Page[] = [];
  const constants = new Map<string, string>();
  const codes = new Map<string, string>();
  for (const [file, body] of files) {
    const family = familyOf(file);
    if (family === undefined) continue;
    const code = withoutComments(body, family);
    codes.set(file, code);
    // `CreateRequest.Route` and `BASE`: a path that has a name.
    let owner = "";
    for (const m of all(code, new RegExp(String.raw`\b(?:class|record|struct|object)\s+(?<type>\w+)|\b(?<name>[A-Za-z_]\w*)\s*(?::\s*\w+\s*)?=\s*${PATH}\s*(?=[;,\n\r]|$)`, "g"))) {
      if (m.groups!.type !== undefined) owner = m.groups!.type;
      else if (/^\/?[\w/{}:*.<>-]*$/.test(m.groups!.path!)) for (const key of [`${owner}.${m.groups!.name}`, `${file}#${m.groups!.name}`]) constants.set(key, m.groups!.path!);
    }
  }
  for (const [file, code] of codes) {
    const family = familyOf(file)!;
    const named = (name: string): string | undefined => constants.get(name) ?? constants.get(`${file}#${name}`);
    const plain = code
      .replace(/(\(\s*)([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)(?=\s*[,)])/g, (whole, open: string, name: string) => ((path) => (path === undefined ? whole : `${open}"${path}"`))(named(name)))
      .replace(/(\(\s*)([A-Za-z_]\w*)\s*\+\s*(["'])(?=\/)/g, (whole, open: string, name: string, quote: string) => ((path) => (path === undefined ? whole : `${open}${quote}${path}`))(named(name)))
      .replace(/\$\{([A-Za-z_]\w*)\}/g, (whole, name: string) => named(name) ?? whole)
      // `"/made/" + kind + "/x"`: what is added is a part that changes.
      .replace(/(\(\s*)(["'])(\/[^"'\n]*)\2\s*\+\s*([\w.$]+(?:\([^()\n]*\))?)(?:\s*\+\s*(["'])([^"'\n]*)\5)?/g, (_, open: string, quote: string, path: string, name: string, _q: string, rest = "") => `${open}${quote}${path}\${${name}}${rest}${quote}`);
    const page: Page = { file, code: plain, family, routes: [], areas: [], routers: [], mounts: [] };
    READERS[family](page, files);
    if (page.routes.length + page.mounts.length > 0) pages.push(page);
  }
  const out = new Map<string, Route>();
  for (const page of pages) {
    for (const r of page.routes) {
      for (const { path, loose } of prefixes(pages, page, r.on, r.at)) {
        const full = r.path.startsWith("~") ? join(r.path.slice(1)) : join(path, r.path);
        const route: Route = { ...(r.method === undefined ? {} : { method: r.method.toUpperCase() }), path: full, at: `${page.file}:${page.code.slice(0, r.at).split("\n").length}`, ...(loose ? { loose: true as const } : {}) };
        const key = `${route.method ?? ""} ${plainPath(full)}`;
        if (!out.has(key)) out.set(key, route);
      }
    }
  }
  return [...out.values()];
}

/** What stands in front of a route that is declared on `on` at this place. A router that is mounted twice has two. */
function prefixes(pages: readonly Page[], page: Page, on: string | undefined, at: number, seen: ReadonlySet<object> = new Set()): { path: string; loose: boolean }[] {
  const area = page.areas.filter((a) => a.from < at && at < a.to).sort((a, b) => b.from - a.from)[0];
  const mine = on === undefined ? [] : page.routers.filter((r) => r.name === own(on));
  const router = mine.filter((r) => r.at <= at).at(-1) ?? mine[0];
  if (router !== undefined && !seen.has(router) && (area === undefined || router.at > area.from)) {
    const now = new Set([...seen, router]);
    if (router.on !== undefined) return prefixes(pages, page, router.on, router.at - 1, now).map((p) => ({ ...p, path: join(p.path, router.path) }));
    const here = page.mounts.filter((m) => m.name === router.name).map((mount) => ({ mount, page }));
    const there = here.length > 0 ? [] : pages.flatMap((p) => p.mounts.filter((m) => (m.file !== undefined && m.file === page.file) || (m.of !== undefined && (m.of === router.of || m.of === router.in))).map((mount) => ({ mount, page: p })));
    const mounts = [...here, ...there].filter(({ mount }) => !seen.has(mount));
    if (mounts.length === 0) return [{ path: join(router.path), loose: router.root !== true }];
    return mounts.flatMap(({ mount, page: p }) => prefixes(pages, p, mount.on, mount.at, new Set([...now, mount])).map((x) => ({ ...x, path: join(x.path, mount.path, mount.replaces === true && mount.path !== "" ? "" : router.path) })));
  }
  if (area !== undefined && !seen.has(area)) return prefixes(pages, page, area.on, area.from - 1, new Set([...seen, area])).map((p) => ({ ...p, path: join(p.path, area.path) }));
  return [{ path: "", loose: on !== undefined && router === undefined }];
}

// ---------------------------------------------------------------------------
// The form of a path

/** Every way to write a part that changes: `:id`, `{id:int}`, `<int:id>`, `${id}`, `(?P<id>\d+)`. */
const CHANGES = /\(\?P?<\w+>(?:[^()]|\([^)]*\))*\)|\$?\{[^}]*\}|<[^>]+>|:[A-Za-z_]\w*(?:\((?:[^()]|\([^)]*\))*\))?|#\{[^}]*\}/g;
const REST = /^(?:\*.*|\{\*+.*\}|\{\w+\.\.\.\}|<path:\w+>|\(\.\*\)|:\w+[*+]|\{\w+:\.[*+]\}|\{\w+:path\})$/;
/** `/users[/{id}]` and `/users{/:id}`: a part in brackets may be missing, and gets the sign of Express for it. */
function optional(path: string): string {
  const next = path.replace(/[[{]((?:\/(?:[^[\]{}/]|\{[^{}/]*\})+)+)[\]}]/, (_, inner: string) => inner.replace(/(\/[^/?]+)\??/g, "$1?"));
  return next === path ? path : optional(next);
}
/** `/posts/*`: the same for every way to write it. */
export const plainPath = (path: string): string => join(...optional(path).replace(/^\^|\$$/g, "").split("/").map((s) => (REST.test(s) ? "**" : s.replace(CHANGES, "*").replace(/\?$/, ""))));

/** Which requests a path answers. */
export function matcher(path: string, loose: boolean): RegExp {
  const parts = optional(path).replace(/^\^|\$$/g, "").replace(/\\([./-])/g, "$1").split("/").filter((s) => s !== "").map((s) => {
    if (REST.test(s)) return "(?:/.*)?";
    const body = s.replace(/\?$/, "").replace(CHANGES, "\u0000").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("\u0000", "[^/]+");
    return /\?$/.test(s) || /^\[.*\]$/.test(s) ? `(?:/${body})?` : `/${body}`;
  });
  return new RegExp(`^${loose ? "(?:/[^/]+)*" : ""}${parts.join("")}/?$`, "i");
}

// ---------------------------------------------------------------------------
// JavaScript and TypeScript

const HANDLES = /^(?:app|server|router|api|routes?|fastify|instance|\w*(?:App|Router|Routes|Server))$/;
const MAKES_SERVER = /(?:\b(?:express|[fF]astify|polka)|restify\.createServer|jsonServer\.create|require\(\s*["'](?:express|fastify|polka)["']\s*\))\s*\(|\bnew\s+(?:Hono|OpenAPIHono|Koa|Elysia)\b/;
const MAKES_ROUTER = /\b(?:Router|createRouter|jsonServer\.router)\s*\(|\bnew\s+(?:\w+\.)?\w*Router\b/;

function script(page: Page, files: ReadonlyMap<string, string>): void {
  const { code } = page;
  const names = new Map<string, string>();
  const file = (from: string): string | undefined => {
    const base = posix.join(posix.dirname(page.file), from).replace(/\.[cm]?[jt]sx?$/, "");
    return [base, ...["ts", "js", "mjs", "cjs", "mts", "cts", "tsx", "jsx"].flatMap((e) => [`${base}.${e}`, `${base}/index.${e}`])].find((f) => files.has(f));
  };
  for (const m of all(code, /\bimport\s+(?:type\s+)?([^"';]+?)\s+from\s*["'](\.[^"']*)["']|\b(?:const|let|var)\s+([\w$]+|\{[^}]*\})\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*["'](\.[^"']*)["']\s*\)/g)) {
    const from = file(m[2] ?? m[4]!);
    if (from !== undefined) for (const name of (m[1] ?? m[3]!).replace(/\*\s*as|[{}]/g, " ").split(",")) names.set(name.trim().split(/\s+as\s+|\s*:\s*/).at(-1)!.trim(), from);
  }
  for (const m of all(code, /(?:\b(?:const|let|var|public|private|readonly)\s+|\bthis\.)([\w$]+)\s*(?::\s*[\w.<>[\]| ]+)?\s*=(?![=>])\s*([^;\n]*)/g)) {
    const [, name = "", value = ""] = m;
    const root = MAKES_SERVER.test(value);
    const base = /([\w$.]+)\.basePath\(/.exec(value)?.[1];
    if (root || base !== undefined || MAKES_ROUTER.test(value)) page.routers.push({ name, at: m.index, path: new RegExp(String.raw`\b(?:basePath\(|prefix\s*:)\s*${PATH}`).exec(code.slice(m.index, m.index + 200).split(";")[0]!)?.groups!.path ?? "", ...(base === undefined || base.startsWith("new") ? {} : { on: base }), ...(root ? { root: true as const } : {}) });
    else if (!names.has(name) && HANDLES.test(name)) names.set(name, "");
  }
  // A function that gets the server adds routes to its parameter.
  for (const m of all(code, /\(([^()]*(?:\([^()]*\)[^()]*)*)\)\s*(?::[^={;()]+)?(?:=>|\{)|\b([\w$]+)\s*=>/g)) {
    for (const p of (m[1] ?? m[2]!).split(",")) {
      const name = /^\s*([\w$]+)/.exec(p)?.[1] ?? "";
      if (HANDLES.test(name) && !names.has(name) && !page.routers.some((r) => r.name === name)) page.routers.push({ name, at: m.index, path: "" });
    }
  }
  /** Whether routes are added to this variable. One that another file gives has to be called like a server; `api` is a client as often. */
  const serves = (on: string): boolean => page.routers.some((r) => r.name === own(on)) || (HANDLES.test(own(on)) && !/^(?:api|server)$/.test(own(on)) && (names.get(own(on)) ?? "") !== "");
  let end = -1;
  let chain: string | undefined;
  for (const m of all(code, new RegExp(String.raw`(?<on>[\w$.]+|\))\s*\.\s*(?:(?<method>${METHODS}|del|all)|(?<route>route|use|register|mount))\s*\((?=(?<args>\s*(?:\[\s*)?(?:${PATH})?))`, "g"))) {
    const open = m.index + m[0].length - 1;
    const close = closing(code, open);
    const on = m.groups!.on === ")" ? (end >= 0 && m.index - 1 <= end && end <= m.index ? chain : undefined) : m.groups!.on!;
    if (on === undefined || !serves(on)) continue;
    [end, chain] = [close, on];
    const inside = code.slice(open + 1, close);
    const { method, route, path } = m.groups!;
    // `"/x".replace(...)` is another path than it looks.
    if (/^\s*[.+]/.test(inside.slice(m.groups!.args!.length))) continue;
    const list = m.groups!.args!.includes("[") ? texts(inside.slice(0, inside.indexOf("]"))) : path === undefined ? [] : [path];
    if (method !== undefined) {
      // `app.get("title")` reads a setting, and `router.get(name)` an entry.
      if (/,/.test(inside.slice(m.groups!.args!.length)) || /^\s*[,)]/.test(code.slice(open + 1 + m.groups!.args!.length)) && page.routers.some((r) => r.name === own(on))) for (const p of list) if (/^[/*]|^$/.test(p) && !(p === "" && inside.trim() === '""')) page.routes.push({ at: m.index + m[0].lastIndexOf("."), path: p, on, ...(method === "all" ? {} : { method: method === "del" ? "delete" : method }) });
      continue;
    }
    const config = /\bmethod\s*:/.test(inside) && route === "route";
    if (config) {
      for (const o of all(inside, new RegExp(String.raw`\bmethod\s*:\s*(?<list>\[[^\]]*\]|["'\`][\w*]+["'\`])[\s\S]{0,400}?\b(?:url|path)\s*:\s*${PATH}`, "g"))) for (const verb of texts(o.groups!.list!)) page.routes.push({ at: open + 1 + o.index, path: o.groups!.path!, on, ...(verb === "*" ? {} : { method: verb }) });
      for (const o of all(inside, new RegExp(String.raw`\b(?:url|path)\s*:\s*${PATH}\s*,\s*method\s*:\s*(?<list>\[[^\]]*\]|["'\`][\w*]+["'\`])`, "g"))) for (const verb of texts(o.groups!.list!)) page.routes.push({ at: open + 1 + o.index, path: o.groups!.path!, on, ...(verb === "*" ? {} : { method: verb }) });
      continue;
    }
    if (route === "route" && !/,/.test(inside)) {
      // `.route("/x").get(show).post(create)`
      for (let next = close; ; ) {
        const verb = new RegExp(String.raw`^\)\s*\.\s*(${METHODS}|all)\s*\(`).exec(code.slice(next, next + 80));
        if (verb === null) break;
        for (const p of list) page.routes.push({ at: next + verb[0].indexOf("."), path: p, on, ...(verb[1] === "all" ? {} : { method: verb[1]! }) });
        next = closing(code, next + verb[0].length - 1);
        end = next;
      }
      continue;
    }
    const prefix = list[0] ?? new RegExp(String.raw`\bprefix\s*:\s*${PATH}`).exec(inside)?.groups!.path ?? "";
    for (const w of all(inside, /\brequire\s*\(\s*["'](\.[^"']*)["']\s*\)|\bimport\s*\(\s*["'](\.[^"']*)["']\s*\)|(?<![.\w$"'`/])([A-Za-z_$][\w$]*)(?!\s*:)/g)) {
      const from = w[1] ?? w[2];
      const target = from === undefined ? names.get(w[3]!) : file(from);
      if (target !== undefined && target !== "") page.mounts.push({ at: m.index, path: prefix, on, file: target });
      else if (w[3] !== undefined && own(on) !== w[3] && page.routers.some((r) => r.name === w[3])) page.mounts.push({ at: m.index, path: prefix, on, name: w[3] });
    }
  }
  // A file that gets the server: `require("./routes")(app)`, `addRoutes(app)`.
  for (const m of all(code, /(?:\brequire\s*\(\s*["'](\.[^"']*)["']\s*\)|(?<![.\w$])([A-Za-z_$][\w$]*))\s*\(\s*(?:this\.)?([\w$]+)\s*[,)]/g)) {
    const target = m[1] === undefined ? names.get(m[2]!) : file(m[1]);
    if (target !== undefined && target !== "" && page.routers.some((r) => r.name === m[3])) page.mounts.push({ at: m.index, path: "", on: m[3]!, file: target });
  }
  // Classes of NestJS.
  if (/@Controller\b/.test(code)) {
    classes(page, new RegExp(String.raw`@Controller\s*\(\s*(?:\{[^}]*?\bpath\s*:\s*)?(?:${PATH})?`));
    for (const m of all(code, new RegExp(String.raw`@(?<method>Get|Post|Put|Patch|Delete|Head|Options|All)\s*\(\s*(?:${PATH})?\s*\)`, "g"))) page.routes.push({ at: m.index, path: m.groups!.path ?? "", ...(m.groups!.method === "All" ? {} : { method: m.groups!.method! }) });
    const prefix = [...files.values()].map((t) => new RegExp(String.raw`\.setGlobalPrefix\(\s*${PATH}`).exec(t)?.groups!.path).find((p) => p !== undefined);
    if (prefix !== undefined) for (const a of page.areas) a.path = join(prefix, a.path);
  }
  if (/\b(?:createServer|IncomingMessage|ServerResponse|writeHead|Deno\.serve|Bun\.serve)\b/.test(code)) compared(page);
}

/** A server without a framework: `req.method === "GET" && path === "/tax"`, `case "/tax":`, `"GET /tax": show`. */
function compared(page: Page): void {
  const { code } = page;
  const verb = new RegExp(`\\b(?:method|Method|REQUEST_METHOD)\\b[^&|?;{}]{0,20}?["'\`](${METHODS})["'\`]|["'\`](${METHODS})["'\`]\\s*={2,3}\\s*[\\w.]*\\bmethod\\b`, "i");
  const at = (index: number): { method?: string } => {
    // The condition that the comparison stands in, and the `case` above it.
    const from = Math.max(...["if ", "if(", "elif ", "case ", ";", "}", "\n\n"].map((w) => code.lastIndexOf(w, index)));
    const line = code.slice(from, code.indexOf("\n", index) < 0 ? undefined : code.indexOf("\n", index)).split(/\)\s*(?:\{|return\b)/)[0]!;
    const found = verb.exec(line);
    return found === null ? {} : { method: (found[1] ?? found[2])! };
  };
  for (const m of all(code, new RegExp(String.raw`(?<!location\.)\b(?:url|URL|path|pathname|Path|requestPath|uri)\s*={2,3}\s*${PATH}`, "g"))) if (/^\/[^\s?]*$/.test(m.groups!.path!)) page.routes.push({ at: m.index, path: m.groups!.path!, ...at(m.index) });
  for (const m of all(code, new RegExp(String.raw`(?:\bcase\s+|[{,]\s*)["'\`](?<method>${METHODS}) (?<path>\/[^"'\`\s]*)["'\`]\s*:`, "gi"))) page.routes.push({ at: m.index + m[0].search(/["'`]/), path: m.groups!.path!, method: m.groups!.method! });
  for (const s of all(code, /\bswitch\s*\(\s*[^{]*\b(?:url|path|pathname|Path)\b[^{]*\{/g)) {
    const to = closing(code, s.index + s[0].length - 1);
    for (const m of all(code.slice(s.index, to), new RegExp(String.raw`\bcase\s+${PATH}`, "g"))) if (/^\/[^\s?]*$/.test(m.groups!.path!)) page.routes.push({ at: s.index + m.index, path: m.groups!.path! });
  }
}

/** The classes of a file, each with the path that the annotation above it gives. */
function classes(page: Page, above: RegExp, path = (found: RegExpExecArray, _name: string): string => found.groups!.path ?? ""): void {
  const { code } = page;
  const bare = withoutTexts(code);
  for (const m of all(bare, /\b(?:class|interface|object|record)\s+(\w+)[^{;]*\{/g)) {
    const open = m.index + m[0].length - 1;
    // The annotations of a class begin where the code before it ends.
    const found = above.exec(code.slice(Math.max(bare.lastIndexOf(";", m.index), bare.lastIndexOf("}", m.index)) + 1, m.index));
    if (found !== null) page.areas.push({ from: open, to: closing(code, open), path: path(found, m[1]!) });
  }
}

// ---------------------------------------------------------------------------
// Python

function python(page: Page, files: ReadonlyMap<string, string>): void {
  const { code } = page;
  const args = (open: number): string => code.slice(open + 1, closing(code, open));
  const verbs = (more: string, usual: string | undefined): (string | undefined)[] => ((list) => (list === undefined ? [usual] : texts(list)))(/\bmethods?\s*=\s*([[({][^\])}]*|["']\w+["'])/.exec(more)?.[1]);
  const names = new Map<string, string>();
  for (const m of all(code, /^[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n]+)|^[ \t]*import[ \t]+([\w., ]+)/gm)) {
    if (m[3] !== undefined) for (const n of m[3].split(",").map((s) => s.trim().split(/\s+as\s+/))) names.set(n.at(-1)!, n[0]!);
    else for (const n of m[2]!.replace(/[()]/g, "").split(",").map((s) => s.trim().split(/\s+as\s+/))) if (n[0] !== "") names.set(n.at(-1)!, `${m[1]!.replace(/\.+$/, (d) => (d.length === m[1]!.length ? "" : d))}.${n[0]}`);
  }
  /** The file of `users.views.blueprint`, also when the name goes on behind the module. */
  const module = (dotted: string): string | undefined => {
    const [first = "", ...rest] = dotted.split(".");
    const parts = [...(names.get(first) ?? first).split("."), ...rest].filter((p) => p !== "");
    for (let n = parts.length; n > 0; n--) {
      const base = parts.slice(0, n).join("/");
      const near = posix.join(posix.dirname(page.file), base);
      const hit = [`${near}.py`, `${near}/__init__.py`].find((f) => files.has(f)) ?? [...files.keys()].find((f) => [`${base}.py`, `${base}/__init__.py`].some((e) => f === e || f.endsWith(`/${e}`)));
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  for (const m of all(code, /^[ \t]*(?:self\.)?(\w+)[^=\n]*=\s*(?:\w+\.)*(Flask|FastAPI|Starlette|Sanic|Bottle|Quart|Application|RouteTableDef|APIRouter|Blueprint|\w*Router)\s*\(/gm)) {
    const inside = args(m.index + m[0].length - 1);
    page.routers.push({ name: m[1]!, at: m.index, path: new RegExp(String.raw`\b(?:url_)?prefix\s*=\s*${PATH}`).exec(inside)?.groups!.path ?? "", ...(/Router$|^Blueprint$/.test(m[2]!) ? {} : { root: true as const }) });
  }
  for (const m of all(code, new RegExp(String.raw`@(?:(?<on>[\w.]+)\.)?(?<method>route|api_route|${METHODS})\s*\(\s*(?:path\s*=\s*|rule\s*=\s*)?${PATH}`, "g"))) {
    if (!/^(?:\/|$)/.test(m.groups!.path!) || (m.groups!.on === undefined && !/\bbottle\b/.test(code))) continue;
    const kind = m.groups!.method!;
    for (const method of /route$/.test(kind) ? verbs(args(m.index + m[0].indexOf("(")), "GET") : [kind]) page.routes.push({ at: m.index, path: m.groups!.path!, ...(m.groups!.on === undefined ? {} : { on: m.groups!.on }), ...(method === undefined ? {} : { method }) });
  }
  for (const m of all(code, new RegExp(String.raw`(?<on>[\w.]+)\.(?<how>add_url_rule|add_api_route|add_route|add_(?:${METHODS}))\s*\(\s*(?:["']\*["']\s*,\s*)?${PATH}`, "g"))) {
    const verb = /^add_(get|post|put|patch|delete|head|options)$/.exec(m.groups!.how!)?.[1];
    for (const method of verb === undefined ? verbs(args(m.index + m[0].indexOf("(")), m.groups!.how === "add_url_rule" ? "GET" : undefined) : [verb]) page.routes.push({ at: m.index, path: m.groups!.path!, on: m.groups!.on!.replace(/\.router$/, ""), ...(method === undefined ? {} : { method }) });
  }
  if (/\b(?:starlette|aiohttp|fastapi)\b/.test(code)) {
    for (const m of all(code, new RegExp(String.raw`(?<![\w.@])(?:web\.(?<verb>${METHODS})|(?:\w+\.)?(?:API)?Route)\s*\(\s*${PATH}`, "g"))) for (const method of m.groups!.verb === undefined ? verbs(args(m.index + m[0].indexOf("(")), "GET") : [m.groups!.verb]) page.routes.push({ at: m.index, path: m.groups!.path!, ...(method === undefined ? {} : { method }) });
    for (const m of all(code, new RegExp(String.raw`\bMount\s*\(\s*${PATH}\s*,\s*routes\s*=`, "g"))) page.areas.push({ from: m.index, to: closing(code, m.index + m[0].indexOf("(")), path: m.groups!.path! });
  }
  for (const m of all(code, /(?<on>[\w.]+)\.(?<how>register_blueprint|include_router|blueprint|mount)\s*\(/g)) {
    const inside = args(m.index + m[0].length - 1);
    const what = new RegExp(String.raw`^\s*(?:${PATH}\s*,\s*)?(?:router\s*=\s*)?(?<what>[\w.]+)`).exec(inside);
    if (what === null) continue;
    const prefix = new RegExp(String.raw`\b(?:url_)?prefix\s*=\s*${PATH}`).exec(inside)?.groups!.path ?? what.groups!.path ?? "";
    const target = page.routers.some((r) => r.name === what.groups!.what) ? { name: what.groups!.what! } : { file: module(what.groups!.what!) ?? "" };
    page.mounts.push({ at: m.index, path: prefix, on: m.groups!.on!, ...target, ...(m.groups!.how === "register_blueprint" ? { replaces: true as const } : {}) });
  }
  if (/\burlpatterns\b/.test(code)) {
    // The routes of Django have no variable: the file is mounted as a whole.
    page.routers.push({ name: "urlpatterns", at: 0, path: "", root: true });
    for (const m of all(code, new RegExp(String.raw`(?<![\w.])(?:re_path|path|url)\s*\(\s*${PATH}\s*,\s*(?<what>include\s*\(\s*(?:\(\s*)?["']?(?<file>[\w.]+))?`, "g"))) {
      const path = m.groups!.path!.replace(/^\^|\$$/g, "");
      if (m.groups!.what === undefined) page.routes.push({ at: m.index, path, on: "urlpatterns" });
      else if (/^(?:\w+)\.urls$/.test(m.groups!.file!) && page.routers.some((r) => m.groups!.file === `${r.name}.urls`)) page.mounts.push({ at: m.index, path, on: "urlpatterns", name: m.groups!.file!.split(".")[0]! });
      else page.mounts.push({ at: m.index, path, on: "urlpatterns", file: module(m.groups!.file!) ?? "" });
    }
    for (const m of all(code, new RegExp(String.raw`(?<on>\w+)\.register\s*\(\s*${PATH}\s*,\s*(?:\w+\.)*\w*ViewSet\b`, "g"))) for (const path of [m.groups!.path!, `${m.groups!.path!}/<pk>`]) page.routes.push({ at: m.index, path, on: m.groups!.on! });
  }
  for (const m of all(code, new RegExp(String.raw`\(\s*${PATH}\s*,\s*\w+Handler\b`, "g"))) if (/\btornado\b/.test(code) && m.groups!.path!.startsWith("/")) page.routes.push({ at: m.index, path: m.groups!.path! });
  if (/\bBaseHTTPRequestHandler\b|\bwsgiref\b/.test(code)) {
    const from = page.routes.length;
    compared(page);
    for (const r of page.routes.slice(from)) r.method ??= all(code.slice(0, r.at), /\bdef\s+do_([A-Z]+)\b/g).at(-1)?.[1];
  }
}

// ---------------------------------------------------------------------------
// Go

const GO_ROUTER = String.raw`\*?(?:gin\.(?:RouterGroup|Engine|IRouter|IRoutes)|echo\.(?:Echo|Group)|fiber\.(?:App|Router)|chi\.(?:Router|Mux)|mux\.Router|http\.ServeMux)`;

function go(page: Page, _files: ReadonlyMap<string, string>): void {
  const { code } = page;
  const pack = /^\s*package\s+(\w+)/m.exec(code)?.[1] ?? "";
  /** The function that a place is in: `users.Register`, `usersResource.Routes`. */
  const heads = all(code, /^func\s+(?:\(\s*\w*\s*\*?(\w+)\s*\)\s*)?(\w+)\s*\(([^)]*)\)/gm).map((m) => ({ at: m.index, name: `${m[1] ?? pack}.${m[2]}`, takes: m[3]! }));
  const around = (at: number): string => heads.filter((h) => h.at <= at).at(-1)?.name ?? "";
  for (const h of heads) for (const m of all(h.takes, new RegExp(String.raw`(\w+)\s+${GO_ROUTER}`, "g"))) page.routers.push({ name: m[1]!, at: h.at, path: "", of: h.name });
  for (const m of all(code, /\b(\w+)\s*(?::=|=|\s+\*?[\w.]+\s*=)\s*(?:gin\.(?:Default|New)|echo\.New|fiber\.New|chi\.NewRouter|chi\.NewMux|mux\.NewRouter|http\.NewServeMux|httprouter\.New)\s*\(/g)) page.routers.push({ name: m[1]!, at: m.index, path: "", in: around(m.index), root: true });
  for (const m of all(code, new RegExp(String.raw`\b(?<name>\w+)\s*:?=\s*(?<on>\w+)\.(?:Group|PathPrefix)\s*\(\s*${PATH}`, "g"))) page.routers.push({ name: m.groups!.name!, at: m.index, path: m.groups!.path!, on: m.groups!.on! });
  for (const m of all(code, new RegExp(String.raw`\b(?<on>\w+)\.(?:Route|Group)\s*\(\s*(?:${PATH}\s*,\s*)?func\s*\(`, "g"))) {
    const open = m.index + m[0].indexOf("(");
    page.areas.push({ from: open, to: closing(code, open), path: m.groups!.path ?? "", on: m.groups!.on! });
  }
  const web = /"(?:github\.com\/(?:go-chi|gofiber|bmizerany\/pat|julienschmidt)[^"]*|goji\.io[^"]*)"/.test(code);
  for (const m of all(code, new RegExp(String.raw`\b(?<on>[\w.]+)\.(?<method>${web ? "Get|Post|Put|Patch|Delete|Head|Options|All|" : ""}GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|Any)\s*\(\s*${PATH}\s*,`, "g"))) if (/^(?:\/|$)/.test(m.groups!.path!)) page.routes.push({ at: m.index, path: m.groups!.path!, on: m.groups!.on!, ...(/^(?:Any|All)$/.test(m.groups!.method!) ? {} : { method: m.groups!.method! }) });
  for (const m of all(code, new RegExp(String.raw`\b(?<on>[\w.]+)\.(?:HandleFunc|Handle)\s*\(\s*(?:["'\`](?<verb>[A-Z]+)["'\`]\s*,\s*)?${PATH}\s*,`, "g"))) {
    const [, verb, path = ""] = /^(?:([A-Z]+)\s+)?([^\s]*)$/.exec(m.groups!.path!) ?? [];
    const close = closing(code, m.index + m[0].indexOf("("));
    const methods = verb ?? m.groups!.verb;
    const later = /^\)\s*(?:\.\s*Name\([^)]*\)\s*)?\.\s*Methods\s*\(([^)]*)\)/.exec(code.slice(close, close + 300))?.[1];
    const list = later === undefined ? [methods] : [...texts(later), ...all(later, /http\.Method(\w+)/g).map((x) => x[1]!)];
    // `/files/` of the standard library answers everything below it; `/{$}` only itself.
    const plain = path.replace(/^[^/]+(?=\/)/, "").replace("{$}", "");
    if (plain.startsWith("/")) for (const method of list) page.routes.push({ at: m.index, path: plain, on: m.groups!.on === "http" ? undefined : m.groups!.on!, ...(method === undefined ? {} : { method }) } as Declared);
  }
  // `users.Register(v1.Group("/users"))`, `r.Mount("/admin", adminRouter())`
  for (const m of all(code, new RegExp(String.raw`(?<!func )\b(?:(?<pack>\w+)\.)?(?<fn>[A-Za-z]\w*)\s*\(\s*&?(?<on>\w+)(?:\.Group\s*\(\s*${PATH}\s*\))?\s*[,)]`, "g"))) if (page.routers.some((r) => r.name === m.groups!.on)) page.mounts.push({ at: m.index + 1, path: m.groups!.path ?? "", on: m.groups!.on!, of: `${m.groups!.pack ?? pack}.${m.groups!.fn}` });
  for (const m of all(code, new RegExp(String.raw`\b(?<on>\w+)\.Mount\s*\(\s*${PATH}\s*,\s*&?(?<what>[\w.]+)(?<made>\{[^}]*\}\.\w+)?(?<call>\()?`, "g"))) {
    const what = `${m.groups!.what}${m.groups!.made?.replace(/^\{[^}]*\}/, "") ?? ""}`;
    page.mounts.push({ at: m.index, path: m.groups!.path!, on: m.groups!.on!, ...(m.groups!.call === undefined && m.groups!.made === undefined ? { name: what } : { of: what.includes(".") ? what : `${pack}.${what}` }) });
  }
}

// ---------------------------------------------------------------------------
// Java and Kotlin

function java(page: Page): void {
  const { code } = page;
  /** The paths of an annotation: the ones it names, or the texts that stand alone in it. */
  const paths = (inside: string): string[] => {
    const named = new RegExp(String.raw`\b(?:value|path|uri)\s*=\s*(?:(?<list>\{[^}]*\}|\[[^\]]*\])|${PATH})`).exec(inside);
    const found = named?.groups!.list !== undefined ? texts(named.groups!.list) : named !== null ? [named.groups!.path!] : /^\s*(?:["{[]|arrayOf)/.test(inside) ? texts(inside.split(/,\s*\w+\s*=/)[0]!) : [];
    return found.length === 0 ? [""] : found;
  };
  const inside = (m: RegExpExecArray): string => ((open) => (code[open] === "(" ? code.slice(open + 1, closing(code, open)) : ""))(m.index + m[0].length);
  if (/@(?:\w*Controller|RequestMapping|Path)\b/.test(code)) {
    classes(page, /@(?:RequestMapping|Path|Controller)\s*\((?<inside>[^)]*)\)/, (found) => paths(found.groups!.inside!)[0]!.replace(/^\w*(?<!\/)$/, (word) => (/@RestController|@Controller\(/.test(found[0]) && /springframework/.test(code) ? "" : word)));
    const classLevel = (at: number): boolean => /^\s*(?:@\w+(?:\s*\([^)]*\))?\s*|public\s+|final\s+|abstract\s+|open\s+)*(?:class|interface|object|record)\b/.test(code.slice(at));
    for (const m of all(code, /@(Get|Post|Put|Patch|Delete|Head|Options)(?:Mapping)?(?=\s*\(|\s)/g)) for (const path of paths(inside(m))) page.routes.push({ at: m.index, path, method: m[1]! });
    for (const m of all(code, /@RequestMapping(?=\s*\()/g)) {
      const body = inside(m);
      if (classLevel(m.index + m[0].length + body.length + 2)) continue;
      const verbs = all(body, /RequestMethod\.(\w+)|\bmethod\s*=\s*\{?\s*([A-Z]+)\b/g).map((v) => v[1] ?? v[2]!);
      for (const path of paths(body)) for (const method of verbs.length === 0 ? [undefined] : verbs) page.routes.push({ at: m.index, path, ...(method === undefined ? {} : { method }) });
    }
    // JAX-RS: the method and the path are two annotations above the same function.
    const bare = withoutTexts(code);
    for (const m of all(code, /@(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) {
      const head = code.slice(Math.max(...[";", "}", "{"].map((end) => bare.lastIndexOf(end, m.index))) + 1, m.index) + code.slice(m.index).split(/\)\s*(?:throws[^{;]*)?[{;=]/)[0]!;
      page.routes.push({ at: m.index, path: new RegExp(String.raw`@Path\s*\(\s*(?:value\s*=\s*)?${PATH}`).exec(head)?.groups!.path ?? "", method: m[1]! });
    }
  }
  if (/\bio\.javalin\b|\bspark\.(?:Spark|Service)\b|\bspark\.\*/.test(code)) for (const m of all(code, new RegExp(String.raw`(?<![\w@])(?:\w+\.)?(?<method>${METHODS})\s*\(\s*${PATH}\s*,`, "g"))) if (/^\/|^$/.test(m.groups!.path!)) page.routes.push({ at: m.index, path: m.groups!.path!, method: m.groups!.method! });
  if (/\bio\.ktor\b/.test(code)) {
    for (const m of all(code, new RegExp(String.raw`(?<![\w.])route\s*\(\s*${PATH}[^)]*\)\s*\{`, "g"))) page.areas.push({ from: m.index, to: closing(code, m.index + m[0].length - 1), path: m.groups!.path! });
    for (const m of all(code, new RegExp(String.raw`(?<![\w.])(?<method>${METHODS})\s*(?:<[^>]*>)?\s*(?:\(\s*${PATH}\s*\))?\s*\{`, "g"))) page.routes.push({ at: m.index, path: m.groups!.path ?? "", method: m.groups!.method! });
  }
  for (const m of all(code, new RegExp(String.raw`\.createContext\s*\(\s*${PATH}`, "g"))) page.routes.push({ at: m.index, path: m.groups!.path! });
}

// ---------------------------------------------------------------------------
// Ruby

/** What `resources :posts` stands for: method and path behind the name. */
const ACTIONS: Readonly<Record<string, [string, string][]>> = { index: [["GET", ""]], create: [["POST", ""]], new: [["GET", "/new"]], show: [["GET", "/:id"]], edit: [["GET", "/:id/edit"]], update: [["PATCH", "/:id"], ["PUT", "/:id"]], destroy: [["DELETE", "/:id"]] };

function ruby(page: Page): void {
  const { code } = page;
  const rails = /\broutes\.draw\s+do\b/.test(code);
  if (!rails && !/\b(?:[Ss]inatra|Grape|Hanami|Roda)\b/.test(code)) return;
  const words = (line: string): string[] => all(line, /(?<![:\w]):(\w+)|["']([^"']+)["']/g).map((m) => m[1] ?? m[2]!);
  /** Blocks that are open: how far they are indented, and what they put in front of a route. */
  const open: { deep: number; path: string; many?: true }[] = [];
  let at = 0;
  for (const line of code.split("\n")) {
    const here = at;
    at += line.length + 1;
    const deep = line.search(/\S/);
    if (deep < 0) continue;
    if (/^\s*end\b/.test(line)) {
      while (open.length > 0 && open.at(-1)!.deep >= deep) open.pop();
      continue;
    }
    const front = open.map((o, i) => (o.many === true && open[i + 1]?.path !== "\u0000" ? `${o.path}/:${o.path.split("/").at(-1)!.replace(/s$/, "")}_id` : o.path)).filter((p) => p !== "\u0000").join("/");
    const block = /\bdo\s*(?:\|[^|]*\|)?\s*$/.test(line);
    const add = (method: string | undefined, path: string): void => void page.routes.push({ at: here + deep, path: join(front, path), ...(method === undefined ? {} : { method }) });
    const [, word = "", rest = ""] = /^\s*(\w+)\b(.*)$/.exec(line) ?? [];
    const path = new RegExp(String.raw`\bpath:\s*${PATH}`).exec(rest)?.groups!.path;
    if (/^(?:get|post|put|patch|delete|options|head|match|root)$/.test(word)) {
      const [first] = words(rest);
      const verbs = word === "match" ? words(/\bvia:\s*(\[[^\]]*\]|:\w+)/.exec(rest)?.[1] ?? "") : [word === "root" ? "get" : word];
      if (word === "root") add("GET", "");
      else if (first !== undefined && (rails || block)) for (const v of verbs.length === 0 || verbs.includes("all") ? [undefined] : verbs) add(v, first.replace(/\(\.:format\)$/, ""));
    } else if (rails && /^resources?$/.test(word)) {
      const pick = (key: string): string[] | undefined => ((m) => (m === null ? undefined : words(m[1]!.replace(/%i\[([^\]]*)\]/, (_, w: string) => w.split(/\s+/).map((x) => `:${x}`).join(" ")))))(new RegExp(String.raw`\b${key}:\s*(%i\[[^\]]*\]|\[[^\]]*\]|:\w+)`).exec(rest));
      const [only, except] = [pick("only"), pick("except") ?? []];
      const names = words(rest.split(/,\s*(?:\w+:|:\w+\s*=>)|\bdo\b/)[0]!);
      for (const name of names) for (const [action, list] of Object.entries(ACTIONS)) {
        if ((only !== undefined && !only.includes(action)) || except.includes(action) || (word === "resource" && action === "index")) continue;
        for (const [method, tail] of list) add(method, `${path ?? name}${word === "resource" ? tail.replace("/:id", "") : tail}`);
      }
      if (block) open.push({ deep, path: path ?? names[0] ?? "", ...(word === "resources" ? { many: true as const } : {}) });
      continue;
    }
    if (!block) continue;
    if (word === "namespace") open.push({ deep, path: path ?? words(rest)[0] ?? "" });
    else if (word === "scope" || word === "route_param") open.push({ deep, path: path ?? (/^\s*\(?\s*["':]/.test(rest) && !/^\s*\(?\s*:?\w+:/.test(rest) ? (word === "scope" ? words(rest)[0] ?? "" : `:${words(rest)[0]}`) : "") });
    else if (word === "member") open.push({ deep, path: "\u0000" }, { deep, path: ":id" });
    else if (word === "collection") open.push({ deep, path: "\u0000" });
    else if (/^(?:resource|group)$/.test(word)) open.push({ deep, path: words(rest)[0] ?? "" });
    else open.push({ deep, path: "" });
  }
}

// ---------------------------------------------------------------------------
// PHP

const RESOURCE: readonly [string, string, string][] = [["index", "GET", ""], ["create", "GET", "/create"], ["store", "POST", ""], ["show", "GET", "/{id}"], ["edit", "GET", "/{id}/edit"], ["update", "PUT", "/{id}"], ["destroy", "DELETE", "/{id}"]];

function php(page: Page): void {
  const { code } = page;
  if (/\bRoute::/.test(code)) {
    if (/(?:^|\/)routes\/api\.php$/.test(page.file)) page.areas.push({ from: -1, to: code.length + 1, path: "api" });
    for (const m of all(code, /\bRoute::[^;]*?(?:->|::)group\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const to = closing(code, open);
      const said = m[0] + code.slice(open, code.indexOf("function", open) < 0 ? to : Math.min(to, code.indexOf("function", open)));
      const path = new RegExp(String.raw`(?:\bprefix\s*\(\s*|["']prefix["']\s*=>\s*)${PATH}`).exec(said.slice(said.lastIndexOf("Route::")))?.groups!.path;
      page.areas.push({ from: open, to, path: path ?? "" });
    }
    for (const m of all(code, new RegExp(String.raw`(?:\bRoute::|->)(?<method>${METHODS}|any)\s*\(\s*${PATH}\s*,`, "g"))) if (/\bRoute::[^;{}]*$/.test(code.slice(0, m.index + 7))) page.routes.push({ at: m.index, path: m.groups!.path!, ...(m.groups!.method === "any" ? {} : { method: m.groups!.method! }) });
    for (const m of all(code, new RegExp(String.raw`\bRoute::match\s*\(\s*(?<list>\[[^\]]*\])\s*,\s*${PATH}`, "g"))) for (const method of texts(m.groups!.list!)) page.routes.push({ at: m.index, path: m.groups!.path!, method });
    for (const m of all(code, new RegExp(String.raw`(?:\bRoute::|->)(?<api>api)?[rR]esource\s*\(\s*${PATH}[^;]*`, "g"))) {
      const list = (word: string): string[] | undefined => ((x) => (x === null ? undefined : texts(x[1]!)))(new RegExp(String.raw`->${word}\s*\(([^)]*)\)`).exec(m[0]));
      for (const [name, method, tail] of RESOURCE) if (!(m.groups!.api !== undefined && /^(?:create|edit)$/.test(name)) && (list("only")?.includes(name) ?? true) && list("except")?.includes(name) !== true) page.routes.push({ at: m.index, path: `${m.groups!.path}${tail}`, method });
    }
  }
  const named = String.raw`\$(?:this->)?(?<on>app|group|router|route|r|api|g|proxy)`;
  for (const m of all(code, new RegExp(String.raw`${named}->group\s*\(\s*${PATH}\s*,`, "g"))) {
    const open = m.index + m[0].indexOf("(");
    page.areas.push({ from: open, to: closing(code, open), path: m.groups!.path! });
  }
  for (const m of all(code, new RegExp(String.raw`${named}->(?<method>${METHODS}|any)\s*\(\s*${PATH}\s*,`, "g"))) if (/^(?:[/[{]|$)/.test(m.groups!.path!)) page.routes.push({ at: m.index, path: m.groups!.path!, ...(m.groups!.method === "any" ? {} : { method: m.groups!.method! }) });
  for (const m of all(code, new RegExp(String.raw`${named}->map\s*\(\s*(?<list>\[[^\]]*\])\s*,\s*${PATH}`, "g"))) for (const method of texts(m.groups!.list!)) page.routes.push({ at: m.index, path: m.groups!.path!, method });
  // Symfony: `#[Route("/posts", methods: ["GET"])]`, or the same with @ in a comment.
  if (/(?:#\[|@)Route\s*\(/.test(code)) {
    const inside = (index: number): string => ((open) => code.slice(open + 1, closing(code, open)))(code.indexOf("(", index));
    const path = (said: string): string => new RegExp(String.raw`^\s*(?:(?:path\s*[:=]\s*)?${PATH})?`).exec(said)?.groups!.path ?? new RegExp(String.raw`\bpath\s*[:=]\s*${PATH}`).exec(said)?.groups!.path ?? "";
    classes(page, /(?:#\[|@)Route\s*\((?<inside>[\s\S]*?)\)\s*(?:\]|\*|\n)/, (found) => path(found.groups!.inside!));
    for (const m of all(code, /(?:#\[|@)Route\s*\(/g)) {
      const said = inside(m.index);
      if (/^[^;{]*?\bclass\s/.test(code.slice(m.index + said.length)) && !/^[^;{]*?\bfunction\s/.test(code.slice(m.index + said.length))) continue;
      const verbs = texts(/\bmethods\s*[:=]\s*([[{][^\]}]*|["']\w+["'])/.exec(said)?.[1] ?? "");
      for (const method of verbs.length === 0 ? [undefined] : verbs) page.routes.push({ at: m.index, path: path(said), ...(method === undefined ? {} : { method }) });
    }
  }
}

// ---------------------------------------------------------------------------
// C#

function csharp(page: Page): void {
  const { code } = page;
  for (const m of all(code, new RegExp(String.raw`\b(?<name>\w+)\s*=\s*(?<on>\w+)(?:\s*\.\s*\w+\([^()]*\))*?\s*\.\s*MapGroup\s*\(\s*${PATH}`, "g"))) page.routers.push({ name: m.groups!.name!, at: m.index, path: m.groups!.path!, on: m.groups!.on! });
  for (const m of all(code, new RegExp(String.raw`(?<on>\w+)(?:\s*\.\s*MapGroup\s*\(\s*(?<q1>")(?<group>[^"]*)"\s*\))?\s*\.\s*Map(?<method>Get|Post|Put|Patch|Delete)\s*\(\s*${PATH}`, "g"))) page.routes.push({ at: m.index, path: join(m.groups!.group ?? "", m.groups!.path!), on: m.groups!.on!, method: m.groups!.method! });
  for (const m of all(code, new RegExp(String.raw`(?<on>\w+)\s*\.\s*MapMethods\s*\(\s*${PATH}\s*,\s*(?<list>[^)]*?[\]}])`, "g"))) for (const method of texts(m.groups!.list!)) page.routes.push({ at: m.index, path: m.groups!.path!, on: m.groups!.on!, method });
  for (const m of all(code, /\b(\w+)\s*=\s*(?:\w+\.Build\(\)|WebApplication\.Create\w*\()/g)) page.routers.push({ name: m[1]!, at: 0, path: "", root: true });
  if (/\[Http(?:Get|Post|Put|Patch|Delete|Head|Options)\b/.test(code)) {
    classes(page, new RegExp(String.raw`\[(?:[\w, ()]*\b)?Route\s*\(\s*${PATH}`), (found, name) => found.groups!.path!.replace("[controller]", name.replace(/Controller$/, "")));
    for (const m of all(code, new RegExp(String.raw`\bHttp(?<method>Get|Post|Put|Patch|Delete|Head|Options)\s*(?=[(\],])(?:\(\s*(?:template:\s*)?(?:${PATH})?)?`, "g"))) {
      // The path may stand in an attribute of its own, and [action] is the name of the method.
      const head = code.slice(m.index).split(/\)\s*(?:where[^{]*)?(?:\{|=>)/)[0]!;
      const action = /\b(\w+)\s*(?:<[^>]*>)?\s*\([^()]*$/.exec(head)?.[1] ?? "";
      const path = (m.groups!.path ?? new RegExp(String.raw`\bRoute\s*\(\s*${PATH}`).exec(head)?.groups!.path ?? "").replace("[action]", action);
      page.routes.push({ at: m.index, path: /^[/~]/.test(path) ? `~${path.replace(/^~/, "")}` : path, method: m.groups!.method! });
    }
    for (const a of page.areas) a.path = a.path.replace("[action]", "");
  }
  // FastEndpoints: `Get("/users/{id}")` in Configure().
  if (/\bFastEndpoints\b|:\s*Endpoint\w*\s*[<{(]|:\s*(?:Ep|EndpointWithoutRequest)\b/.test(code)) {
    for (const c of all(code, /\bvoid\s+Configure\s*\(\s*\)\s*\{/g)) {
      const open = c.index + c[0].length - 1;
      for (const m of all(code.slice(open, closing(code, open)), new RegExp(String.raw`(?<![\w.])(?<method>Get|Post|Put|Patch|Delete)\s*\(\s*(?<list>${PATH}(?:\s*,\s*"[^"]*")*)\s*\)`, "g"))) for (const path of texts(m.groups!.list!)) page.routes.push({ at: open + m.index, path: path.replace(/\{nameof\((\w+)\)\}/g, "$1"), method: m.groups!.method! });
    }
  }
}

const READERS: Readonly<Record<Family, (page: Page, files: ReadonlyMap<string, string>) => void>> = { script, python, go, java, ruby, php, csharp };

// ---------------------------------------------------------------------------
// OpenAPI

/** The routes that an OpenAPI or Swagger file describes; none when it is another file. */
export function routesOfOpenApi(file: string, body: string): Route[] {
  let root: Record<string, any>;
  try {
    root = (/^\s*\{/.test(body) ? JSON.parse(body) : parseYaml(body, { maxAliasCount: 1_000 })) as Record<string, any>;
  } catch {
    return [];
  }
  if (root === null || typeof root !== "object" || (root.openapi ?? root.swagger) === undefined || root.paths === null || typeof root.paths !== "object") return [];
  const base = String(root.basePath ?? root.servers?.[0]?.url ?? "").replace(/^[a-z]+:\/\/[^/]*/i, "").replace(/\{[^}]*\}/g, "");
  return Object.entries(root.paths as Record<string, object | null>).flatMap(([path, item]) =>
    METHODS.split("|").filter((m) => Object.hasOwn(item ?? {}, m)).map((m): Route => {
      const key = body.indexOf(path);
      return { method: m.toUpperCase(), path: join(base, path), at: `${file}:${body.slice(0, Math.max(key, 0)).split("\n").length}`, loose: true };
    }),
  );
}
