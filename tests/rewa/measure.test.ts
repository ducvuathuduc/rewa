// The parts of `rewa measure` that need no run: what two series of numbers
// allow to say, how answers and system tables are read, what has to be shipped.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolveCommand } from "../../src/rewa/app/run.js";
import { spread } from "../../src/rewa/measure/app.js";
import { calm, inUse } from "../../src/rewa/measure/calm.js";
import { AnswerReader, shot } from "../../src/rewa/measure/load.js";
import { highWater, macPeak, macTree } from "../../src/rewa/measure/memory.js";
import { commandLine } from "../../src/rewa/measure/memory-windows.js";
import type { MeasureResult } from "../../src/rewa/measure/measure.js";
import { type Bound, disturbed, metric } from "../../src/rewa/measure/metric.js";
import { measureMarkdown, measureText } from "../../src/rewa/measure/report.js";
import { nodePackages, programName, shipment, versionOf } from "../../src/rewa/measure/ship.js";
import { exact, quantile, series, value, verdict, withSpread } from "../../src/rewa/measure/stats.js";
import { removeTemp } from "../../src/temp.js";

describe("what the numbers allow to say", () => {
  const slow = [100, 101, 102, 103, 104];
  it.each<[string, number[], number[], "time" | "memory" | "rate", string]>([
    ["a clear gap", slow, [50, 51, 52, 50, 49], "time", "2.0x faster"],
    ["a clear gap the other way", [50, 51, 52, 50, 49], slow, "time", "2.0x slower"],
    ["spreads that touch", slow, [104, 105, 106, 107, 108], "time", "no clear difference"],
    ["one spread inside the other", slow, [90, 102, 102, 102, 130], "time", "no clear difference"],
    ["a small gap that is clear", [100, 100.1, 100.2, 100.3, 100.4], [105, 105.1, 105.2, 105.3, 105.4], "time", "1.05x slower"],
    ["more requests per second", [1000, 1010, 1020, 990, 1005], [4000, 4100, 4200, 3900, 4000], "rate", "4.0x more"],
    ["less memory", [80, 80, 81, 82, 83], [8, 8, 8, 8, 8], "memory", "10x less"],
  ])("%s", (_, original, port, sort, said) => {
    expect(verdict(series(original), series(port), sort).said).toBe(said);
  });

  it("takes the middle value, and from ten runs on leaves out the lowest and the highest", () => {
    expect(series([3, 1, 2])).toEqual({ median: 2, low: 1, high: 3, runs: 3 });
    expect(series([1, 2, 3, 4])).toMatchObject({ median: 2.5 });
    expect(series([500, 2, 3, 4, 5, 6, 7, 8, 9, 1])).toEqual({ median: 5.5, low: 2, high: 9, runs: 10 });
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(quantile(Array.from({ length: 200 }, (_, i) => i + 1), 0.99)).toBe(198);
  });

  it("writes numbers with three digits and a unit", () => {
    expect([value(0.0284, "ms"), value(4.813, "ms"), value(61.24, "ms"), value(1234, "ms"), value(92_430_000, "bytes"), value(35_176, "per second"), value(0, "ms")]).toEqual(["28.4 µs", "4.81 ms", "61.2 ms", "1.23 s", "92.4 MB", "35,200", "0 µs"]);
    expect(withSpread(series([59, 60, 61, 62, 66]), "ms")).toBe("61.0 ms (59.0-66.0)");
    expect(withSpread(series([950, 980, 990, 1010, 1100]), "ms")).toBe("990 ms (950 ms to 1.10 s)");
    expect(withSpread(exact(8_100_000), "bytes")).toBe("8.10 MB");
  });

  it("uses a number that is only a bound where it leaves the statement true", () => {
    const said = (original: number, port: number, bound: Bound, id: "rate32" | "half32" | "size" = "rate32"): string => metric(id, { source: exact(original), candidate: exact(port) }, { bound }).said;
    // The port could do still more than 400: "at least 4 times" holds. The original could do more than 100: nobody knows.
    expect(said(100, 400, { sides: ["candidate"], true: "higher" })).toBe("at least 4.0x more");
    expect(said(100, 400, { sides: ["source"], true: "higher" })).toBe("not clear");
    expect(said(100, 400, { sides: ["source", "candidate"], true: "higher" })).toBe("not clear");
    expect(said(400, 100, { sides: ["candidate"], true: "lower" }, "half32")).toBe("at least 4.0x faster");
    expect(said(40, 10, { sides: ["source"], true: "higher" }, "size")).toBe("at least 4.0x smaller");
    expect(said(100, 400, { sides: [], true: "higher" })).toBe("4.0x more");
  });

  it("chooses cases evenly, with the first and the last", () => {
    expect(spread([1, 2, 3], 20)).toEqual([1, 2, 3]);
    const some = spread(Array.from({ length: 134 }, (_, i) => i), 20);
    expect([some.length, new Set(some).size, some[0], some.at(-1)]).toEqual([20, 20, 0, 133]);
  });
});

describe("other programs on the computer", () => {
  /** Waits before `n` runs; the processors are used as `loads` says, one value per look, the last one from then on. */
  const waits = async (loads: number[], n: number, patience = 20): Promise<{ busy: number; looks: number; said: string[] }> => {
    const said: string[] = [];
    let looks = 0;
    const c = calm((l) => said.push(l), { look: () => Promise.resolve(loads[Math.min(looks++, loads.length - 1)]!), pause: 1, patience });
    for (let i = 0; i < n; i++) await c.before();
    return { busy: c.busy(), looks, said };
  };

  it("are waited for when they use most of the processors, and only for a while", async () => {
    expect(await waits([0.1], 4)).toEqual({ busy: 0.1, looks: 4, said: [] });
    expect(await waits([0.9, 0.8, 0.2], 3)).toEqual({ busy: 0.2, looks: 5, said: ["Other programs use most of the processors, waiting for a calmer moment ..."] });
    const never = await waits([0.95], 5);
    expect(never).toMatchObject({ busy: 0.95, looks: 25 });
    expect(never.said).toHaveLength(1);
  });

  it("are counted once more when the system gives a senseless number", async () => {
    const counts = [{ idle: 0, all: 0 }, { idle: 900, all: 100 }, { idle: 1_000, all: 1_000 }, { idle: 1_400, all: 2_000 }];
    expect(await inUse(() => counts.shift()!)).toBeCloseTo(0.6);
    expect(await inUse(() => ({ idle: 5, all: 5 }))).toBe(0);
  });

  const result = (busy: number): MeasureResult => {
    const pair = (a: number, b: number) => ({ source: series([a, a, a, a, a]), candidate: series([b, b, b, b, b]) });
    const metrics = [metric("start", pair(80, 20)), metric("memory", pair(80e6, 8e6)), metric("rate1", pair(100, 400))];
    return {
      schema: "rewa.measure/1", decision: "measured", exitCode: 0, kind: "server", config: "", createdAt: "2026-01-01T00:00:00.000Z", rewa: "0", check: { command: "rewa http check", decision: "passed" }, runs: 5,
      computer: { processor: "P", threads: 4, memory: 2 ** 33, system: "S" }, busy, versions: { original: "A", port: "B" }, shipped: {}, metrics: busy > 0.5 ? metrics.map(disturbed) : metrics, notes: [], ms: 1_000,
    };
  };
  const text = (busy: number): string => measureText(result(busy), { paint: (_, t) => t, saved: false });

  it("take every word about speed out of the result, and none about memory", () => {
    expect(text(0.03)).toMatch(/^✓ Measured: 4\.0x more requests per second, starts 4\.0x faster, 10x less memory {3}1 s\n/);
    expect(text(0.03)).toContain("Computer: P, 4 threads, 8 GB memory, S. Other programs used 3 % of the processors.");
    const busy = text(0.97);
    expect(busy).toMatch(/^! Measured in part: 10x less memory {3}1 s\n\nOther programs used 97 % of the processors, so the times and the requests per second say nothing\nabout the port\. Close those programs, then run the same command again\.\n/);
    expect(busy).toMatch(/Start to first answer .* not clear\n/);
    expect(busy).toMatch(/Requests\/s, 1 connection .* not clear\n/);
    expect(busy + measureMarkdown(result(0.97))).not.toMatch(/faster|requests per second,/);
  });
});

describe("the load client reads answers", () => {
  const read = (parts: (string | Buffer)[], bare = false): { done: boolean[]; status: number; closes: boolean } => {
    const r = new AnswerReader();
    r.next(bare);
    const done = parts.map((p) => r.push(Buffer.from(p as string)));
    return { done, status: r.status, closes: r.closes };
  };
  const ok = "HTTP/1.1 200 OK\r\n";
  it.each<[string, string[], boolean, object]>([
    ["with a length", [`${ok}Content-Length: 5\r\n\r\nhello`], false, { done: [true], status: 200, closes: false }],
    ["in small pieces", [ok, "content-length: 5\r\n", "\r\nhe", "llo"], false, { done: [false, false, false, true] }],
    ["without a body", ["HTTP/1.1 204 No Content\r\n\r\n"], false, { done: [true], status: 204 }],
    ["to HEAD", [`${ok}Content-Length: 5\r\n\r\n`], true, { done: [true] }],
    ["in chunks, one of which looks like the end", [`${ok}Transfer-Encoding: chunked\r\n\r\n5\r\n0\r\n\r\n\r\n`, "3\r\nabc\r\n0\r\n\r\n"], false, { done: [false, true] }],
    ["in chunks with a trailer", [`${ok}Transfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\nX-Sum: 1\r\n`, "\r\n"], false, { done: [false, true] }],
    ["that end with the connection", [`${ok}\r\nsome text`], false, { done: [false], closes: true }],
    ["of an old server", ["HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\nok"], false, { done: [true], closes: true }],
    ["of an old server that keeps the connection", ["HTTP/1.0 200 OK\r\nConnection: Keep-Alive\r\nContent-Length: 2\r\n\r\nok"], false, { done: [true], closes: false }],
    ["after a 100", ["HTTP/1.1 100 Continue\r\n\r\n", `${ok}Content-Length: 0\r\n\r\n`], false, { done: [false, true], status: 200 }],
  ])("%s", (_, parts, bare, expected) => {
    expect(read(parts, bare)).toMatchObject(expected);
  });

  it("refuses what is not HTTP, and writes a request as recorded", () => {
    expect(() => read(["SSH-2.0-x\r\n\r\n"])).toThrow("not valid HTTP");
    const s = shot({ method: "GET", path: "/a?b=1", headers: { authorization: "Bearer x" } }, 3000, 200);
    expect(s.bytes.toString()).toBe("GET /a?b=1 HTTP/1.1\r\nhost: localhost:3000\r\naccept: */*\r\nconnection: keep-alive\r\nauthorization: Bearer x\r\n\r\n");
  });
});

describe("memory as each system tells it", () => {
  it("reads the tables of Linux and macOS", () => {
    expect(highWater("Name:\tnode\nVmPeak:\t  900000 kB\nVmHWM:\t   48128 kB\nVmRSS:\t   40000 kB\n")).toBe(48_128 * 1024);
    expect(highWater("Name:\tgone\nState:\tZ (zombie)\n")).toBe(0);
    const table = "    1     0   9000\n  200     1  1000\n  201   200  2000\n  202   201  4000\n  300     1  8000\n";
    expect(macTree(table, 200)).toBe(7_000 * 1024);
    expect(macPeak("        0.05 real         0.03 user         0.01 sys\n            47136768  maximum resident set size\n                   0  average shared memory size\n")).toBe(47_136_768);
  });

  it("writes a Windows command line that programs read back unchanged", () => {
    expect(commandLine(["a", "", "b c", 'say "hi"', "c:\\x y\\", 'd\\"e'])).toBe('a "" "b c" "say \\"hi\\"" "c:\\x y\\\\" "d\\\\\\"e"');
  });
});

describe("what has to be shipped", () => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-measure-"));
  afterAll(() => removeTemp(dir));
  const put = (path: string, text: string): string => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  put("package.json", JSON.stringify({ dependencies: { web: "1" }, devDependencies: { tool: "1" } }));
  put("server.mjs", "x".repeat(100));
  put("lib/a.mjs", "x".repeat(50));
  put("tests/a.test.mjs", "x".repeat(9_000));
  put("data/posts.json", "x".repeat(9_000));
  put("node_modules/web/package.json", JSON.stringify({ dependencies: { deep: "1" } }));
  put("node_modules/web/index.js", "x".repeat(1_000));
  put("node_modules/web/node_modules/deep/package.json", "{}");
  put("node_modules/web/node_modules/deep/index.js", "x".repeat(2_000));
  put("node_modules/tool/package.json", "{}");
  put("node_modules/tool/index.js", "x".repeat(9_000));
  const port = put("port/server", "x".repeat(700));
  const side = (run: string[], build?: string[]) => ({ dir, run, cmd: resolveCommand(dir, run, "run"), ...(build === undefined ? {} : { build }) });

  it("counts a Node program with its packages and Node.js, without tools, tests, data and the port", async () => {
    expect(nodePackages(dir).map((p) => p.replaceAll("\\", "/").split("/node_modules/").pop())).toEqual(["web", "deep"]);
    const s = await shipment(side(["node", "server.mjs"]), [join(dir, "data"), join(dir, "port")]);
    expect(s.parts.map((p) => p.what)).toEqual(["its own files", "packages", "Node.js"]);
    expect(s.parts[0]!.bytes).toBeGreaterThanOrEqual(150);
    expect(s.parts[0]!.bytes).toBeLessThan(400);
    expect(s.parts[1]!.bytes).toBe(1_000 + 2_000 + JSON.stringify({ dependencies: { deep: "1" } }).length + 2);
    expect(s.parts[2]!.bytes).toBeGreaterThan(20_000_000);
    expect(s.missing).toBeUndefined();
  });

  it("counts a program of its own as one file, and starts no unknown program to ask for its version", async () => {
    expect(await shipment(side(["./port/server"]), [])).toEqual({ bytes: 700, parts: [{ what: "the program", bytes: 700 }] });
    expect(port).toContain("server");
    expect(await versionOf(side(["./port/server"]))).toBe("the program port/server");
    expect(await versionOf(side(["node", "server.mjs"]))).toBe(`Node.js ${process.version.slice(1)}`);
    expect([programName("/usr/bin/python3.12"), programName("C:\\Go\\bin\\go.exe"), programName("server")]).toEqual(["python", process.platform === "win32" ? "go" : "c:\\go\\bin\\go", "server"]);
  });
});
