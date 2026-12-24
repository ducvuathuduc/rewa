import type { Sources, analyze } from "./analyze.js";
import type { Extra } from "./oracle.js";

type Plan = ReturnType<typeof analyze>;
export type HttpCase = {
  method: string;
  path: string;
  body?: unknown;
  origin: string;
  headers?: Record<string, string>;
};
export type Scenario = {
  bin: string;
  entry: string;
  args: string[];
  fixture: string;
  requests: HttpCase[];
  cli: string[][];
  restart: string[];
  routes: string[];
  dependencies: string[];
};
const localPath = (url: string) =>
  /^\/(?!\/)[^\s\\#]*$/.test(url) &&
  !url.includes("..") &&
  !url.includes(":id");

// Discover literal calls from table-driven tests, route strings from documentation,
// and resources from example data. No checkout names, revisions or endpoint lists.
export function httpPlan(
  files: Sources,
  plan: Plan,
  seed: number,
  extra: Extra[],
): Scenario {
  const bin = plan.bins[0],
    entry = plan.commands[bin],
    source = files.get(entry)!;
  const manifest = JSON.parse(files.get("package.json")!);
  const commands = Object.values(manifest.scripts ?? {}).filter(
    (x): x is string => typeof x === "string" && x.includes(entry),
  );
  const candidates = [...files.keys()].filter((f) =>
    /^(?:fixtures?|examples?|testdata)\/.+\.json$/.test(f),
  );
  const fixture =
    candidates.find((f) => commands.some((c) => c.includes(f))) ??
    (candidates.length === 1 ? candidates[0] : "");
  const args: string[] = [];
  if (!/\bPORT\b|--port\b/.test(source))
    throw Error("HTTP server must support PORT or --port");
  if (/--host\b/.test(source)) args.push("--host", "127.0.0.1");
  if (/--port\b/.test(source)) args.push("--port", "{port}");
  if (fixture) args.push(fixture);
  const requests: HttpCase[] = [],
    changes: HttpCase[] = [];
  const unique = new Set<string>();
  const add = (
    method: string,
    path: string,
    origin: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => {
    if (
      !localPath(path) ||
      !/^(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)$/.test(method)
    )
      return;
    const key = JSON.stringify([method, path, body, headers]);
    if (unique.has(key)) return;
    unique.add(key);
    const row = { method, path, origin, body, headers };
    if (["GET", "HEAD", "OPTIONS"].includes(method)) requests.push(row);
    else changes.push(row);
  };
  add("GET", "/", "root");
  for (const route of plan.routes) {
    const [method, path] = route.split(" ");
    if (!/[:*]/.test(path)) add(method, path, "route");
  }
  for (const [name, text] of files) {
    if (/(?:test|spec)\.[cm]?ts$/.test(name)) {
      const values = new Map(
        Array.from(
          text.matchAll(/\bconst\s+(\w+)\s*=\s*['"]([^'"]+)['"]/g),
          (m) => [m[1], m[2]],
        ),
      );
      const calls = text.matchAll(
        /\bmethod\s*:\s*['"]([A-Z]+)['"]\s*,\s*(?:url|path)\s*:\s*(?:['"]([^'"]+)['"]|(\w+))/g,
      );
      for (const m of calls) add(m[1], m[2] ?? values.get(m[3]) ?? "", "test");
    }
    if (name.startsWith("public/")) add("GET", name.slice(6), "static");
    if (name === "README.md") {
      for (const m of text.matchAll(
        /^\s*(GET|HEAD|OPTIONS|POST|PATCH|PUT|DELETE)\s+(\/[^\s#]+)/gm,
      )) {
        if (!m[2].includes("...")) add(m[1], m[2], "documentation");
      }
    }
  }
  const restart: string[] = [];
  const updates: HttpCase[] = [];
  const db = fixture ? JSON.parse(files.get(fixture)!) : {};
  for (const [key, data] of Object.entries(db ?? {})) {
    if (!/^[a-zA-Z0-9_-]+$/.test(key) || !data || typeof data !== "object")
      continue;
    const url = "/" + key;
    add("GET", url, "fixture");
    restart.push(url);
    add("HEAD", url, "headers");
    add("OPTIONS", url, "cors", undefined, {
      Origin: "https://example.org",
      "Access-Control-Request-Method": "PATCH",
      "Access-Control-Request-Headers": "content-type,x-example",
    });
    const list = Array.isArray(data);
    const first = list ? data[0] : data;
    if (!first || typeof first !== "object") continue;
    let item = url;
    if (list) {
      for (const row of data.slice(0, 4)) {
        if (row?.id !== undefined)
          add("GET", url + "/" + encodeURIComponent(String(row.id)), "fixture");
      }
      add("GET", url + "/missing-" + seed, "boundary");
      for (const [field, value] of Object.entries(first).slice(0, 5)) {
        if (typeof value === "string" || typeof value === "number") {
          add(
            "GET",
            url +
              "?" +
              encodeURIComponent(field) +
              "=" +
              encodeURIComponent(String(value)),
            "query",
          );
          add(
            "GET",
            url + "?" + encodeURIComponent(field) + "=rewa-" + seed,
            "query",
          );
          const queryFields = new Set<string>();
          for (const req of requests) {
            for (const [key] of new URLSearchParams(req.path.split("?")[1])) {
              const parts = key.split(":");
              if (parts.length === 2 && /^[a-zA-Z]+$/.test(parts[1]))
                queryFields.add(parts[1]);
            }
          }
          for (const op of queryFields)
            add(
              "GET",
              url +
                "?" +
                encodeURIComponent(field) +
                ":" +
                op +
                "=" +
                encodeURIComponent(String(value)),
              "query-operator",
            );
        }
      }
      if (first.id === undefined) continue;
      item = url + "/" + encodeURIComponent(String(first.id));
    }
    const delta = {
      label: "Hồ Chí Minh " + seed,
      enabled: seed % 2 === 1,
      amount: seed % 113,
      details: { score: seed % 17 },
    };
    if (list)
      updates.push(
        { method: "POST", path: url, body: delta, origin: "create" },
        { method: "GET", path: url, origin: "read-after-create" },
      );
    for (const method of ["PUT", "PATCH"]) {
      updates.push(
        {
          method,
          path: item,
          body: { ...delta, label: method + seed },
          origin: "write",
        },
        { method: "GET", path: item, origin: "read-after-write" },
      );
    }
    if (list)
      updates.push(
        { method: "DELETE", path: item, origin: "remove" },
        { method: "GET", path: item, origin: "read-after-delete" },
        { method: "GET", path: url, origin: "list-after-delete" },
      );
    for (const value of [[], null, "text"]) {
      add(list ? "POST" : "PATCH", url, "invalid-shape", value);
    }
  }
  for (const x of extra) {
    if (
      x.api !== "http" ||
      !Array.isArray(x.args) ||
      x.args.length < 2 ||
      x.args.length > 3
    )
      throw Error("Expected http call with [method,path,optionalBody]");
    const [method, path, body] = x.args;
    if (
      typeof method !== "string" ||
      typeof path !== "string" ||
      !localPath(path) ||
      !/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method)
    )
      throw Error("Invalid HTTP call");
    requests.push({ method, path, body, origin: "supplied" });
  }

  const all = [...requests, ...updates, ...changes];
  if (all.length > 300 || requests.length < 2)
    throw Error(
      "Need between 2 and 300 local requests; supply representative inputs",
    );
  const cli = [
    ["--help"],
    ["--version"],
    ["--rewa-invalid-option"],
    ["missing-" + seed + ".json"],
  ];
  return {
    bin,
    entry,
    args,
    fixture,
    requests: all,
    cli,
    restart,
    routes: plan.routes,
    dependencies: plan.dependencies,
  };
}
