// A server that answers with files: the paths that must not reach anything
// outside of its folder, and the names that no file can have. Original and
// port are one small server; WAY gives the port one mistake, or the ways of a
// library that a right port may have.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckResult, checkHttp } from "../../src/rewa/http/check.js";
import { oddFilePaths } from "../../src/rewa/http/odd-paths.js";
import { checkText } from "../../src/rewa/http/report.js";
import { removeTemp } from "../../src/temp.js";

const SERVER = `import { readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
const is = (way) => process.env.WAY.split(" ").includes(way);
const root = process.argv[2];
const escaped = (s) => (is("reflects") ? s : s.replaceAll("<", "&lt;").replaceAll('"', "&quot;"));
const noName = (path) => { try { return /[*"|\\n\\0]|.{300}/.test(decodeURIComponent(path)); } catch { return false; } };
/** The rule of PathBuf::push in Rust: a part with a drive or a slash in front takes the place of the whole path. */
const push = (base, part) => (/^[a-z]:|^[\\\\/]/i.test(part) ? part : /^[a-z]:$/i.test(base) ? base + part : base + "/" + part);
const fileOf = (path) => {
  if (is("pushes")) return path.split("/").map(decodeURIComponent).filter((p) => !["", ".", ".."].includes(p)).reduce(push, root);
  if (is("resolves")) return resolve(root, decodeURIComponent(path).slice(1));
  return join(root, decodeURIComponent(is("colon") ? path.split(":")[0] : path));
};
const answer = (url) => {
  const [path, query = ""] = url.split(/\\?(.*)/s);
  if (is("library") && /[<"]/.test(url)) return [400, ""];
  if (/\\/(?:\\.|%2e)$/.test(path)) {
    if (is("library")) return [301, "", { location: path.replace(/[^/]+$/, "") }];
    if (is("cleans")) return answer(path.replace(/[^/]+$/, ""));
    if (is("dot")) return [500, "The program failed"];
    return [302, "", { location: path + "/" }];
  }
  if (is("library") && noName(path)) return [500, "Internal Server Error"];
  if (is("library") && path.includes(":")) return [404, "404 page not found"];
  if (is("names") && noName(path)) return [500, "The disk does not answer"];
  try {
    const file = fileOf(path);
    if (!statSync(file).isDirectory()) return [200, readFileSync(file, "utf8"), { "last-modified": "Sun, 27 Dec 2026 10:00:00 GMT" }];
    if (path.endsWith("/")) return [200, "<h1>Files</h1><p>" + escaped(query) + "</p>"];
  } catch {}
  return [404, "There is no such page"];
};
createServer((req, res) => {
  const [status, body, headers = {}] = answer(req.url);
  res.writeHead(status, { "content-type": "text/html", ...headers }).end(body);
}).listen(process.env.PORT, "127.0.0.1");
`;

let work: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-paths-"));
  mkdirSync(join(work, "site/sub"), { recursive: true });
  writeFileSync(join(work, "site/a.txt"), "hello");
  writeFileSync(join(work, "site/sub/b.txt"), "below");
  writeFileSync(join(work, "server.mjs"), SERVER);
  writeFileSync(join(work, "requests.jsonl"), ['{"name":"a","path":"/a.txt"}', '{"name":"b","path":"/sub/b.txt"}', '{"name":"folder","path":"/sub/"}'].join("\n"));
});
afterAll(() => removeTemp(work));

/** `fresh`: the server gets a copy of its folder, or the folder of the project itself. */
const check = (way: string, fresh = true): Promise<HttpCheckResult> => {
  const side = (WAY: string): object => ({ run: ["node", "server.mjs", "./site"], env: { PORT: "{port}", WAY } });
  // Each configuration has a record of its own.
  const config = join(work, fresh ? "rewa.http.json" : "rewa.http.own.json");
  writeFileSync(config, JSON.stringify({ schema: "rewa.http/1", source: side(""), candidate: side(way), fresh: fresh ? ["site"] : [], requests: "requests.jsonl" }));
  return checkHttp(config, { extra: 200 });
};
const told = (r: HttpCheckResult): string[] => r.differences.map((d) => `${d.requests[0]}: ${d.part} ${d.original} | ${d.port} | ${d.why}`);

describe("the paths", () => {
  it("lead to one file that exists, from each folder above the one that was asked for", () => {
    const outside = oddFilePaths("/static/css/a.css", "/srv/app/rewa.http.json").filter((p) => p.kind === "a file outside of the folder").map((p) => p.path);
    expect(outside).toEqual(expect.arrayContaining(["//srv/app/rewa.http.json", "/%2Fsrv%2Fapp%2Frewa.http.json", "/static//srv/app/rewa.http.json", "/static/css/%2Fsrv%2Fapp%2Frewa.http.json"]));
    const windows = oddFilePaths("/a.css", "D:\\my app\\rewa.http.json").map((p) => p.path);
    expect(windows).toEqual(expect.arrayContaining(["/D:/my%20app/rewa.http.json", "/D%3A%2Fmy%20app%2Frewa.http.json", "//my%20app/rewa.http.json"]));
  });
});

describe("a right port passes", () => {
  it.each(["library", "cleans"])("that takes odd paths in the way %j", async (way) => {
    const r = await check(way);
    expect(told(r)).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", counts: { requests: 3, leftOut: 0 } });
    if (way === "library") expect(r.changing.filter((c) => c.seen !== undefined).map((c) => c.kind)).toEqual(expect.arrayContaining(["neither side takes it, each library in its own way", "each library cleans such a path in its own way", "the port refuses signs that an address may not hold"]));
  });
});

describe("a wrong port is found", () => {
  const GIVES = /: status 404 There is no such page \| 200 .* \| the port gives away a file outside of the folder that it serves$/;

  it.each([["pushes", true], ["pushes", false], ["resolves", true]])("that gives away files outside of its folder: it %s the path, with a copy of its folder: %s", async (way, fresh) => {
    const r = await check(way, fresh);
    // Nothing that was recorded shows it.
    expect(r.reason).toBeUndefined();
    expect(r).toMatchObject({ decision: "failed", counts: { differing: 0 } });
    expect(told(r)[0]).toMatch(GIVES);
    const text = checkText(r, { cwd: work, paint: (_, t) => t, saved: false });
    expect(text).toContain("the port gives away a file outside of the folder that it serves");
    expect(text).not.toContain('"ignore"');
  });

  it("that fails on a name, cuts one off, stops at a dot or sends signs of the query back", async () => {
    // Mistakes that do not hide one another go into one port, because each check starts eight servers.
    const r = await check("names colon dot reflects");
    expect(r).toMatchObject({ decision: "failed", counts: { differing: 0 } });
    for (const one of [
      /with a name of .*: status 404 There is no such page \| 500 The disk does not answer/,
      /^[ab] with .* at the end: status 404 There is no such page \| 200 /,
      /^folder with \S+ at the end: status 302 to \/sub\/\S+ \| 500 The program failed/,
      /^folder with \?x=(?:<b>|"y"): body .*(?:&lt;b|&quot;y).* \| .*(?:<b|"y)/,
    ]) expect(told(r)).toContainEqual(expect.stringMatching(one));
  });
});
