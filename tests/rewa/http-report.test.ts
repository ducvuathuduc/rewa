// What a person reads about a difference: also one that no eye sees, such as
// the line end that Go's http.Error adds, and never a control sign of a server.
import { describe, expect, it } from "vitest";
import { Links, type Moment } from "../../src/rewa/http/changing.js";
import type { HttpCheckResult } from "../../src/rewa/http/check.js";
import { compareAnswer } from "../../src/rewa/http/compare.js";
import type { HttpRequest } from "../../src/rewa/http/config.js";
import { checkText } from "../../src/rewa/http/report.js";
import { type Group, groupDifferences } from "../../src/rewa/http/runs.js";

const m: Moment = { start: 0, at: 0 };
const ignore = { headers: [], json: [], files: [], bodies: [], extra: [] };
const request = (name = "r"): HttpRequest => ({ name, method: "GET", path: "/", headers: {}, save: {}, restart: false, session: "" });

/** The causes that a port with this body gives. */
function groups(original: string, port: string, type = "text/plain", names = ["r"]): Group[] {
  const answer = (body: string) => ({ status: 200, statusText: "", headers: [["content-type", type] as [string, string]], body: Buffer.from(body), at: 0, ms: 1 });
  const results = names.map((name, step) => ({ step, ...compareAnswer({ request: request(name), samples: [answer(original), answer(original)], moments: [m, m], port: answer(port), portMoment: m, links: new Links(), ignore }) }));
  return groupDifferences(results, names.map((name) => ({ request: request(name) })));
}

const text = (differences: Group[], more: Partial<HttpCheckResult> = {}): string =>
  checkText(
    { ...more, schema: "rewa.http-check/1", decision: "failed", exitCode: 1, config: "rewa.http.json", recorded: "", runDir: "", reportFile: "", differences, notCompared: [], changing: more.changing ?? [], ignore, hints: [], counts: { requests: 1, compared: 1, differing: 1, differingFiles: 0, extra: 0, differingExtra: 0, leftOut: 0 }, extra: 0, seed: 1, ms: 1_000 },
    { cwd: ".", paint: (_, t) => t, saved: false },
  );
/** The line about the values. */
const line = (original: string, port: string, type?: string): string => text(groups(original, port, type)).split("\n")[3]!.trim();

describe("a difference that no eye sees is spelled out", () => {
  it.each<[string, string, string, string, string?]>([
    ["a line end more", "Not found", "Not found\n", 'body   original "Not found", port "Not found\\n"   (the port sends one more line end behind the text)'],
    ["a line end less", "a\nb\n", "a\nb", "body line 3   original (empty), port (missing)   (the original sends one more line end behind the text)"],
    ["other line ends", "a\nb\n", "a\r\nb\r\n", 'body line 1   original "a", port "a\\r"   (the port ends its lines with CR LF, the original with LF alone)'],
    ["a space at the end of a line", "a\nb\n", "a\nb \n", 'body line 2   original "b", port "b "'],
    ["a hard space", '{"price":"10 EUR"}', '{"price":"10\u00a0EUR"}', 'body /price   original "10 EUR", port "10\\u00a0EUR"', "application/json"],
    ["two forms of one letter", "caf\u00e9", "cafe\u0301", 'body   original "caf\u00e9", port "cafe\\u0301"'],
    ["a byte order mark", "a,b", "\ufeffa,b", 'body   original "a,b", port "\\ufeffa,b"'],
    ["an empty line", "a\n\nb\n", "a\nc\nb\n", "body line 2   original (empty), port c"],
    ["a difference that is easy to see stays as it is", "a\tb", "a\tc", "body   original a\\tb, port a\\tc"],
  ])("%s", (_, original, port, wanted, type) => {
    expect(line(original, port, type)).toBe(wanted);
  });
});

describe("the text", () => {
  it("says where traces were left out, that a port imitates one, and how each variant did", () => {
    const shown = text(groups("a", "b"), {
      changing: [{ part: "body", place: "", kind: "a stack trace of the original", requests: ["list", "form", "read", "more"] }],
      borrowed: { request: "list", line: "at Module._compile (node:internal/modules/cjs/loader:1781:14)" },
      variants: [{ name: "read-only", how: "--read-only", requests: 6, matching: 5 }, { name: "slow", how: "DELAY=9", requests: 1, matching: 1 }],
    });
    expect(shown).toContain("! Stack traces were left out in list, form, read and 1 more: each language writes its own.\n");
    expect(shown).toContain("! The port sends a line of the original's runtime in list: at Module._compile (node:internal/modules/cjs/loader:1781:14)\n  Remove such lines from the port: no client needs an imitated stack trace.\n");
    expect(shown).toContain("Both servers were also started in these ways:\n    read-only   --read-only   5 of 6 requests match\n    slow        DELAY=9   1 request matches\n");
    expect(shown).not.toContain("compared by kind");
  });

  it("shows both values of what was seen and not compared, one line for each kind", () => {
    const shown = text(groups("a", "b"), {
      changing: [
        { part: "header etag", place: "", kind: "a version mark", seen: { original: 'W/"588-74"', port: 'W/"588-73"' }, requests: ["style", "script"] },
        { part: "status", place: "", kind: "any refusal will do", seen: { original: "500 Error: Insert failed, duplicate id, and more words of the original than one line has room for", port: "500 Error: Insert failed, duplicate id" }, requests: ["create"] },
        { part: "body", place: "/id", kind: "a UUID", requests: ["create"] },
      ],
    });
    expect(shown).toContain('Seen and not compared, because a library or the language decides it:\n    style and 1 more: header etag   original W/"588-74", port W/"588-73"   (a version mark)\n');
    expect(shown).toContain("    create: status   original 500 Error: Insert failed, duplicate id, and more words of th..., port 500 Error: Insert failed, duplicate id   (any refusal will do)\n");
    expect(shown).toContain("1 place was compared by kind and not by value, because the original changes it too.");
  });

  it("lets no control sign of a server through", () => {
    const shown = text(groups("a\u001b[2Jb\u0007", "a\u001b]0;title\u0007c"));
    expect(shown).toContain("original a\\u001b[2Jb\\u0007, port a\\u001b]0;title\\u0007c");
    expect(shown).not.toMatch(/[^\P{Cc}\n]/u);
  });

  it("shows five causes, names the others and puts equal causes together", () => {
    const wide = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`k${i}`, i]));
    const other = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`k${i}`, i + 1]));
    const shown = text(groups(JSON.stringify(wide), JSON.stringify(other), "application/json", ["one", "two"]));
    expect(shown.match(/original \d, port \d/g)).toHaveLength(5);
    expect(shown).toContain("the same in two");
    expect(shown).toContain("and 3 more, not shown:\n    one: body /k5; one: body /k6; one: body /k7");
  });
});
