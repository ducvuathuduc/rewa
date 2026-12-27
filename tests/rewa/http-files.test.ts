// What the requests left on the disk: JSON by structure, databases by their
// rows, and files whose name or content changes by itself.

import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Tree } from "../../src/rewa/app/snapshot.js";
import { sha256Hex } from "../../src/rewa/canonical.js";
import { Links } from "../../src/rewa/http/changing.js";
import type { Result } from "../../src/rewa/http/compare.js";
import { compareFiles } from "../../src/rewa/http/files.js";
import { removeTemp } from "../../src/temp.js";

type Files = Record<string, string | Buffer>;
const NOTHING = { headers: [], json: [], files: [], bodies: [], extra: [] };
/** Two runs of the original and one of the port, a minute apart. */
const moment = (n: number) => ({ start: Date.UTC(2026, 11, 27, 10, n), at: Date.UTC(2026, 11, 27, 10, n) + 200 });

const tree = (files: Files, keep = Infinity): Tree =>
  new Map(Object.entries(files).map(([path, content]) => {
    const bytes = Buffer.from(content as string);
    return [path, { sha256: sha256Hex(bytes), size: bytes.length, ...(bytes.length > keep ? {} : { bytes }) }];
  }));

const compare = (original: (n: number) => Files, port: Files, { keep = Infinity, ignore = [] as string[] } = {}): Result =>
  compareFiles({ samples: [0, 1].map((n) => tree(original(n), keep)), moments: [moment(0), moment(1)], port: tree(port, keep), portMoment: moment(2), links: new Links(), ignore: { ...NOTHING, files: ignore }, session: "" });
const found = (r: Result): string[] => r.differences.map((d) => `${d.part} ${d.place}`.trim());

describe("files", () => {
  it("are equal when only their layout differs", () => {
    const r = compare(() => ({ "data/posts.json": '[{"id":1,"title":"a"}]', "data/log.jsonl": '{"a":1,"b":2}\n{"a":2,"b":3}\n', "data/empty/": "" }), { "data/posts.json": '[\n  { "title": "a", "id": 1 }\n]\n', "data/log.jsonl": '{"b":2,"a":1}\n{"b":3,"a":2}\n' });
    expect(r).toMatchObject({ differences: [], changing: [], notCompared: [] });
  });

  it.each<[string, Files, string]>([
    ["another value", { "a.json": '{"n":2}', "b.txt": "one\ntwo\n" }, "file a.json /n"],
    ["another line", { "a.json": '{"n":1}', "b.txt": "one\nthree\n" }, "file b.txt line 2"],
    ["a lost file", { "a.json": '{"n":1}' }, "file b.txt"],
    ["one too many", { "a.json": '{"n":1}', "b.txt": "one\ntwo\n", "c.txt": "" }, "file c.txt"],
    ["other bytes", { "a.json": '{"n":1}', "b.txt": Buffer.from([0, 1, 2]) }, "file b.txt"],
  ])("%s", (_, port, place) => {
    expect(found(compare(() => ({ "a.json": '{"n":1}', "b.txt": "one\ntwo\n" }), port))).toEqual([place]);
  });

  it("are known by folder and ending when their name changes, as after an upload", () => {
    const upload = (text = "photo", at = Date.now()): Files => ({ [`uploads/${randomUUID()}.txt`]: text, [`uploads/${at}-cat.png`]: "cat" });
    const r = compare((n) => upload("photo", moment(n).at), upload("photo", moment(2).at));
    expect(r.differences).toEqual([]);
    expect(r.changing.map((c) => `${c.part}: ${c.kind}`).sort()).toEqual(["file uploads/*.png: a file whose name changes", "file uploads/*.txt: a file whose name changes"]);
    expect(found(compare((n) => upload("photo", moment(n).at), upload("phot", moment(2).at)))).toEqual(["file uploads/*.txt line 1"]);
    expect(found(compare((n) => upload("photo", moment(n).at), { "uploads/1766829600200-cat.png": "cat" }))).toEqual(["file uploads/*.txt"]);
  });

  it("are left out by a pattern", () => {
    const files = (n: number): Files => ({ "data/cache/a.bin": `${n}`, "data/x.log": `${n}`, "data/posts.json": "[]" });
    expect(found(compare(() => files(1), files(2), { ignore: ["data/cache", "**/*.log"] }))).toEqual([]);
    expect(found(compare(() => files(1), files(2), { ignore: ["data/cache/*"] }))).toEqual(["file data/x.log line 1"]);
  });

  it("that are too large to be read are named, and never called different", () => {
    const r = compare(() => ({ "data/app.db": "a".repeat(200) }), { "data/app.db": "b".repeat(200) }, { keep: 100 });
    expect(r.differences).toEqual([]);
    expect(r.notCompared).toEqual([expect.stringContaining("data/app.db is larger than limits.fileBytes")]);
    expect(compare(() => ({ "data/app.db": "a".repeat(200) }), { "data/app.db": "a".repeat(200) }, { keep: 100 })).toMatchObject({ differences: [], notCompared: [] });
  });

  it("with a name that ends like a database log are compared as well", () => {
    expect(found(compare(() => ({ "notes/daily-journal": "one\n" }), { "notes/daily-journal": "two\n" }))).toEqual(["file notes/daily-journal line 1"]);
  });
});

interface Database {
  exec(sql: string): void;
  close(): void;
}

/** Newer releases of Node 22 have it without a flag. */
const sqlite = ((): (new (path: string) => Database) | undefined => {
  try {
    return (createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Database }).DatabaseSync;
  } catch {
    return undefined;
  }
})();

/** The files of a database while its server still has it open: what is not written back yet stands in the log. */
function database(...sql: string[]): Files {
  const dir = mkdtempSync(join(tmpdir(), "rewa-files-test-"));
  try {
    const db = new sqlite!(join(dir, "app.db"));
    for (const s of sql) db.exec(s);
    const files = Object.fromEntries(readdirSync(dir).map((f) => [`data/${f}`, readFileSync(join(dir, f))]));
    db.close();
    return files;
  } finally {
    removeTemp(dir);
  }
}

describe.skipIf(sqlite === undefined)("a database", () => {
  const TABLE = "CREATE TABLE posts (id INTEGER PRIMARY KEY, title TEXT, price REAL, body BLOB)";
  const rows = (...titles: string[]): string => titles.map((t, i) => `INSERT INTO posts VALUES (${9007199254740993n + BigInt(i)}, '${t}', 1.5, x'00ff')`).join(";");

  it("is compared by its rows, not by its bytes", () => {
    const port = database("PRAGMA page_size = 8192", TABLE, rows("a", "b"));
    expect(compare(() => database(TABLE, rows("a", "b")), port)).toMatchObject({ differences: [], notCompared: [] });
    const r = compare(() => database(TABLE, rows("a", "b")), database(TABLE, rows("a", "c")));
    expect(r.differences).toMatchObject([{ part: "file data/app.db", place: "/posts/1/title", original: '"b"', port: '"c"' }]);
    expect(r.notCompared).toEqual([]);
  });

  it("whose last rows stand only in its log is not taken for equal", () => {
    const start = ["PRAGMA journal_mode = WAL", TABLE, "PRAGMA wal_checkpoint(TRUNCATE)"];
    const [wrote, lost] = [database(...start, rows("a")), database(...start)];
    // The main file is the same in both: the row is in app.db-wal.
    expect((wrote["data/app.db"] as Buffer).equals(lost["data/app.db"] as Buffer)).toBe(true);
    expect((compare(() => wrote, lost)).differences).toMatchObject([{ part: "file data/app.db", place: "/posts", original: "1 item", port: "0 items" }]);
    expect(compare(() => database(...start, rows("a")), wrote)).toMatchObject({ differences: [], notCompared: [] });
  });

  it("with a log that is too large to be read is named as not compared", () => {
    const start = ["PRAGMA journal_mode = WAL", TABLE, "PRAGMA wal_checkpoint(TRUNCATE)"];
    const long = (word: string): Files => database(...start, rows(...Array.from({ length: 200 }, (_, i) => `${word.repeat(200)}${i}`)));
    const r = compare(() => long("a"), long("b"), { keep: 20_000 });
    expect(r.differences).toEqual([]);
    expect(r.notCompared).toEqual([expect.stringContaining("data/app.db")]);
  });
});
