// Settings of REWA: three JSON files, the nearest one wins. Every setting is
// optional and has a default; one function validates a key and a value and says
// why a value is not allowed. A file that cannot be read is reported, and the
// values that are fine in it still count.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SETTING_KEYS = ["theme", "color", "motion", "ascii", "footer", "footer.items", "editor"] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

export const THEMES = ["auto", "dark", "light", "ansi", "plain"] as const;
export type ThemeName = (typeof THEMES)[number];

export const COLORS = ["auto", "always", "never"] as const;
export type ColorMode = (typeof COLORS)[number];

export const MOTIONS = ["auto", "reduced"] as const;
export type MotionMode = (typeof MOTIONS)[number];

export const FOOTER_ITEMS = ["cwd", "version", "rewrite", "ready", "elapsed"] as const;
export type FooterItem = (typeof FOOTER_ITEMS)[number];
export const DEFAULT_FOOTER_ITEMS: readonly FooterItem[] = ["cwd", "version", "rewrite", "ready"];

export type SettingValue = string | boolean | string[];

export interface Settings {
  theme: ThemeName;
  color: ColorMode;
  motion: MotionMode;
  ascii: boolean;
  footer: boolean;
  /** What the status line at the bottom shows, in this order. */
  "footer.items": FooterItem[];
  /** A command that Ctrl+G runs to edit the current line. Empty: no editor. */
  editor: string;
}

export type PartialSettings = Partial<Settings>;

export const LAYERS = ["user", "project", "local"] as const;
export type LayerName = (typeof LAYERS)[number];

export interface SettingsProblem {
  layer: LayerName;
  file: string;
  reason: string;
}

export interface SettingEntry {
  key: SettingKey;
  value: SettingValue;
  source: LayerName | "default";
  default: SettingValue;
}

export interface LoadedSettings {
  layers: Record<LayerName, PartialSettings>;
  settings: Settings;
  entries: Record<SettingKey, SettingEntry>;
  problems: SettingsProblem[];
  files: Record<LayerName, string | undefined>;
}

export const isSettingKey = (key: string): key is SettingKey => (SETTING_KEYS as readonly string[]).includes(key);

const list = (values: readonly string[]): string => values.join(", ");
const show = (value: unknown): string => (value === undefined ? "undefined" : JSON.stringify(value));

const unknownKey = (key: string): { ok: false; reason: string } => ({
  ok: false,
  reason: `unknown key ${JSON.stringify(key)}. Allowed keys: ${list(SETTING_KEYS)}.`,
});

/** The one place that decides whether a key and a value are allowed. */
export function validateSetting(key: string, value: unknown): { ok: true; value: SettingValue } | { ok: false; reason: string } {
  if (!isSettingKey(key)) return unknownKey(key);
  switch (key) {
    case "theme":
      if (typeof value !== "string" || !(THEMES as readonly string[]).includes(value))
        return { ok: false, reason: `theme must be one of ${list(THEMES)}; got ${show(value)}.` };
      return { ok: true, value: value as ThemeName };
    case "color":
      if (typeof value !== "string" || !(COLORS as readonly string[]).includes(value))
        return { ok: false, reason: `color must be one of ${list(COLORS)}; got ${show(value)}.` };
      return { ok: true, value: value as ColorMode };
    case "motion":
      if (typeof value !== "string" || !(MOTIONS as readonly string[]).includes(value))
        return { ok: false, reason: `motion must be one of ${list(MOTIONS)}; got ${show(value)}.` };
      return { ok: true, value: value as MotionMode };
    case "ascii":
    case "footer":
      if (typeof value !== "boolean") return { ok: false, reason: `${key} must be true or false; got ${show(value)}.` };
      return { ok: true, value };
    case "footer.items": {
      if (!Array.isArray(value)) return { ok: false, reason: `footer.items must be a list of ${list(FOOTER_ITEMS)}; got ${show(value)}.` };
      for (const item of value) {
        if (typeof item !== "string" || !(FOOTER_ITEMS as readonly string[]).includes(item))
          return { ok: false, reason: `footer.items must list only ${list(FOOTER_ITEMS)}; got ${show(item)}.` };
      }
      if (new Set(value).size !== value.length) return { ok: false, reason: `footer.items must not repeat an item; got ${show(value)}.` };
      return { ok: true, value: [...(value as FooterItem[])] };
    }
    case "editor": {
      if (typeof value !== "string") return { ok: false, reason: `editor must be a command, a string; got ${show(value)}.` };
      const text = value.trim();
      if (text === "") return { ok: false, reason: "editor must not be empty; use unset to remove it." };
      if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) return { ok: false, reason: "editor must be one command on one line, without control characters." };
      if (text.length > 2_000) return { ok: false, reason: "editor must be at most 2000 characters." };
      return { ok: true, value: text };
    }
  }
}

/** A value as a person types it on the command line or in `/config set`. */
export function valueFromText(key: string, text: string): { ok: true; value: SettingValue } | { ok: false; reason: string } {
  if (!isSettingKey(key)) return unknownKey(key);
  if (key === "ascii" || key === "footer") {
    if (text === "true") return { ok: true, value: true };
    if (text === "false") return { ok: true, value: false };
    return { ok: false, reason: `${key} must be true or false; got ${JSON.stringify(text)}.` };
  }
  if (key === "footer.items") {
    const trimmed = text.trim();
    if (trimmed === "" || trimmed === "[]" || trimmed === "none") return { ok: true, value: [] };
    if (trimmed.startsWith("[")) {
      try {
        return validateSetting("footer.items", JSON.parse(trimmed));
      } catch {
        // Not JSON: read it as words below.
      }
    }
    const body = trimmed.replace(/^\[/, "").replace(/\]$/, "");
    const items = body.split(/[\s,]+/).filter((item) => item !== "").map((item) => item.replace(/^["']|["']$/g, ""));
    return validateSetting("footer.items", items);
  }
  return validateSetting(key, text);
}

/** The home folder that `env` names. None when it names none, so a test with a bare env never reads the real one. */
export function homeOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string | undefined {
  const order = platform === "win32" ? [env.USERPROFILE, env.HOME] : [env.HOME, env.USERPROFILE];
  for (const folder of order) if (typeof folder === "string" && folder.trim() !== "") return folder.trim();
  return undefined;
}

/** The default editor: `$VISUAL`, then `$EDITOR`. */
export function defaultEditor(env: NodeJS.ProcessEnv): string {
  const visual = (env.VISUAL ?? "").trim();
  if (visual !== "") return visual;
  return (env.EDITOR ?? "").trim();
}

export function defaultsOf(env: NodeJS.ProcessEnv): Settings {
  return {
    theme: "auto",
    color: "auto",
    motion: "auto",
    ascii: false,
    footer: true,
    "footer.items": [...DEFAULT_FOOTER_ITEMS],
    editor: defaultEditor(env),
  };
}

/** The file of one layer; undefined for the user layer when `env` names no home folder. */
export function layerPath(layer: LayerName, cwd: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string | undefined {
  if (layer === "user") {
    const home = homeOf(env, platform);
    return home === undefined ? undefined : join(home, ".rewa", "settings.json");
  }
  return join(cwd, ".rewa", layer === "project" ? "settings.json" : "settings.local.json");
}

/** The three files in scope order: user, project, local. */
export function pathsOf(cwd: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): { layer: LayerName; file: string }[] {
  const fallback = join(homedir(), ".rewa", "settings.json");
  return LAYERS.map((layer) => ({ layer, file: layerPath(layer, cwd, env, platform) ?? fallback }));
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function readLayer(layer: LayerName, file: string | undefined, problems: SettingsProblem[]): PartialSettings {
  if (file === undefined || !existsSync(file)) return {};
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    problems.push({ layer, file, reason: `cannot be read: ${messageOf(e)}` });
    return {};
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    problems.push({ layer, file, reason: `not valid JSON: ${messageOf(e)}` });
    return {};
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    problems.push({ layer, file, reason: "must be a JSON object of settings" });
    return {};
  }
  const out: Record<string, SettingValue> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const checked = validateSetting(key, value);
    if (!checked.ok) {
      problems.push({ layer, file, reason: checked.reason });
      continue;
    }
    out[key] = checked.value;
  }
  return out as PartialSettings;
}

/** Reads the three layers, merges them (nearest wins) and lists what is wrong in each file. */
export function loadSettings(o: { cwd: string; env: NodeJS.ProcessEnv; platform?: NodeJS.Platform }): LoadedSettings {
  const platform = o.platform ?? process.platform;
  const files: Record<LayerName, string | undefined> = {
    user: layerPath("user", o.cwd, o.env, platform),
    project: layerPath("project", o.cwd, o.env, platform),
    local: layerPath("local", o.cwd, o.env, platform),
  };
  const problems: SettingsProblem[] = [];
  const layers = {} as Record<LayerName, PartialSettings>;
  for (const layer of LAYERS) layers[layer] = readLayer(layer, files[layer], problems);
  const defaults = defaultsOf(o.env);
  const settings = { ...defaults };
  const entries = {} as Record<SettingKey, SettingEntry>;
  for (const key of SETTING_KEYS) {
    let value: SettingValue = defaults[key];
    let source: LayerName | "default" = "default";
    for (const layer of LAYERS) {
      const v = layers[layer][key];
      if (v !== undefined) {
        value = v;
        source = layer;
      }
    }
    (settings as Record<SettingKey, SettingValue>)[key] = value;
    entries[key] = { key, value, source, default: defaults[key] };
  }
  return { layers, settings, entries, problems, files };
}

type ObjectResult = { ok: true; value: Record<string, unknown> } | { ok: false; reason: string };

function readObjectForWrite(file: string): ObjectResult {
  if (!existsSync(file)) return { ok: true, value: {} };
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    return { ok: false, reason: `cannot read ${file}: ${messageOf(e)}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    return { ok: false, reason: `${file} is not valid JSON: ${messageOf(e)}; fix or remove it first.` };
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: `${file} must be a JSON object of settings; fix or remove it first.` };
  return { ok: true, value: { ...(raw as Record<string, unknown>) } };
}

export type SetResult = { ok: true; file: string; scope: LayerName; key: SettingKey; value: SettingValue } | { ok: false; reason: string };
export type UnsetResult = { ok: true; file: string; scope: LayerName; key: SettingKey; changed: boolean } | { ok: false; reason: string };

const scopeError = (scope: string): string => `scope must be one of ${list(LAYERS)}; got ${JSON.stringify(scope)}.`;

/** Validates before it writes; creates the folder and file; writes only the file of `scope`. */
export function setSetting(key: string, value: unknown, o: { scope?: LayerName; cwd: string; env: NodeJS.ProcessEnv; platform?: NodeJS.Platform }): SetResult {
  const checked = validateSetting(key, value);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  const scope = o.scope ?? "project";
  if (!(LAYERS as readonly string[]).includes(scope)) return { ok: false, reason: scopeError(scope) };
  const file = layerPath(scope, o.cwd, o.env, o.platform);
  if (file === undefined) return { ok: false, reason: "no home folder is known; set HOME or USERPROFILE for the user settings." };
  const current = readObjectForWrite(file);
  if (!current.ok) return { ok: false, reason: current.reason };
  current.value[key] = checked.value;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(current.value, null, 2)}\n`);
  } catch (e) {
    return { ok: false, reason: `cannot write ${file}: ${messageOf(e)}` };
  }
  return { ok: true, file, scope, key: key as SettingKey, value: checked.value };
}

/** Removes one key from the file of `scope`. */
export function unsetSetting(key: string, o: { scope?: LayerName; cwd: string; env: NodeJS.ProcessEnv; platform?: NodeJS.Platform }): UnsetResult {
  if (!isSettingKey(key)) return unknownKey(key);
  const scope = o.scope ?? "project";
  if (!(LAYERS as readonly string[]).includes(scope)) return { ok: false, reason: scopeError(scope) };
  const file = layerPath(scope, o.cwd, o.env, o.platform);
  if (file === undefined) return { ok: false, reason: "no home folder is known; set HOME or USERPROFILE for the user settings." };
  if (!existsSync(file)) return { ok: true, file, scope, key, changed: false };
  const current = readObjectForWrite(file);
  if (!current.ok) return { ok: false, reason: current.reason };
  if (!(key in current.value)) return { ok: true, file, scope, key, changed: false };
  delete current.value[key];
  try {
    writeFileSync(file, `${JSON.stringify(current.value, null, 2)}\n`);
  } catch (e) {
    return { ok: false, reason: `cannot write ${file}: ${messageOf(e)}` };
  }
  return { ok: true, file, scope, key, changed: true };
}

/** How a value reads in a line of text: an empty editor or list is "(none)". */
export const shownValue = (value: SettingValue): string =>
  Array.isArray(value) ? (value.length === 0 ? "(none)" : value.join(", ")) : value === "" ? "(none)" : String(value);
