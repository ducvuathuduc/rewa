// The migration record against `schemas/migration.schema.json`, checked with a
// small validator for the JSON Schema keywords the file uses.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRecord } from "../../src/migration/record.js";
import { NOW, sha256 } from "./helpers.js";

type Schema = Record<string, unknown>;

const schema = JSON.parse(readFileSync(join(import.meta.dirname, "../../schemas/migration.schema.json"), "utf8")) as Schema;

function validate(s: Schema, value: unknown, path = "$"): string[] {
  if (typeof s.$ref === "string") {
    const target = s.$ref.replace(/^#\//, "").split("/").reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], schema);
    return validate(target as Schema, value, path);
  }
  const errors: string[] = [];
  if ("const" in s && value !== s.const) errors.push(`${path}: must equal ${JSON.stringify(s.const)}`);
  if (Array.isArray(s.enum) && !s.enum.includes(value)) errors.push(`${path}: must be one of ${s.enum.join(", ")}`);
  if (s.type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return [...errors, `${path}: must be an object`];
    const object = value as Record<string, unknown>;
    for (const key of (s.required as string[] | undefined) ?? []) if (!(key in object)) errors.push(`${path}: missing ${key}`);
    const properties = (s.properties as Record<string, Schema> | undefined) ?? {};
    for (const [key, item] of Object.entries(object)) {
      if (s.propertyNames !== undefined) errors.push(...validate(s.propertyNames as Schema, key, `${path}.${key} (name)`));
      if (properties[key] !== undefined) errors.push(...validate(properties[key]!, item, `${path}.${key}`));
      else if (s.additionalProperties === false) errors.push(`${path}: unknown property ${key}`);
      else if (typeof s.additionalProperties === "object" && s.additionalProperties !== null) errors.push(...validate(s.additionalProperties as Schema, item, `${path}.${key}`));
    }
  } else if (s.type === "array") {
    if (!Array.isArray(value)) return [...errors, `${path}: must be an array`];
    if (typeof s.minItems === "number" && value.length < s.minItems) errors.push(`${path}: needs at least ${s.minItems} items`);
    if (s.items !== undefined) value.forEach((item, i) => errors.push(...validate(s.items as Schema, item, `${path}[${i}]`)));
  }
  if (typeof value === "string") {
    if (s.type === "string" && typeof value !== "string") errors.push(`${path}: must be a string`);
    if (typeof s.minLength === "number" && value.length < s.minLength) errors.push(`${path}: shorter than ${s.minLength}`);
    if (typeof s.pattern === "string" && !new RegExp(s.pattern).test(value)) errors.push(`${path}: does not match ${s.pattern}`);
  } else if (s.type === "string") {
    errors.push(`${path}: must be a string`);
  }
  return errors;
}

const fixture = {
  ...createRecord({ from: "typescript", to: "go", now: NOW }),
  stages: {
    assess: { signatures: [{ by: "alice", why: "reviewed", at: NOW, files: { "migration/charter.md": sha256("charter\n") } }] },
    verify: {
      signatures: [
        { by: "alice", why: "checked", at: NOW, files: {} },
        { by: "bob", why: "agreed", at: NOW, files: { ".rewa/rewrite/plan.json": "b".repeat(64) } },
      ],
    },
  },
};

describe("schemas/migration.schema.json", () => {
  it("describes the rewa.migration/1 record and rejects an unknown stage", () => {
    expect(schema.$schema).toContain("json-schema.org");
    expect((schema.properties as Record<string, unknown>).schema).toEqual({ const: "rewa.migration/1" });
    expect(validate(schema, fixture)).toEqual([]);
    const unknown = { ...fixture, stages: { ...fixture.stages, planning: { signatures: [] } } };
    const errors = validate(schema, unknown);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join("\n")).toContain("planning");
  });

  it("rejects a wrong schema, a missing field and a bad digest", () => {
    expect(validate(schema, { ...fixture, schema: "rewa.migration/2" }).join("\n")).toContain("rewa.migration/1");
    const { at: _at, ...missing } = fixture;
    expect(validate(schema, missing).join("\n")).toContain("missing at");
    const badDigest = { ...fixture, stages: { assess: { signatures: [{ by: "alice", why: "reviewed", at: NOW, files: { "a.md": "xyz" } }] } } };
    expect(validate(schema, badDigest).join("\n")).toContain("does not match");
    const emptyName = { ...fixture, stages: { assess: { signatures: [{ by: "", why: "reviewed", at: NOW, files: {} }] } } };
    expect(validate(schema, emptyName).join("\n")).toContain("shorter than 1");
  });
});
