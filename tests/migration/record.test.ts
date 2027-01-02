// The migration record: create, read, write, and malformed files.

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATION_PATH, MIGRATION_SCHEMA, createRecord, readRecord, recordPath, writeRecord } from "../../src/migration/record.js";
import { NOW, project, sha256, startRecord } from "./helpers.js";

describe("the migration record", () => {
  it("creates a record with the languages, the time and no signatures yet", () => {
    const record = createRecord({ from: "typescript", to: "go", now: NOW });
    expect(record).toEqual({ schema: MIGRATION_SCHEMA, from: "typescript", to: "go", at: NOW, stages: {} });
    expect(record.schema).toBe("rewa.migration/1");
    expect(recordPath("/tmp/project")).toBe(join("/tmp/project", ".rewa", "migration.json"));
    expect(() => createRecord({ from: "", to: "go" })).toThrow(/source language/);
    expect(() => createRecord({ from: "typescript", to: " " })).toThrow(/target language/);
  });

  it("reads no file as no migration started", () => {
    const at = project();
    expect(readRecord(at.root)).toBeUndefined();
  });

  it("writes the record and reads it back", () => {
    const at = project();
    const record = startRecord(at.root, "python", "rust");
    expect(readRecord(at.root)).toEqual(record);
    expect(at.exists(MIGRATION_PATH)).toBe(true);
    expect(at.json(MIGRATION_PATH)).toMatchObject({ schema: "rewa.migration/1", from: "python", to: "rust", at: NOW, stages: {} });
  });

  it("replaces the file in one step and leaves no temporary file behind", () => {
    const at = project();
    const record = startRecord(at.root);
    const next = { ...record, stages: { assess: { signatures: [{ by: "alice", why: "reviewed", at: NOW, files: { "migration/charter.md": sha256("charter\n") } }] } } };
    writeRecord(at.root, next);
    expect(readRecord(at.root)).toEqual(next);
    expect(readdirSync(join(at.root, ".rewa"))).toEqual(["migration.json"]);
  });

  it("refuses a malformed record with a clear message", () => {
    const at = project();
    at.write(MIGRATION_PATH, "{ not json");
    expect(() => readRecord(at.root)).toThrow(/not valid JSON/);
    at.write(MIGRATION_PATH, JSON.stringify({ ...createRecord({ from: "a", to: "b", now: NOW }), schema: "rewa.migration/2" }));
    expect(() => readRecord(at.root)).toThrow(/expected "rewa.migration\/1"/);
    at.write(MIGRATION_PATH, JSON.stringify({ ...createRecord({ from: "a", to: "b", now: NOW }), stages: { unknown: { signatures: [] } } }));
    expect(() => readRecord(at.root)).toThrow(/unknown stage "unknown"/);
    at.write(
      MIGRATION_PATH,
      JSON.stringify({ ...createRecord({ from: "a", to: "b", now: NOW }), stages: { assess: { signatures: [{ by: "a", why: "b", at: NOW, files: { "x.md": "not-a-digest" } }] } } }),
    );
    expect(() => readRecord(at.root)).toThrow(/SHA-256/);
  });

  it("validates before it writes", () => {
    const at = project();
    const record = createRecord({ from: "a", to: "b", now: NOW });
    expect(() => writeRecord(at.root, { ...record, stages: { nope: { signatures: [] } } as never })).toThrow(/unknown stage/);
    expect(at.exists(MIGRATION_PATH)).toBe(false);
  });
});
