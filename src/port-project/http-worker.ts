import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createServer, connect } from "node:net";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import type { Scenario, HttpCase } from "./http-plan.js";
import type { Sources } from "./analyze.js";
import { parseExact } from "../rewa/exact-json.js";

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === "string") throw Error("No loopback port");
  return address.port;
}

const ready = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = connect(port, "127.0.0.1");
    const finish = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(500, () => finish(false));
    s.once("connect", () => finish(true));
    s.once("error", () => finish(false));
  });

function html(body: string) {
  const title = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
  const links = Array.from(
    body.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["']/gi),
    (m) => m[1],
  ).sort();
  // Disregard layout whitespace, inline CSS and the order of resource links.
  const content = body
    .replace(/<(style|script|head)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .sort();
  return { title, links, content };
}
export async function replay(
  dir: string,
  root: string,
  files: Sources,
  plan: Scenario,
  target?: string,
) {
  const cwd = join(dir, target ? "candidate-data" : "source-data");
  mkdirSync(cwd);
  for (const [name, text] of files) {
    if (target && (/\.tsx?$/.test(name) || name === "package.json")) continue;
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const log = join(dir, "imports.log");
  const preload = fileURLToPath(
    new URL("../../templates/port-project/runtime.mjs", import.meta.url),
  );
  const program = target ?? process.execPath;
  const prefix = target
    ? []
    : [
        "--disable-warning=ExperimentalWarning",
        "--experimental-strip-types",
        "--import",
        pathToFileURL(preload).href,
        join(cwd, plan.entry),
      ];
  const env = {
    ...process.env,
    NODE_ENV: "production",
    NO_COLOR: "1",
    HOST: "127.0.0.1",
    REWA_SOURCE_ROOT: root,
    REWA_IMPORTS: log,
  };
  const result: unknown[] = [];
  for (const args of plan.cli) {
    const r = spawnSync(program, [...prefix, ...args], {
      env,
      cwd,
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
      maxBuffer: 512 * 1024,
    });
    if (r.status === null)
      throw Error(
        "CLI " + args.join(" ") + ": " + (r.error?.message ?? r.signal),
      );
    result.push({
      exit: r.status,
      stdout: r.stdout.replaceAll("\r\n", "\n"),
      stderr: r.stderr.replaceAll("\r\n", "\n"),
    });
  }
  const ids = new Map<string, string>();
  function normalize(value: unknown): unknown {
    if (typeof value === "string") return ids.get(value) ?? value;
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, normalize(v)]),
      );
    return value;
  }
  async function batch(cases: HttpCase[]) {
    const port = await freePort();
    const child = spawn(
      program,
      [...prefix, ...plan.args.map((a) => a.replace("{port}", String(port)))],
      {
        cwd,
        env: { ...env, PORT: String(port) },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let logs = "",
      err: Error | undefined;
    child.on("error", (e) => {
      err = e;
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (d) => (logs = (logs + String(d)).slice(-5000)));
    const closed = new Promise<void>((resolve) =>
      child.once("close", () => resolve()),
    );
    const watchdog = setTimeout(() => child.kill(), 120000);
    try {
      const started = Date.now();
      while (!(await ready(port))) {
        if (
          err ||
          child.exitCode !== null ||
          child.signalCode ||
          Date.now() - started > 30000
        )
          throw Error("Service unavailable: " + (err?.message ?? logs));
        await wait(40);
      }
      for (const c of cases) {
        const url = new URL(c.path, "http://127.0.0.1:" + port);
        if (url.origin !== "http://127.0.0.1:" + port)
          throw Error("Only loopback requests allowed");
        const response = await fetch(url, {
          method: c.method,
          redirect: "manual",
          headers: {
            ...c.headers,
            ...(c.body !== undefined
              ? { "Content-Type": "application/json" }
              : {}),
          },
          body: c.body === undefined ? undefined : JSON.stringify(c.body),
          signal: AbortSignal.timeout(10000),
        });
        const type =
          response.headers.get("content-type")?.split(";")[0]?.toLowerCase() ??
          null;
        const text = await response.text();
        if (text.length > 1024 * 1024) throw Error("Response exceeds 1 MiB");
        const body =
          text && type?.includes("json")
            ? (parseExact(text) as any)
            : text && type === "text/html"
              ? html(text)
              : text;
        if (
          c.method === "POST" &&
          response.status === 201 &&
          typeof body?.id === "string" &&
          body.id &&
          !ids.has(body.id)
        ) {
          const alphabet = /^[a-zA-Z0-9_-]+$/.test(body.id)
            ? "url-safe"
            : "other";
          ids.set(
            body.id,
            "<created-" +
              ids.size +
              "-" +
              alphabet +
              "-" +
              body.id.length +
              ">",
          );
        }
        const cors = Object.fromEntries(
          [...response.headers]
            .filter(([key]) => key.startsWith("access-control-"))
            .map(([k, v]) => [
              k,
              v
                .split(",")
                .map((s) => s.trim())
                .sort(),
            ]),
        );
        result.push({
          status: response.status,
          type,
          cors,
          body: normalize(body),
        });
      }
    } finally {
      clearTimeout(watchdog);
      if (child.exitCode === null && !child.signalCode) child.kill();
      await closed;
      writeFileSync(join(cwd, "server.log"), logs, { flag: "a" });
    }
  }
  await batch(plan.requests);
  if (plan.fixture) {
    result.push({
      persisted: normalize(
        JSON.parse(readFileSync(join(cwd, plan.fixture), "utf8")),
      ),
    });
    if (plan.restart.length)
      await batch(
        plan.restart.map((path) => ({
          method: "GET",
          path,
          origin: "restart",
        })),
      );
  }
  const loaded = existsSync(log)
    ? [...new Set(readFileSync(log, "utf8").split("\n").filter(Boolean))]
        .filter((n) => plan.dependencies.includes(n))
        .sort()
    : [];
  return { result, loaded };
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const dir = process.cwd();
  const spec = JSON.parse(readFileSync(join(dir, "session.json"), "utf8"));
  const { result, loaded } = await replay(
    dir,
    spec.root,
    new Map(spec.files),
    spec.plan,
    spec.target,
  );
  writeFileSync(
    join(dir, "responses.json"),
    JSON.stringify({ result, loaded }),
  );
}
