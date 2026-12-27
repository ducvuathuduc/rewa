// Manifests of crates that belong to a workspace. REWA builds a copy of a crate
// in another folder. There, the paths to other crates and the values that the
// crate takes over from its workspace have to hold too.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Each table of a manifest with its name; what stands above the first one has none. */
function tables(manifest: string): { name: string; text: string }[] {
  const out = [{ name: "", text: "" }];
  for (const line of manifest.split("\n")) {
    // A line of a list, such as `["a", "b"],`, begins with a quote or ends with a comma.
    const name = /^\s*\[{1,2}\s*([A-Za-z][^\]]*?)\s*\]{1,2}\s*(?:#.*)?$/.exec(line)?.[1];
    if (name === undefined) out.at(-1)!.text += `${line}\n`;
    else out.push({ name, text: `${line}\n` });
  }
  return out;
}

const LISTS_CRATES = /(?:^|\.)(?:build-)?dependencies(?:\.|$)|^patch\./;
/** A table with full paths to other crates. */
const fullPaths = (table: { name: string; text: string }, dir: string): string =>
  LISTS_CRATES.test(table.name) ? table.text.replace(/((?:^|[{,\s])path\s*=\s*)"([^"]*)"/g, (_, key: string, path: string) => `${key}"${resolve(dir, path).replaceAll("\\", "/")}"`) : table.text;

/** What only the root of a workspace may have, and the programs, tests and examples of a crate: a copy of its library has none of them. */
const NOT_IN_COPY = /^(?:workspace|patch|replace|profile|lints|bin|test|bench|example|badges)(?:\.|$)|(?:^|\.)dev-dependencies(?:\.|$)|^package\.metadata(?:\.|$)/;

/** The manifest of the crate in `dir` for a copy of its library somewhere else. */
export function manifestOfCopy(manifest: string, dir: string): string {
  return tables(manifest)
    .filter((t) => !NOT_IN_COPY.test(t.name))
    .map((t) => (t.name === "package" ? t.text.replace(/^\s*(?:workspace|default-run)\s*=.*$/gm, "") : fullPaths(t, dir)))
    .join("");
}

/** A manifest without the programs whose file is not there yet: Cargo refuses the whole crate because of one. `has`: whether the crate has this file. */
export function withoutMissingPrograms(manifest: string, has: (path: string) => boolean): string {
  const field = (text: string, name: string): string | undefined => new RegExp(`^\\s*${name}\\s*=\\s*["']([^"']+)["']`, "m").exec(text)?.[1];
  const all = tables(manifest);
  const placeOf = (name: string): string | undefined => {
    const own = all.find((t) => t.name === "bin" && field(t.text, "name") === name);
    const path = own === undefined ? undefined : field(own.text, "path");
    return (path !== undefined ? [path] : [`src/bin/${name}.rs`, `src/bin/${name}/main.rs`, "src/main.rs"]).find(has);
  };
  const first = (t: { name: string; text: string }): string | undefined => (t.name === "package" ? field(t.text, "default-run") : undefined);
  const missing = (name: string | undefined): boolean => name !== undefined && placeOf(name) === undefined;
  if (!all.some((t) => missing(first(t)) || (t.name === "bin" && missing(field(t.text, "name") ?? "")))) return manifest;
  return all.filter((t) => t.name !== "bin" || !missing(field(t.text, "name") ?? "")).map((t) => (missing(first(t)) ? t.text.replace(/^\s*default-run\s*=.*$/m, "") : t.text)).join("");
}

/** The tables that the crates of the workspace around `dir` take values from; empty outside a workspace. */
export function workspaceTables(dir: string): string {
  for (let at = resolve(dir); ; at = dirname(at)) {
    const path = join(at, "Cargo.toml");
    const all = existsSync(path) ? tables(readFileSync(path, "utf8")) : [];
    if (all.some((t) => /^workspace(?:\.|$)/.test(t.name))) return all.filter((t) => /^(?:workspace\.(?:package|dependencies)|patch)(?:\.|$)/.test(t.name)).map((t) => fullPaths(t, at)).join("");
    if (dirname(at) === at) return "";
  }
}

/** The file with the versions a crate was built with: beside it, or beside the workspace around it. */
export function lockOf(dir: string): string | undefined {
  const own = join(dir, "Cargo.lock");
  if (existsSync(own)) return own;
  for (let at = resolve(dir); ; at = dirname(at)) {
    const manifest = join(at, "Cargo.toml");
    if (existsSync(manifest) && tables(readFileSync(manifest, "utf8")).some((t) => /^workspace(?:\.|$)/.test(t.name))) return existsSync(join(at, "Cargo.lock")) ? join(at, "Cargo.lock") : undefined;
    if (dirname(at) === at) return undefined;
  }
}

/** Whether a crate needs others, for itself or for its build script. Only Cargo can build it then. */
export const needsCrates = (manifest: string): boolean => tables(manifest).some((t) => !t.name.startsWith("patch") && LISTS_CRATES.test(t.name) && /^\s*[\w"'-]/m.test(t.text.slice(t.text.indexOf("\n"))));

/** The edition of a crate, its own or that of its workspace. */
export function editionOf(manifest: string, workspace: string): string {
  const own = (text: string): string | undefined => /^\s*edition\s*=\s*"(\d{4})"/m.exec(text)?.[1];
  return own(manifest) ?? (/^\s*edition\s*(?:\.\s*workspace\s*=\s*true|=\s*\{\s*workspace\s*=\s*true)/m.test(manifest) ? own(workspace) : undefined) ?? "2015";
}
