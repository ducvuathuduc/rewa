// The migration record, `.rewa/migration.json`, schema `rewa.migration/1`. It
// names the languages of a migration, when it began, and the signatures of
// each stage. A missing file means that no migration was started, which is a
// normal state. A new record replaces the old file in one step.

import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { replaceFile, steady } from "../rewrite/state.js";
import { type StageName, isStage } from "./stages.js";

export const MIGRATION_DIR = ".rewa";
export const MIGRATION_FILE = "migration.json";
export const MIGRATION_PATH = ".rewa/migration.json";
export const MIGRATION_SCHEMA = "rewa.migration/1";

export interface Signature {
  /** Who signed. */
  by: string;
  /** Why this person signed. */
  why: string;
  /** ISO 8601 time. */
  at: string;
  /** SHA-256 of every artifact and evidence file the check covered, by path from the project root. */
  files: Record<string, string>;
}

export interface StageRecord {
  signatures: Signature[];
}

export interface MigrationRecord {
  schema: typeof MIGRATION_SCHEMA;
  /** Language of the project before the migration. */
  from: string;
  /** Language of the project after the migration. */
  to: string;
  /** ISO 8601 time when the migration was recorded. */
  at: string;
  /** Signatures by stage. A stage that is not listed has no signature. */
  stages: Partial<Record<StageName, StageRecord>>;
}

export interface CreateRecordOptions {
  from: string;
  to: string;
  /** ISO 8601 time. Default: now. */
  now?: string;
}

export function createRecord(options: CreateRecordOptions): MigrationRecord {
  if (options.from.trim() === "") throw new Error("a migration record needs a source language");
  if (options.to.trim() === "") throw new Error("a migration record needs a target language");
  return {
    schema: MIGRATION_SCHEMA,
    from: options.from,
    to: options.to,
    at: options.now ?? new Date().toISOString(),
    stages: {},
  };
}

export const recordPath = (root: string): string => join(root, MIGRATION_DIR, MIGRATION_FILE);

/** Reads the record. Undefined when no migration started; an error when the file is malformed. */
export function readRecord(root: string): MigrationRecord | undefined {
  const path = recordPath(root);
  if (!existsSync(path)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(steady(() => readFileSync(path, "utf8")).replace(/^\uFEFF/, "")) as unknown;
  } catch (error) {
    throw new Error(`${MIGRATION_PATH} is not valid JSON: ${message(error)}`);
  }
  return validateRecord(raw);
}

/** Writes the record atomically: readers see the old file or the new one. */
export function writeRecord(root: string, record: MigrationRecord): void {
  const valid = validateRecord(record);
  const path = recordPath(root);
  mkdirSync(dirname(path), { recursive: true });
  replaceFile(path, `${JSON.stringify(valid, null, 1)}\n`);
}

const SHA256 = /^[0-9a-f]{64}$/;
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function validateRecord(raw: unknown): MigrationRecord {
  if (!isObject(raw)) throw new Error(`${MIGRATION_PATH} must be a JSON object`);
  if (raw.schema !== MIGRATION_SCHEMA) throw new Error(`${MIGRATION_PATH} has schema ${JSON.stringify(raw.schema)}; expected ${JSON.stringify(MIGRATION_SCHEMA)}`);
  for (const key of ["from", "to", "at"] as const) {
    if (typeof raw[key] !== "string" || raw[key].trim() === "") throw new Error(`${MIGRATION_PATH} needs a non-empty "${key}" string`);
  }
  if (!isObject(raw.stages)) throw new Error(`${MIGRATION_PATH} needs a "stages" object`);
  for (const [stage, value] of Object.entries(raw.stages)) {
    if (!isStage(stage)) throw new Error(`${MIGRATION_PATH} has an unknown stage ${JSON.stringify(stage)}`);
    if (!isObject(value) || !Array.isArray(value.signatures)) throw new Error(`${MIGRATION_PATH}: stage ${stage} needs a "signatures" array`);
    for (const [i, signature] of value.signatures.entries()) validateSignature(signature, `${MIGRATION_PATH}: ${stage} signature ${i}`);
  }
  return raw as unknown as MigrationRecord;
}

function validateSignature(raw: unknown, where: string): void {
  if (!isObject(raw)) throw new Error(`${where} must be an object`);
  for (const key of ["by", "why", "at"] as const) {
    if (typeof raw[key] !== "string" || raw[key].trim() === "") throw new Error(`${where} needs a non-empty "${key}" string`);
  }
  if (!isObject(raw.files)) throw new Error(`${where} needs a "files" object`);
  for (const [path, digest] of Object.entries(raw.files)) {
    if (path === "") throw new Error(`${where} has an empty file path`);
    if (typeof digest !== "string" || !SHA256.test(digest)) throw new Error(`${where}: ${path} needs a SHA-256 hex digest`);
  }
}
