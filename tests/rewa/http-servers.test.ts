// Servers as they are: slow, loud, forking, on IPv6, with packed, large and
// endless answers. The original is always the same small server; the port is
// the same program in another mode, so it must pass.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckResult, checkHttp } from "../../src/rewa/http/check.js";
import { copiesProgram, keepPrograms, missed, sideCommand } from "../../src/rewa/http/servers.js";
import { removeTemp } from "../../src/temp.js";

const FIXTURE = join(__dirname, "../fixtures/http/odd");
const PATHS = ["/gzip", "/brotli", "/chunks", "/empty", "/same", "/cookies", "/away", "/links", "/text", "/bytes", "/none"];
let work: string;

/** A project folder with the server and its requests. */
function project(name: string, requests: readonly object[], more: { source?: object; candidate?: object; config?: object } = {}): string {
  const dir = join(work, name);
  if (!existsSync(dir)) cpSync(FIXTURE, dir, { recursive: true });
  writeFileSync(join(dir, "requests.jsonl"), requests.map((r) => `${JSON.stringify(r)}\n`).join(""));
  const side = { run: ["node", "server.mjs"], env: { PORT: "{port}" } };
  writeFileSync(join(dir, "rewa.http.json"), JSON.stringify({ schema: "rewa.http/1", source: { ...side, ...more.source }, candidate: { ...side, ...more.candidate }, requests: "requests.jsonl", ...more.config }));
  return join(dir, "rewa.http.json");
}
const inMode = (MODE: string): { candidate: object } => ({ candidate: { env: { PORT: "{port}", MODE } } });
const told = (r: HttpCheckResult): string[] => r.differences.map((d) => `${d.requests[0]}: ${d.part} ${d.place}`.trimEnd());

beforeAll(() => {
  // Windows may give the folder its short name, and a command names the real one.
  work = realpathSync.native(mkdtempSync(join(tmpdir(), "rewa-http-servers-")));
});
afterAll(() => removeTemp(work));

describe("answers of every form", () => {
  it("compares packed, chunked, empty and binary answers, cookies, redirects and links to the own port", async () => {
    const config = project("forms", [...PATHS.map((path) => ({ path })), { method: "HEAD", path: "/text" }]);
    const r = await checkHttp(config, { extra: 20 });
    expect(told(r)).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", exitCode: 0, counts: { requests: 12, compared: 12, differing: 0 } });
    expect(r.counts.extra).toBeGreaterThan(10);
    const record = JSON.parse(readFileSync(join(work, "forms/.rewa/http-record/record.json"), "utf8"));
    const answer = (path: string): { status: number; headers: [string, string][]; body: { text?: string } } => record.runs[0].answers[PATHS.indexOf(path)];
    expect(answer("/gzip").body.text).toBe('{"packed":true}');
    expect(answer("/brotli").body.text).toBe("brotli text");
    expect(answer("/chunks").body.text).toBe('{"parts":[1,2,3]}');
    expect(answer("/empty").status).toBe(204);
    expect(answer("/same").status).toBe(304);
    expect(answer("/cookies").headers.filter(([n]) => n === "set-cookie")).toHaveLength(3);
    // The redirect is an answer: nobody follows it, and its port is written as a name.
    expect(answer("/away").status).toBe(302);
    expect(answer("/away").headers.find(([n]) => n === "location")?.[1]).toBe("http://localhost:{port}/text");
    expect(answer("/links").body.text).toContain("http://127.0.0.1:{port}/links");
  });

  it("takes a packed answer for the same as a plain one, except for its header", async () => {
    const r = await checkHttp(project("packed", [{ path: "/gzip" }], inMode("plain")), { extra: 0 });
    expect(r.differences.map((d) => [d.part, d.original, d.port])).toEqual([["header content-encoding", "gzip", "(missing)"]]);
  });

  it("finds the missing last row of a 5 MB list", async () => {
    expect((await checkHttp(project("large", [{ path: "/large" }]), { extra: 0 })).decision).toBe("passed");
    const r = await checkHttp(project("large", [{ path: "/large" }], inMode("short")), { extra: 0 });
    expect(r.differences).toMatchObject([{ part: "body", original: "60000 items", port: "59999 items" }]);
    expect(r.differences[0]!.why).toContain('"id":59999');
  });

  it.each([
    ["server-sent events", { path: "/events" }, "the body: server-sent events do not end"],
    ["the messages of a WebSocket", { path: "/live", headers: { connection: "Upgrade", upgrade: "websocket" } }, "the messages of its WebSocket"],
  ])("names %s as not compared, and passes once they are left out on purpose", async (_, news, what) => {
    const requests = [{ name: "news", ...news }, { path: "/text" }];
    const r = await checkHttp(project("events", requests), { extra: 0 });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, notCompared: [{ request: "news", what }] });
    expect(r.next).toContain('"news"');
    const accepted = await checkHttp(project("events", requests, { config: { ignore: { bodies: ["news"] } } }), { extra: 0 });
    expect(accepted.decision).toBe("passed");
  });
});

describe("the program of a server", () => {
  const side = { run: ["./port/server"], env: {}, cwd: "", ready: "/" };
  /** A project whose port is built as `name`, and its program in a run. */
  const built = (project: string, name: string, text: string): string => {
    const dir = join(work, project);
    for (const at of [dir, join(dir, "box")]) {
      mkdirSync(join(at, "port"), { recursive: true });
      writeFileSync(join(at, "port", name), text);
    }
    return dir;
  };
  const program = (dir: string, fresh: string[]): string => sideCommand({ dir, fresh }, side, "candidate", 3000, { cwd: join(dir, "box") }).argv[0]!;

  it.runIf(process.platform === "win32")("without .exe is started from one copy with that name, until it is built again", async () => {
    const last = await keepPrograms(async () => {
      const first = program(built("no-exe", "server", "MZ first"), []);
      expect(first).toMatch(/[\\/]server\.exe$/);
      expect(readFileSync(first, "utf8")).toBe("MZ first");
      expect(program(join(work, "no-exe"), [])).toBe(first);
      const second = program(built("no-exe", "server", "MZ the second"), []);
      expect(readFileSync(second, "utf8")).toBe("MZ the second");
      expect(existsSync(first)).toBe(false);
      return second;
    });
    expect(existsSync(last)).toBe(false);
  });

  it("in a fresh folder is the copy of the run, and a measurement knows that it is new each time", () => {
    const name = process.platform === "win32" ? "server.exe" : "server";
    const dir = built("exe", name, "MZ");
    expect(program(dir, ["port"])).toBe(join(dir, "box", "port", name));
    expect(program(dir, [])).toBe(join(dir, "port", name));
    expect(copiesProgram({ dir, fresh: ["port"] }, side)).toBe(true);
    expect(copiesProgram({ dir, fresh: ["data"] }, side)).toBe(false);
  });
});

describe("what a server misses in the folder where it starts", () => {
  const box = join(tmpdir(), "rewa-app-x", "cwd");
  let dir: string;
  beforeAll(() => {
    dir = join(work, "misses");
    for (const d of ["app", "config", "data", "node_modules"]) mkdirSync(join(dir, d), { recursive: true });
    for (const f of ["main.py", "package.json", "settings.yaml", "artisan", "Gemfile", "rewa.http.json"]) writeFileSync(join(dir, f), "");
  });
  it.each<[string, string, string[]]>([
    ["Python: a module that is a folder", "ModuleNotFoundError: No module named 'app'", ["app"]],
    ["Python: a module in a folder", "ModuleNotFoundError: No module named 'app.main'", ["app"]],
    ["uvicorn: a module that is a file", 'ERROR:    Error loading ASGI app. Could not import module "main".', ["main.py"]],
    ["Python: a package that is not installed", "ModuleNotFoundError: No module named 'flask'", []],
    ["Node: a file by its full path", `Error: ENOENT: no such file or directory, open '${join(box, "config", "default.json")}'`, ["config"]],
    ["Node: the same with doubled backslashes", `path: 'x', Error: ENOENT: no such file or directory, open ${JSON.stringify(join(box, "config", "default.json"))}`, ["config"]],
    ["Node: a package that is not installed", "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'express' imported from server.mjs", []],
    ["Go", "panic: open settings.yaml: The system cannot find the file specified.", ["settings.yaml"]],
    ["PHP", "Could not open input file: artisan", ["artisan"]],
    ["Java", "java.io.FileNotFoundException: settings.yaml (No such file or directory)", ["settings.yaml"]],
    ["Ruby", "Could not locate Gemfile or .bundle/ directory", ["Gemfile"]],
    ["a file of the computer", "open /etc/app/config: no such file or directory", []],
    ["a file that is copied", "open data/a.json: no such file or directory", []],
    ["a line about something else", "app is ready, config loaded", []],
  ])("%s", (_, line, wanted) => {
    expect(missed({ dir, fresh: ["data"] }, `starting\n${line}\n    at somewhere`, box)).toEqual(wanted);
  });

  it("never names a file by its place in the project", () => {
    expect(missed({ dir, fresh: [] }, `Error: Cannot find module '${join(dir, "app", "index.js")}'`, box)).toEqual([]);
  });
});

describe("servers of every kind", () => {
  const requests = [{ path: "/text" }, { path: "/links" }, { path: "/text", restart: true }];

  it.each(["slow", "loud", "fork", "stubborn", "v4", "v6"])("passes a port that is %s", async (mode) => {
    const config = project("kinds", requests, inMode(mode));
    const r = await checkHttp(config, { extra: 0 });
    expect(told(r)).toEqual([]);
    expect(r.decision, r.reason).toBe("passed");
  });

  it("passes a port that pauses once for longer than the original ever takes", async () => {
    const r = await checkHttp(project("stall", [{ path: "/text" }, { path: "/links" }], inMode("stall")), { extra: 0 });
    expect(told(r)).toEqual([]);
    expect(r.decision).toBe("passed");
  });

  it("compares an answer that comes in parts over seconds, and sends it few of the usual extra requests", async () => {
    const r = await checkHttp(project("rows", [{ path: "/rows" }, { path: "/text" }]), {});
    expect(told(r)).toEqual([]);
    expect(r.decision).toBe("passed");
    expect(r.hints).toEqual([expect.stringMatching(/^\d+ extra requests were not sent, because the original answers them slowly\. Send more with --extra 61\.$/)]);
    expect(r.counts.extra).toBeGreaterThan(10);
  });

  it("says that an answer may need more time than the limit", async () => {
    const r = await checkHttp(project("rows-late", [{ path: "/rows" }, { path: "/text" }], { config: { limits: { timeoutMs: 1_200 } } }), { extra: 0 });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3 });
    expect(r.reason).toMatch(/^1 request could not be compared in full\. GET \/rows: the body: the answer did not end within 1200 ms, after \d+ bytes\.$/);
    expect(r.next).toBe('When the answer only needs more time, raise "limits": {"timeoutMs": 3600} in rewa.http.json. When it never ends: add "GET /rows" to "ignore": {"bodies": [...]} in rewa.http.json: its status and headers are still compared.');
  });

  it("sends the headers of the configuration with every request, and tries each one without the key", async () => {
    const KEY = "k1";
    const both = (MODE = "") => ({ source: { env: { PORT: "{port}", KEY } }, candidate: { env: { PORT: "{port}", KEY, MODE } } });
    const requests = [{ path: "/text" }, { name: "wrong key", path: "/links", headers: { "X-Service-Key": "k2" } }];
    const headers = { "X-Service-Key": KEY };
    expect((await checkHttp(project("key", requests, { ...both(), config: { headers } }), { extra: 20 })).decision).toBe("passed");
    expect(JSON.parse(readFileSync(join(work, "key/.rewa/http-record/record.json"), "utf8")).runs[0].answers.map((a: { status: number }) => a.status)).toEqual([200, 401]);
    const open = await checkHttp(project("key", [requests[0]!], { ...both("open"), config: { headers } }), { extra: 20 });
    expect(told(open)).toContain("GET /text without the login: status");
  });

  it("does not pass a port when every request was refused, and says how to send a key or which paths to look at", async () => {
    const env = { PORT: "{port}", KEY: "k1" };
    const refused = await checkHttp(project("refused", [{ path: "/text" }, { path: "/links" }], { source: { env }, candidate: { env } }), { extra: 5 });
    expect(refused).toMatchObject({ decision: "incomplete", exitCode: 3, reason: "Every request ended with an error (401), so no right answer of the original was compared." });
    expect(refused.next).toMatch(/^For a key, add "headers": \{"<name of its header>": "<test key>"\} to the configuration: every request gets it\./);
    const lost = await checkHttp(project("lost", [{ path: "/api/text" }]), { extra: 0 });
    expect(lost).toMatchObject({ decision: "incomplete", reason: "Every request ended with an error (404), so no right answer of the original was compared." });
    expect(lost.next).toMatch(/^Check the paths in requests\.jsonl/);
  });

  it("says what to do when the port never answers", async () => {
    const r = await checkHttp(project("silent", [{ path: "/text" }], { ...inMode("silent"), config: { limits: { readyTimeoutMs: 1_500 } } }), { extra: 0 });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, log: ["starting, please wait"], counts: { compared: 0 } });
    expect(r.reason).toMatch(/^The port did not answer http:\/\/localhost:\d+\/ within 2 s\.$/);
    expect(r.next).toContain("limits.readyTimeoutMs");
  });

  it("shows the last lines of an original that does not start", async () => {
    const r = await checkHttp(project("broken", [{ path: "/text" }], { source: { env: { PORT: "{port}", MODE: "broken" } } }));
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3 });
    expect(r.reason).toBe("The original stopped before it answered (exit code 1).");
    expect(r.log!.join("\n")).toContain("the settings file is missing");
    expect(r.next).toContain("Start it yourself with");
  });

  it("says which program holds a port that the server cannot change", async () => {
    const other = createServer().listen(0, "127.0.0.1");
    await new Promise((done) => other.once("listening", done));
    const { port } = other.address() as { port: number };
    try {
      const fixed = { env: { PORT: String(port) }, port };
      const r = await checkHttp(project("taken", [{ path: "/text" }], { candidate: fixed }), { extra: 0 });
      expect(r).toMatchObject({ decision: "incomplete", reason: `Port ${port} is already in use, so the port cannot start.` });
      expect(r.next).toBe(`Stop the program that uses port ${port}, then run the same command again.`);
    } finally {
      other.close();
    }
  });

  it("tells a request without an answer from a crash", async () => {
    const both = [{ path: "/text" }, { path: "/never" }, { path: "/text" }];
    const config = project("never", both, { config: { limits: { timeoutMs: 700 } } });
    const r = await checkHttp(config, { extra: 0 });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3 });
    expect(r.reason).toBe("The original gave no usable answer to GET /never: no answer within 700 ms.");
    const crash = await checkHttp(project("crash", [{ path: "/text" }, { path: "/crash" }]), { extra: 0 });
    expect(crash.reason).toBe("The original went away during GET /crash (it ended with exit code 7).");
    expect(crash.next).toContain("Take this request out");
  });

  it.each(["20", "350"])("finds a port that ends %s ms after its last good answer", async (LATE_MS) => {
    const late = { env: { PORT: "{port}", MODE: "late", LATE_MS } };
    const r = await checkHttp(project(`late-${LATE_MS}`, [{ path: "/links" }, { path: "/text" }], { candidate: late }), { extra: 0 });
    expect(r.decision).toBe("failed");
    expect(r.differences.map((d) => [d.requests[0], d.part, d.original, d.port])).toEqual([["GET /text", "answer", "the server goes on after it", "it ended with exit code 1 after it"]]);
    expect(r.differences[0]!.log!.join("\n")).toContain("the job in the background failed");
    // An original that ends there as well is no other server.
    const same = await checkHttp(project(`both-late-${LATE_MS}`, [{ path: "/text" }], { source: late, candidate: late }), { extra: 0 });
    expect(same.decision, same.reason).toBe("passed");
  });

  it("leaves no folder behind", async () => {
    const config = project("left", [{ path: "/links" }], inMode("fork"));
    // Its own place for temporary folders: other programs make some at any time.
    const tmp = join(work, "tmp");
    mkdirSync(tmp);
    const names = ["TMPDIR", "TEMP", "TMP"];
    const before = names.map((n) => process.env[n]);
    names.forEach((n) => (process.env[n] = tmp));
    try {
      expect((await checkHttp(config, { extra: 0 })).decision).toBe("passed");
      expect(readdirSync(tmp)).toEqual([]);
    } finally {
      names.forEach((n, i) => (before[i] === undefined ? delete process.env[n] : (process.env[n] = before[i])));
    }
  });
});
