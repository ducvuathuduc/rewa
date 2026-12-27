// What the final report says about the check of each finished program: extra cases and requests, and what was seen and not compared.

import { describe, expect, it } from "vitest";
import { aboutApp, aboutHttp } from "../../src/rewrite/program-notes.js";

const extra = { asked: 37, compared: 34, differing: 0, leftOut: ["a+1", "a+2", "b+1"], more: 0, words: [], bytes: [], kinds: {}, cases: [] };
const app = { config: "/x/rewa.app.json", total: 2, cases: [{ name: "a", status: "passed" as const, differences: [], ms: 1 }, { name: "b", status: "passed" as const, differences: [], ms: 1 }], failed: 0 };

describe("the check of a finished command", () => {
  it("tells how many extra cases REWA made, and how many did not count", () => {
    const a = aboutApp({ ...app, extra });
    expect(a.extra).toEqual({ made: 37, notCounted: 3, differing: 0 });
    expect(a.notes).toEqual(["2 recorded cases compared, and 37 extra ones that REWA made from them. 3 of these did not count: the original did not end, printed too much, or changed its answer."]);
    const one = aboutApp({ ...app, total: 1, extra: { ...extra, asked: 1, leftOut: ["a+1"] } });
    expect(one.notes).toEqual(["1 recorded case compared, and 1 extra one that REWA made from it. It did not count: the original did not end, printed too much, or changed its answer."]);
  });

  it("says why there are none", () => {
    expect(aboutApp({ ...app, failed: 2 })).toEqual({ notes: ["2 recorded cases compared. REWA tries extra ones when most of these match."] });
    expect(aboutApp({ ...app, extra: { ...extra, asked: 0, leftOut: [] } }).notes).toEqual(["2 recorded cases compared. REWA found no extra ones to make from them."]);
    // A build that failed compared nothing, and says so itself.
    expect(aboutApp({ ...app, cases: [] })).toEqual({ notes: [] });
  });

  it("names what it saw and did not compare, and a copied line of the original's runtime first", () => {
    const { notes } = aboutApp({ ...app, extra: { ...extra, words: ["a+4", "a+5"], bytes: ["b+9"] }, traced: ["b"], borrowed: { case: "b", line: "at main (/x/cli.js:1:2)" }, ignore: { extra: ["an empty value"] } });
    expect(notes.slice(1)).toEqual([
      "Warning: in b the port prints a line of the original's runtime: at main (/x/cli.js:1:2). Remove such lines: no user needs an imitated stack trace.",
      "Not compared in 2 extra cases: the words of an error. They count when a recorded case has that error.",
      "Not compared in 1 extra case: the sign for a byte that is no text. Each language writes its own.",
      "Not compared in b: the stack trace. The error and its message were compared.",
      "Left out by rewa.app.json: extra cases with an empty value.",
    ]);
  });
});

describe("the check of a finished service", () => {
  const http = { config: "/x/rewa.http.json", decision: "passed" as const, counts: { requests: 5, compared: 5, differing: 0, differingFiles: 0, extra: 60, differingExtra: 0, leftOut: 2 }, changing: [], notCompared: [], ignore: { headers: [], json: [], files: [], bodies: [], extra: [] } };

  it("tells how many extra requests REWA made, and how many did not count", () => {
    expect(aboutHttp(http)).toEqual({ extra: { made: 62, notCounted: 2, differing: 0 }, notes: ["5 recorded requests compared, and 62 extra ones that REWA made from them. 2 of these did not count: the original has no steady answer to them."] });
    const none = { ...http.counts, extra: 0, leftOut: 0 };
    expect(aboutHttp({ ...http, counts: none }).notes).toEqual(["5 recorded requests compared. REWA found no extra ones to make from them."]);
    expect(aboutHttp({ ...http, decision: "failed", counts: { ...none, differing: 4 } }).notes).toEqual(["5 recorded requests compared. REWA tries extra ones when most of these match."]);
  });

  it("names what it saw and did not compare, with both values, and a copied line of the original's runtime first", () => {
    const { notes } = aboutHttp({
      ...http, calls: 2, borrowed: { request: "broken", line: "at next (/x/server.js:9:1)" },
      changing: [
        { part: "body", place: "/error", kind: "a message of the original's own language", seen: { original: "Unexpected token\nx", port: "expected value" }, requests: ["bad", "bad+1", "worse"] },
        { part: "body", place: "/stack", kind: "a stack trace of the original", requests: ["broken"] },
        { part: "header date", place: "", kind: "a time", requests: ["home", "list"] },
        { part: "body", place: "/id", kind: "a new id", requests: ["add"] },
      ],
      notCompared: [{ request: "feed", what: "it did not end within 10 s" }],
      ignore: { headers: ["x-powered-by"], json: ["/took"], files: ["log.txt"], bodies: ["chart"], extra: ["another method"] },
    });
    expect(notes.slice(1)).toEqual([
      "Warning: in broken the port sends a line of the original's runtime: at next (/x/server.js:9:1). Remove such lines: no client needs an imitated stack trace.",
      "Seen and not compared in bad and 2 more: body /error: original Unexpected token x, port expected value (a message of the original's own language)",
      "Not compared in feed: it did not end within 10 s",
      "Not compared in broken: the stack trace. The error and its message were compared.",
      "Compared by kind and not by value, because the original changes them too: header date, body /id",
      "The calls to other services were compared for the recorded requests only.",
      "Left out by rewa.http.json: the header x-powered-by, /took in JSON, the file log.txt, the body of chart, extra requests with another method.",
    ]);
  });

  it("says nothing for a check that compared nothing", () => {
    expect(aboutHttp({ ...http, counts: { ...http.counts, compared: 0, extra: 0, leftOut: 0 } })).toEqual({ notes: [] });
    expect(aboutHttp({})).toEqual({ notes: [] });
  });
});
