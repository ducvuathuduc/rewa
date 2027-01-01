// The `rewa http` commands: what they print, their exit codes and the files
// they leave, with the port in Go.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REWA } from "../../src/product.js";
import { removeTemp } from "../../src/temp.js";
import { run } from "../../src/toolkit-cli.js";
import { HTTP_COMMANDS } from "../../src/toolkit-cli/commands/http.js";
import { findGo, requireToolchain } from "../helpers/toolchains.js";

const FIXTURE = join(__dirname, "../fixtures/http/posts");
let work: string;
let dir: string;
let go: string;

/** The configuration of the fixture; `bug` is the mistake of the port. */
const config = (bug = "", more: object = {}): object => ({
  schema: "rewa.http/1",
  source: { run: ["node", "server.mjs"], env: { PORT: "{port}" } },
  candidate: { run: ["./goport/server"], env: { PORT: "{port}", BUG: bug }, build: [go, "build", "-C", "goport", "-o", "server"] },
  fresh: ["data"],
  requests: "requests.jsonl",
  ...more,
});
const write = (c: object): void => writeFileSync(join(dir, "rewa.http.json"), JSON.stringify(c));

/** Runs one command in `cwd` and keeps what it prints. */
async function cli(argv: string[], cwd = dir): Promise<{ code: number; out: string; err: string }> {
  const said = { out: "", err: "" };
  const code = await run(argv, { out: (t) => (said.out += t), err: (t) => (said.err += t) }, REWA, () => "0", { commands: HTTP_COMMANDS, context: { cwd } });
  return { code, ...said };
}

requireToolchain(() => {
  go = findGo();
});
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-cli-"));
  dir = join(work, "posts");
  cpSync(FIXTURE, dir, { recursive: true });
});
afterAll(() => removeTemp(work));

describe("rewa http record and check", () => {
  it("records, builds the port and passes", async () => {
    write(config());
    const recorded = await cli(["http", "record"]);
    expect(recorded.code).toBe(0);
    expect(recorded.err).toBe("Asking the original 13 requests, run 1 of 2 ...\nAsking the original 13 requests, run 2 of 2 ...\n");
    expect(recorded.out).toContain("✓ Recorded 13 requests   answers: 8 with 200, 1 with 201, 1 with 204, 1 with 301, 1 with 404, 1 with 422");
    expect(recorded.out).toContain("Next: rewa http check --config rewa.http.json\nRecord: .rewa/http-record/record.json\n");

    const check = () => cli(["http", "check", "--config", join(dir, "rewa.http.json"), "--extra", "40", "--seed", "3"]);
    let checked = await check();
    // Two requests that the port answered within one millisecond can read the same clock value on a loaded runner. That is the timing of the machine, so ask once more; a port that always repeats it fails the second time too.
    if (/the original sends a new time here, the port repeats the one of/.test(checked.out)) checked = await check();
    expect(checked.out).toMatch(/^✓ PASSED {3}13 requests and \d+ extra requests match {3}\d+\.\d s\n/);
    expect(checked.code).toBe(0);
    expect(checked.err.split("\n").slice(0, 2)).toEqual(["Building the port ...", "Asking the port ..."]);
    const receipt = /Receipt: (\S+)/.exec(checked.out)![1]!;
    expect(receipt).toMatch(/^\.rewa\/runs\/http-[\w-]+\/receipt\.json$/);

    const verified = await cli(["http", "verify", "--receipt", join(dir, receipt)]);
    expect(verified).toMatchObject({ code: 0, out: "✓ PASSED\n\nEvery digest matches, and the port gave the same answers again.\n" });
  });

  it("prints a difference with the request, both values and the next step", async () => {
    write(config("title"));
    const { code, out } = await cli(["http", "check", "--extra", "0"]);
    expect(code).toBe(1);
    expect(out.replace(/\d+\.\d s/, "1.0 s")).toBe(`✗ 7 of 13 requests differ   1.0 s

✗ list   GET /posts
    body /0/title   original "First post", port "FIRST POST"
    the same in filter, create, read, change, after restart and 1 more

8 places were compared by kind and not by value, because the original changes them too.

Next: fix this in the port, then run the same command again.
Everything: .rewa/last/http.json
`);
    const last = JSON.parse(readFileSync(join(dir, ".rewa/last/http.json"), "utf8"));
    expect(last).toMatchObject({ schema: "rewa.http-check/1", decision: "failed", differences: [{ part: "body", place: "/0/title", requests: expect.arrayContaining(["list", "create"]) }] });
  });

  it.each([
    ["status", "unknown", "status"],
    ["number", "list", "/0/id"],
    ["null", "list", "/1/tags"],
    ["lost", "after restart", "status"],
  ])("finds the mistake %s of a port in Go", async (bug, request, place) => {
    write(config(bug));
    const { code, out } = await cli(["http", "check", "--extra", "0", "--json"]);
    const r = JSON.parse(out);
    expect(code).toBe(1);
    expect(r).toMatchObject({ decision: "failed", exitCode: 1 });
    expect(r.differences.map((d: { requests: string[]; part: string; place: string }) => [d.requests[0], d.place || d.part])).toContainEqual([request, place]);
  });

  it("leaves out what the configuration names, and says so", async () => {
    write(config("title", { ignore: { json: ["/title", "/*/title"], files: ["data"] } }));
    const { code, out } = await cli(["http", "check", "--extra", "0"]);
    expect(code).toBe(0);
    expect(out).toContain("! Not compared, as rewa.http.json says: /title, /*/title in JSON; the files data\n");
  });

  it("shows what the compiler says when the port does not build", async () => {
    write(config());
    const main = join(dir, "goport/main.go");
    const before = readFileSync(main, "utf8");
    writeFileSync(main, before.replace("func main() {", "func main() {\n\tundefinedName()"));
    try {
      const { code, out } = await cli(["http", "check"]);
      expect(code).toBe(1);
      expect(out).toContain("✗ The port does not build, so nothing was compared");
      expect(out).toMatch(/main\.go:\d+:\d+: undefined: undefinedName/);
      expect(out).toContain("Next: fix what the build says, then run the same command again.");
    } finally {
      writeFileSync(main, before);
    }
  });
});

describe("rewa http import", () => {
  it("says what to do with the new file: with no configuration, with one that names it, and with one that names another", async () => {
    const at = join(work, "import");
    mkdirSync(at);
    writeFileSync(join(at, "openapi.json"), JSON.stringify({ openapi: "3.0.0", paths: { "/posts": { get: { responses: {} } } } }));
    const made = async (out: string): Promise<string> => (await cli(["http", "import", "--openapi", join(at, "openapi.json"), "--out", join(at, out)], at)).out;
    expect(await made("a.jsonl")).toMatch(/^✓ Wrote 1 request to a\.jsonl\n\nNext: write rewa\.http\.json next to it and run rewa http record\. An example:\n {2}\{.*"requests":"a\.jsonl"\}\n$/);
    writeFileSync(join(at, "rewa.http.json"), JSON.stringify({ ...config(), fresh: [], requests: "b.jsonl" }));
    expect(await made("b.jsonl")).toContain("\nNext: rewa http record --config rewa.http.json shows what the original answers.\n");
    expect(await made("c.jsonl")).toContain('\nNext: write "requests": "c.jsonl" in rewa.http.json. Then rewa http record --config rewa.http.json shows what the original answers.\n');
  });
});

describe("mistakes on the command line", () => {
  it("exits 2 with an example when there is no configuration", async () => {
    const { code, err } = await cli(["http", "check"], work);
    expect(code).toBe(2);
    expect(err).toContain("there is no rewa.http.json in this folder. Write one, for example:");
    expect(err).toContain('"schema":"rewa.http/1"');
  });

  it("exits 2 for a wrong number, a wrong file and a wrong configuration", async () => {
    write(config());
    expect(await cli(["http", "check", "--extra", "-1"])).toMatchObject({ code: 2 });
    expect(await cli(["http", "check", "--config", "none.json"])).toMatchObject({ code: 2 });
    write({ ...config(), fresh: ["none"] });
    const { code, err } = await cli(["http", "record"]);
    expect(code).toBe(2);
    expect(err).toContain("fresh[0]: none does not exist");
  });

  it("exits 4 for a receipt that is none", async () => {
    writeFileSync(join(work, "receipt.json"), "{}");
    const { code, out } = await cli(["http", "verify", "--receipt", join(work, "receipt.json")]);
    expect(code).toBe(4);
    expect(out).toContain("✗ NOT VALID");
  });

  it("exits 3 when nothing answers at the address to capture", async () => {
    const { code, err } = await cli(["http", "capture", "--to", "http://127.0.0.1:1", "--listen", "0", "--out", join(work, "none.jsonl")]);
    expect(code).toBe(3);
    expect(err).toContain("nothing answers at http://127.0.0.1:1. Start the original there first");
    expect(existsSync(join(work, "none.jsonl"))).toBe(false);
  });
});
