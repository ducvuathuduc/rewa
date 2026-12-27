// `rewa measure` on real programs: small scripts that are slow, heavy or
// wrong on purpose, so that the result does not depend on the computer.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { REWA } from "../../src/product.js";
import { type LoadResult, load, shot } from "../../src/rewa/measure/load.js";
import { type MeasureResult, measure } from "../../src/rewa/measure/measure.js";
import { memoryMeter } from "../../src/rewa/measure/memory.js";
import { measureMarkdown, measureText } from "../../src/rewa/measure/report.js";
import { removeTemp } from "../../src/temp.js";
import { measureCommand } from "../../src/toolkit-cli/commands/measure.js";
import { run } from "../../src/toolkit-cli.js";

/** The shared macOS machines of GitHub are too slow and too busy to say how fast a server is. */
const SHARED_MAC = process.platform === "darwin" && process.env.CI !== undefined;

// The computer counts as calm here, whatever else runs on it: these programs differ far more than any noise.
vi.mock("node:os", async (load) => {
  const os = await load<typeof import("node:os")>();
  let looks = 0;
  return { ...os, cpus: () => (looks++, os.cpus().map((c) => ({ ...c, times: { ...c.times, idle: c.times.idle + looks * 1e9 } }))) };
});

let work: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-measure-runs-"));
});
afterAll(() => removeTemp(work));

function put(path: string, text: string | object): string {
  const file = join(work, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof text === "string" ? text : JSON.stringify(text));
  return file;
}
const said = (r: MeasureResult): Record<string, string> => Object.fromEntries(r.metrics.map((m) => [m.id, m.port]));

describe("memory", () => {
  const meter = memoryMeter();
  afterAll(() => meter.close());
  const node = (code: string, stdin = "", timeoutMs = 20_000) => ({ argv: [process.execPath, "-e", code], cwd: work, env: process.env as Record<string, string>, stdin, timeoutMs });

  it("reads the peak of a program that has ended, with what it started", async () => {
    const small = await meter.run(node("0"));
    const large = await meter.run(node("Buffer.alloc(150e6, 1)"));
    expect(small).toBeGreaterThan(5e6);
    expect(large - small).toBeGreaterThan(100e6);
    // The input arrives: without it the program needs no memory.
    const read = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{if(s==='go')Buffer.alloc(150e6,1)})";
    expect(await meter.run(node(read, "go"))).toBeGreaterThan(small + 100e6);
  });

  it("reads the peak of a server that runs, and gives up on a program that never ends", async () => {
    const child = spawn(process.execPath, ["-e", "const b=Buffer.alloc(150e6,1);console.log('up');setInterval(()=>b[0],1000)"], { stdio: ["ignore", "pipe", "ignore"] });
    const peak = meter.watch(child.pid!);
    await new Promise((up) => child.stdout!.once("data", up));
    expect(await peak()).toBeGreaterThan(150e6);
    const before = await meter.worked(child.pid!);
    expect(before).toBeGreaterThan(0);
    await new Promise((later) => setTimeout(later, 400));
    expect((await meter.worked(child.pid!)) - before).toBeLessThan(200);
    child.kill();
    await expect(meter.run(node("setInterval(()=>0,1000)", "", 700))).rejects.toThrow("did not end in time");
  });
});

describe("the load client", () => {
  it("asks many kinds of answers over some connections and counts wrong ones", async () => {
    const server = createServer((q, s) => {
      if (q.url === "/chunks") {
        s.write("0\r\n\r\n");
        s.end("tail");
      } else if (q.url === "/close") s.setHeader("connection", "close").end("bye");
      else if (q.url === "/none") s.writeHead(204).end();
      else if (q.url === "/drop") q.socket.destroy();
      else s.end("x".repeat(q.url === "/big" ? 200_000 : 5));
    });
    await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
    const { port } = server.address() as { port: number };
    const ask = (paths: string[], status = 200, connections = 4): Promise<LoadResult> =>
      load({ host: "127.0.0.1", port, connections, ms: 200, timeoutMs: 5_000, shots: paths.map((path) => shot({ method: path === "/head" ? "HEAD" : "GET", path, headers: {} }, port, path === "/none" ? 204 : status)) });
    try {
      const good = await ask(["/", "/chunks", "/close", "/none", "/big", "/head"]);
      expect(good.wrong).toBe(0);
      expect(good.requests).toBeGreaterThan(20);
      expect(good.p50).toBeGreaterThan(0);
      expect(await ask(["/"], 404, 1)).toMatchObject({ wrongly: "status 200 instead of 404" });
      expect((await ask(["/drop"])).wrongly).toMatch(/connection ended|ECONNRESET/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

const PROGRAM = (busyMs: number, word = "words") => `import { readFileSync } from "node:fs";
const end = performance.now() + ${busyMs};
while (performance.now() < end);
const text = process.argv[2] === undefined ? readFileSync(0, "utf8") : process.argv.slice(2).join(" ");
console.log(text.trim().split(/\\s+/).length + " ${word}");
`;

describe("a program that runs and ends", () => {
  const config = (candidate: string): string => {
    put("app/slow.mjs", PROGRAM(700));
    put("app/quick.mjs", PROGRAM(0));
    put("app/wrong.mjs", PROGRAM(0, "Words"));
    put("app/cases.jsonl", '{"name":"args","args":["a","b","c"]}\n{"name":"input","args":[],"stdin":"a b\\n"}\n');
    return put("app/rewa.app.json", { schema: "rewa.app/1", source: { run: ["node", "slow.mjs"] }, candidate: { run: ["node", candidate] }, fresh: [], cases: "cases.jsonl" });
  };

  it("is measured with time, start, memory and size, in the terminal and for a pull request", async () => {
    config("quick.mjs");
    const io = { out: "", err: "" };
    const code = await run(["measure", "--runs", "5"], { out: (t) => (io.out += t), err: (t) => (io.err += t) }, REWA, () => "0", { commands: [measureCommand], context: { cwd: join(work, "app") } });
    expect(code).toBe(0);
    expect(io.out).toMatch(/^✓ Measured: \d+(?:\.\d)?x faster, /);
    expect(io.out).toMatch(/\n {2}Time, 2 cases +[\d.]+ s \([^)]+\) +[\d.]+ m?s \([^)]+\) +[\d.]+x faster\n/);
    expect(io.out).toContain("5 runs of each side in turn.");
    expect(io.err).toMatch(/^First the check: .*\n[^]*Measuring time, run 5 of 5 \.\.\.\nMeasuring memory \.\.\.\n/);

    const r = JSON.parse(readFileSync(join(work, "app/.rewa/last/measure.json"), "utf8")) as MeasureResult;
    expect(r).toMatchObject({ schema: "rewa.measure/1", decision: "measured", kind: "program", runs: 5, check: { decision: "passed" }, versions: { original: `Node.js ${process.version.slice(1)}` } });
    expect(r.metrics.map((m) => m.id)).toEqual(["time", "shortest", "memory", "size"]);
    expect(said(r)).toMatchObject({ time: "better", shortest: "better" });
    const page = readFileSync(join(work, "app/.rewa/last/measure.md"), "utf8");
    expect(page).toMatch(/\| Time, 2 cases \| .* \| .* \| \*\*[\d.]+x faster\*\* \|\n/);
    expect(page).toContain("The port passed `rewa app replay --config rewa.app.json` right before.");
    expect(page + io.out + JSON.stringify(r.computer)).not.toContain(process.env.COMPUTERNAME ?? process.env.HOSTNAME ?? "no name");
  });

  it("is not measured when it does not pass its check", async () => {
    const r = await measure(config("wrong.mjs"), { runs: 5 });
    expect(r).toMatchObject({ decision: "failed", exitCode: 1, metrics: [], reason: "The port does not pass its check, so it was not measured. 2 of 2 cases differ, the first one is args.", next: "Run rewa app replay --config rewa.app.json and do what it says. Then measure again." });
  });

  it("is measured with the cases that match when a few differ, and says so", async () => {
    // "b" is the slow case, and the port answers it at once and wrongly: its time must not count.
    const program = (slow: number, wrong: string) => `const w = process.argv[2]; const end = performance.now() + (w === "b" ? ${slow} : 100); while (performance.now() < end); console.log(w === "b" ? "${wrong}" : w);`;
    put("part/old.mjs", program(3_000, "b"));
    put("part/new.mjs", program(0, "B"));
    put("part/cases.jsonl", ["a", "b", "c"].map((n) => `${JSON.stringify({ name: n, args: [n] })}\n`).join(""));
    const file = put("part/rewa.app.json", { schema: "rewa.app/1", source: { run: ["node", "old.mjs"] }, candidate: { run: ["node", "new.mjs"] }, fresh: [], cases: "cases.jsonl" });
    const r = await measure(file, { runs: 5 });
    expect(r).toMatchObject({ decision: "measured", exitCode: 1, check: { decision: "failed" }, part: { reason: "1 of 3 cases differs, the first one is b.", measured: 2, of: 3 } });
    const time = r.metrics.find((m) => m.id === "time")!;
    expect(time.name).toBe("Time, 2 cases");
    expect(time.original.median).toBeLessThan(1_500);
    const text = measureText(r, { paint: (_, t) => t, saved: false });
    expect(text).toMatch(/^! Measured in part: /);
    expect(text).toContain("The port does not pass its check: 1 of 3 cases differs, the first one is b. Only 2 of 3 cases were\nmeasured, the ones that match.");
    expect(text).toContain("Next: run rewa app replay --config rewa.app.json and do what it says. Then measure again.");
    expect(measureMarkdown(r)).not.toContain("The port passed");
  });

  it("shows the last lines of a build that failed", async () => {
    config("quick.mjs");
    put("app/build.mjs", 'console.error("main.go:3:1: syntax error"); process.exit(2)');
    const file = put("app/rewa.app.build.json", { schema: "rewa.app/1", source: { run: ["node", "slow.mjs"] }, candidate: { build: ["node", "build.mjs"], run: ["node", "quick.mjs"] }, fresh: [], cases: "cases.jsonl" });
    const r = await measure(file, { runs: 5 });
    expect(r).toMatchObject({ decision: "failed", exitCode: 1, log: ["main.go:3:1: syntax error"] });
    expect(measureText(r, { paint: (_, t) => t, saved: false })).toContain("    main.go:3:1: syntax error\n");
  });

  it("names mistakes on the command line", async () => {
    const cli = async (argv: string[], cwd = work): Promise<[number, string]> => {
      let err = "";
      return [await run(["measure", ...argv], { out: () => undefined, err: (t) => (err += t) }, REWA, () => "0", { commands: [measureCommand], context: { cwd } }), err];
    };
    expect(await cli([])).toEqual([2, expect.stringContaining("there is no rewa.http.json and no rewa.app.json in this folder")]);
    expect(await cli(["--config", config("quick.mjs"), "--runs", "3"])).toEqual([2, expect.stringContaining("runs must be a number from 5 to 200")]);
    expect(await cli(["--config", put("other.json", { schema: "x/1" })])).toEqual([2, expect.stringContaining("is neither a rewa.app/1 nor a rewa.http/1 configuration")]);
  });
});

/** A server that waits `waitMs` for each answer and then works `workMs`; above `most` requests at one time it does what `then` says. */
const SERVER = (waitMs: number, workMs = 0, most = 1e9, then = "") => `import { createServer } from "node:http";
let now = 0;
createServer((q, s) => {
  s.on("close", () => now--);
  if (++now > ${most}) { ${then} }
  const answer = () => {
    for (const end = performance.now() + ${workMs}; performance.now() < end; );
    s.writeHead(200, { "content-type": "text/plain" }).end("hello");
  };
  if (${waitMs} === 0) setImmediate(answer);
  else setTimeout(answer, ${waitMs});
}).listen(process.env.PORT, "127.0.0.1");
`;

describe("a server", () => {
  const measured = (name: string, port: string, original = SERVER(0, 15)): Promise<MeasureResult> => {
    put(`${name}/server.mjs`, original);
    put(`${name}/port.mjs`, port);
    put(`${name}/requests.jsonl`, '{"name":"hello","path":"/hello"}\n{"name":"send","method":"POST","path":"/hello","json":{"a":1}}\n');
    const side = (file: string) => ({ run: ["node", file], env: { PORT: "{port}" } });
    return measure(put(`${name}/rewa.http.json`, { schema: "rewa.http/1", source: side("server.mjs"), candidate: side("port.mjs"), fresh: [], requests: "requests.jsonl" }), { runs: 5, load: { warmUp: 100, window: 400 } });
  };

  it.skipIf(SHARED_MAC)("is measured with requests per second over one and over 32 connections", async () => {
    const r = await measured("server", SERVER(0));
    expect(r).toMatchObject({ decision: "measured", kind: "server" });
    expect(r.busy).toBeLessThan(0.1);
    expect(r.metrics.map((m) => m.id).filter((id) => !id.startsWith("most"))).toEqual(["requests", "start", "memory", "size", "rate1", "half1", "rate32", "half32"]);
    expect(said(r)).toMatchObject({ requests: "better", rate1: "better", half1: "better" });
    // With 32 connections at one time a small computer is the limit for both sides.
    expect(["better", "same"]).toContain(said(r).rate32);
    expect(r.metrics.find((m) => m.id === "rate1")!.original.median).toBeLessThan(80);
  });

  it.skipIf(SHARED_MAC)("does not call a port faster by the time in which the original only waits", async () => {
    // Alone, a request waits for a timer. With 32 at one time the timers run side by side, and the work is what counts.
    const r = await measured("waits", SERVER(0), SERVER(25, 4));
    expect(said(r)).toMatchObject({ rate1: "same", half1: "same", requests: "same", rate32: "better" });
    expect(r.metrics.find((m) => m.id === "rate1")!.said).toBe("mostly waiting");
    expect(r.notes.join("\n")).toMatch(/^Over 1 connection the original waits \d\d % of the time, for example for a timer, a disk or another service\./);
    expect(measureText(r, { paint: (_, t) => t, saved: false })).toMatch(/^✓ Measured: (?:at least )?\S+x more requests per second/);
  });

  it("leaves out the requests that differ", async () => {
    const server = (slow: number, wrong: string) => `import { createServer } from "node:http";
createServer((q, s) => setTimeout(() => s.writeHead(200, { "content-type": "text/plain" }).end(q.url === "/slow" ? "${wrong}" : "hello"), q.url === "/slow" ? ${slow} : 0)).listen(process.env.PORT, "127.0.0.1");`;
    put("some/server.mjs", server(400, "slow"));
    put("some/port.mjs", server(0, "SLOW"));
    put("some/requests.jsonl", '{"name":"a","path":"/a"}\n{"name":"slow","path":"/slow"}\n{"name":"b","path":"/b"}\n');
    const side = (file: string) => ({ run: ["node", file], env: { PORT: "{port}" } });
    const r = await measure(put("some/rewa.http.json", { schema: "rewa.http/1", source: side("server.mjs"), candidate: side("port.mjs"), fresh: [], requests: "requests.jsonl" }), { runs: 5, load: { warmUp: 100, window: 300 } });
    expect(r).toMatchObject({ decision: "measured", exitCode: 1, part: { measured: 2, of: 3 } });
    const all = r.metrics.find((m) => m.id === "requests")!;
    expect(all.name).toBe("Time, 2 requests in order");
    expect(all.original.median).toBeLessThan(300);
    // The slow request is not among those of the load either: with it, one connection gets seven answers in a second.
    expect(r.metrics.find((m) => m.id === "rate1")!.original.median).toBeGreaterThan(15);
  });

  it("fails a port that is right one by one and wrong under load", async () => {
    const r = await measured("busy", SERVER(0, 0, 8, "return s.writeHead(500).end()"));
    expect(r).toMatchObject({ decision: "failed", exitCode: 1 });
    expect(r.reason).toMatch(/^The port is right when requests come one by one\. Under load \d+ answers over 32 connections were wrong \(status 500 instead of 200\), and none of the original\.$/);
  });

  it("shows the last lines of a port that stops under load", async () => {
    const r = await measured("crash", SERVER(0, 0, 8, 'console.error("two at one time"); process.exit(7);'));
    expect(r).toMatchObject({ decision: "failed", exitCode: 1, reason: "The port stopped (exit code 7) under load, with up to 32 requests at one time." });
    expect(r.log).toContain("two at one time");
  });
});
